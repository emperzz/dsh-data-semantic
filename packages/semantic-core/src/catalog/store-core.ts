import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse, type CreateNodeOptions } from "yaml";
import type { AssetCreationReviewInput } from "../changes/asset-creation.ts";
import type { ProposalDiagnostic, ProposalWarning } from "../changes/proposal-batch.ts";
import type { ChangeRecord, ChangeReview } from "../changes/types.ts";
import { isPlainObject, type JsonObject } from "../document.ts";
import { publishYaml } from "../fs/atomic-write.ts";
import { readYamlDirectory } from "../fs/yaml-directory.ts";
import { formatCatalogYaml } from "../fs/yaml-format.ts";
import { validateCandidate, type KnowledgeKind } from "../validation/candidate.ts";
import type { SchemaBundle } from "../validation/types.ts";
import { ProposalComparison } from "./proposal-comparison.ts";
import { KnowledgeNames, type KnowledgeBinding } from "./knowledge-references.ts";
import { readDiagnostics } from "./read-diagnostics.ts";
import { catalogDirectories, scanDocuments, type CatalogBaseline, type CatalogEntry, type CatalogWrite } from "./scan.ts";
import {
  asChange, codeOf, invalidMetadata, knowledgeKinds, knowledgeYaml, publishedTarget, requireDirectory, requireText,
  requireUnoccupiedPath, storageError, withWriteLock, KnowledgeStorageError, type ProposalContext,
} from "./store-shared.ts";
import type { CatalogDiagnostic } from "./types.ts";
import { inspectCatalog } from "./validate-catalog.ts";

/**
 * Submit a managed proposal under the catalog write lock and immediately run the
 * automatic review policy against it. Owned by the facade so that workflow
 * clusters stay free of cross-cluster dependencies.
 */
export type AutomaticReviewSubmit = <T extends ChangeRecord>(
  submit: (context: ProposalContext) => T,
) => { record: T; diagnostics: ProposalDiagnostic[]; warnings?: ProposalWarning[]; bindings?: KnowledgeBinding[] };

// Only a fresh automatic review binds the pending entry to its own catalog read.
export type ApprovalEntry = CatalogEntry & { approval?: Pick<ProposalContext, "baseline" | "comparison"> };

/**
 * Shared catalog primitives: directory layout, scanning, projection, validation,
 * publication and the write lock. Workflow clusters depend on this class only.
 */
export class CatalogCore {
  readonly root: string;
  readonly bundle: SchemaBundle;

  constructor(root: string, bundle: SchemaBundle) {
    this.root = root;
    this.bundle = bundle;
  }

  directory(kind: KnowledgeKind): string {
    return join(this.root, catalogDirectories[kind]);
  }

  proposalBaseline(): CatalogBaseline {
    return new Map(knowledgeKinds.map((kind) => {
      const directory = this.directory(kind);
      requireDirectory(directory, kind);
      return [kind, { ...readYamlDirectory(directory, kind), validated: new WeakSet() }];
    }));
  }

  proposalContext(baseline = this.proposalBaseline()): ProposalContext {
    const changes = this.read("change", baseline);
    const comparison = new ProposalComparison(changes.entries, kind => this.read(kind, baseline));
    const names = new KnowledgeNames(kind => this.read(kind, baseline).entries, changes.entries);
    return { baseline, changes, comparison, names, bindings: [], warnings: [] };
  }

  scan(kind: KnowledgeKind, baseline?: CatalogBaseline) {
    if (!baseline) requireDirectory(this.directory(kind), kind);
    return scanDocuments(this.root, kind, this.bundle, undefined, undefined, baseline?.get(kind));
  }

  read(kind: KnowledgeKind, baseline?: CatalogBaseline) {
    const scan = this.scan(kind, baseline);
    this.requireReadable(kind, scan);
    return scan;
  }

  requireReadable(kind: KnowledgeKind, scan: ReturnType<typeof scanDocuments>) {
    if (scan.diagnostics.length) throw new KnowledgeStorageError(readDiagnostics(scan.diagnostics));
    for (const [id, matches] of scan.byId) {
      if (matches.length > 1) throw this.duplicate(kind, id, matches);
    }
  }

  nextChangeTime(entries = this.read("change").entries): number {
    // Preview IDs can arrive out of order across browser sessions.
    return entries.reduce((latest, entry) => {
      const record = asChange(entry);
      return Math.max(latest, Date.parse(record.apply?.at ?? record.created_at) + 1);
    }, Date.now());
  }

  duplicate(kind: KnowledgeKind, id: string, matches: CatalogEntry[]): KnowledgeStorageError {
    return new KnowledgeStorageError(matches.map(({ source }) => ({
      kind, source, code: "STORAGE_DUPLICATE_ID", path: "/id", message: `Document ID "${id}" already exists`,
    })));
  }

  copy<T>(kind: KnowledgeKind, document: T): T {
    const directory = this.directory(kind);
    try {
      // Validate and serialize the same data, independent of caller-side
      // getters and YAML's optional toJSON conversion.
      return structuredClone(document);
    } catch (error) {
      throw storageError(kind, directory, "STORAGE_DOCUMENT", "Cannot copy knowledge document data", error);
    }
  }

  validateDocument(kind: KnowledgeKind, document: unknown): JsonObject {
    const directory = this.directory(kind);
    const candidate = validateCandidate(kind, document, { bundle: this.bundle, source: directory });
    if (!candidate.ok) throw new KnowledgeStorageError(candidate.diagnostics, undefined, directory);
    if (!isPlainObject(document)) {
      throw storageError(kind, directory, "STORAGE_DOCUMENT", "Expected a knowledge document");
    }
    return document;
  }

  projection(
    kind: KnowledgeKind,
    fileName: string,
    document: JsonObject | ChangeRecord,
    options?: CreateNodeOptions,
  ): CatalogWrite {
    return { kind, fileName, text: formatCatalogYaml(document, options) };
  }

  validateProjection(input: CatalogWrite | CatalogWrite[], candidateSource?: string,
    removal?: Pick<CatalogWrite, "kind" | "fileName">, ignoreDiagnostic?: (item: CatalogDiagnostic) => boolean,
    baseline?: CatalogBaseline, issues: CatalogDiagnostic[] = []): void {
    const writes = Array.isArray(input) ? input : [input];
    const report = inspectCatalog(this.root, this.bundle, { writes, removal, baseline });
    const diagnostics = [...issues, ...report.diagnostics.filter(item => !ignoreDiagnostic?.(item))];
    if (diagnostics.length) {
      const candidate = writes.find(({ kind }) => kind !== "change");
      const projectedSource = candidate && join(this.directory(candidate.kind), candidate.fileName);
      throw new KnowledgeStorageError(diagnostics, undefined, projectedSource ?? candidateSource);
    }
  }

  acceptProposal<T extends ChangeRecord>(context: ProposalContext, record: T, documents: CatalogWrite | CatalogWrite[]): T {
    const { baseline, comparison, preview } = context;
    // Replay is resolved before this point. Only new acceptances bind live evidence.
    if (!preview && Array.isArray(record.evidence)) {
      record.evidence = record.evidence.map((item, index) => {
        if (item?.source === "user" && context.evidenceChecks?.canCiteUser?.() === false) {
          throw invalidMetadata(this.directory("change"), "/evidence/" + index + "/source",
            "本批缺少有效的 confirmed_facts，交接范围不能作为用户确认。请按实际来源查证并记录，缺证保留未知或交回主会话澄清。", "USER_EVIDENCE_SCOPE");
        }
        if (item?.source !== "query_log") return item;
        const path = "/evidence/" + index;
        const source = this.directory("change");
        if (item.query !== undefined) {
          throw invalidMetadata(source, path + "/query", "查询内容由系统从回执生成，请仅提供 query_ref 和结论。", "QUERY_CONTENT");
        }
        if (item.locator !== undefined) {
          throw invalidMetadata(source, path + "/locator", "查询证据不接受 locator，请仅提供 query_ref 和结论。", "QUERY_LOCATOR");
        }
        if (!item.query_ref || typeof item.query_ref !== "string") {
          throw invalidMetadata(source, path + "/query_ref", "请提供本会话 query_sqlite 成功回执中的 query_ref。", "QUERY_REFERENCE");
        }
        const result = record.dsh_session_id && context.evidenceChecks?.query(record.dsh_session_id, item.query_ref);
        if (!result || "code" in result) {
          throw invalidMetadata(source, path + "/query_ref", result ? result.message : "需从原会话重试以核实查询。",
            result ? result.code : "QUERY_SESSION_UNAVAILABLE");
        }
        return { ...item, query: result.query };
      });
    }
    this.validateDocument("change", record);
    const change = this.projection("change", record.id + ".yaml", record, knowledgeYaml);
    const source = join(this.directory("change"), change.fileName);
    if (!preview) requireUnoccupiedPath("change", source);
    const persisted = parse(change.text) as T;
    const issues = comparison.check(persisted, source, context.warnings);
    // Pending standalone creates must be checked separately from the document they would publish.
    if (Array.isArray(documents)) {
      this.validateProjection([...documents, change], undefined, undefined, undefined, baseline, issues);
    } else {
      // Validate update intent first so a duplicate result cannot hide a stale column patch.
      const [first, second] = record.operation === "update" ? [change, documents] : [documents, change];
      this.validateProjection(first, undefined, undefined, undefined, baseline, issues);
      this.validateProjection(second, undefined, undefined, undefined, baseline);
      if (preview) preview.candidate = parse(documents.text) as JsonObject;
    }
    if (!preview) {
      context.beforePublish?.();
      this.publish(change, "create");
    }
    return persisted;
  }

  validateApproval(intent: ChangeRecord, writes: CatalogWrite[], approval: ApprovalEntry["approval"] = this.proposalContext()) {
    const { baseline, comparison } = approval;
    const issues = comparison.check(intent, join(this.directory("change"), intent.id + ".yaml"));
    this.validateProjection(writes, undefined, undefined, undefined, baseline, issues);
  }

  publish({ kind, fileName, text }: CatalogWrite, operation: "create" | "replace"): void {
    const target = join(this.directory(kind), fileName);
    try {
      publishYaml(target, text, operation);
    } catch (error) {
      if (operation === "create" && codeOf(error) === "EEXIST") {
        throw storageError(kind, target, "STORAGE_PATH_OCCUPIED", "The target path is occupied", error);
      }
      throw storageError(kind, target, "STORAGE_PUBLISH", "Cannot publish the YAML file", error);
    }
  }

  withCatalogWrite<T>(write: () => T): T {
    return withWriteLock(this.root, () => {
      for (const kind of knowledgeKinds) requireDirectory(this.directory(kind), kind);
      return write();
    });
  }

  writeProposal<T>(context: ProposalContext | undefined, prepare: (context: ProposalContext) => T): T {
    // Managed submissions already hold the lock. Preflight projects into its in-memory baseline.
    if (!context) return this.withCatalogWrite(() => this.writeProposal(this.proposalContext(), prepare));
    try {
      return prepare(context);
    } catch (error) {
      if (error instanceof KnowledgeStorageError && context.warnings.length) error.warnings = context.warnings;
      throw error;
    }
  }

  reviewDecision(
    input: AssetCreationReviewInput,
    source: string,
    outcome: "approved" | "rejected",
    code?: string,
    entries?: CatalogEntry[],
  ): ChangeReview {
    if (!isPlainObject(input)) throw invalidMetadata(source, "/review", "Expected a review request", code);
    const { by, note } = input;
    requireText(by, source, "/review/by", code);
    if (note !== undefined) requireText(note, source, "/review/note", code);
    return { by, at: new Date(this.nextChangeTime(entries)).toISOString(), outcome, ...(note === undefined ? {} : { note }) };
  }

  settleDocumentChange<T extends ChangeRecord>(
    applying: T, entry: ApprovalEntry | undefined, write: CatalogWrite | CatalogWrite[] | undefined, operation: "create" | "replace",
    candidateSource?: string, guard?: {
      ignoreDiagnostic: (item: CatalogDiagnostic) => boolean;
      check: (next: CatalogWrite | undefined, settled: CatalogWrite) => void;
    },
  ): T {
    const fileName = entry?.fileName ?? applying.id + ".yaml";
    const applied: T = { ...applying, status: "applied" };
    const settledWrite = this.projection("change", fileName, applied, knowledgeYaml);
    const writes = Array.isArray(write) ? write : write ? [write] : [];
    const projection = [...writes, settledWrite];
    if (entry?.document.status === "pending") this.validateApproval(applying, projection, entry.approval);
    else this.validateProjection(projection, candidateSource, undefined, guard?.ignoreDiagnostic);
    if (entry?.document.status !== "applying") {
      this.publish(this.projection("change", fileName, applying, knowledgeYaml), entry ? "replace" : "create");
    }
    for (const member of writes) {
      guard?.check(member, settledWrite);
      this.publish(member, operation);
    }
    guard?.check(undefined, settledWrite);
    this.publish(settledWrite, "replace");
    return applied;
  }

  checkAssetTarget(id: string, write: CatalogWrite, recoverySnapshot?: JsonObject, baseline?: CatalogBaseline): CatalogEntry | undefined {
    const entries = this.read("asset", baseline).byId.get(id) ?? [];
    const existing = entries[0];
    if (existing) {
      if (!recoverySnapshot) {
        throw storageError("asset", existing.source, "ASSET_CREATION_TARGET_EXISTS", publishedTarget(id));
      }
      if (existing.fileName !== write.fileName || !isDeepStrictEqual(existing.document, recoverySnapshot)) {
        throw storageError("asset", existing.source, "ASSET_CREATION_RECOVERY_CONFLICT",
          `Existing asset "${id}" does not match the stored creation snapshot and path`);
      }
      return existing;
    }
    this.requireProposalTargetAvailable("asset", write.fileName, baseline);
  }

  requireProposalTargetAvailable(kind: KnowledgeKind, fileName: string, baseline?: CatalogBaseline) {
    const target = join(this.directory(kind), fileName);
    const names = baseline?.get(kind)?.directoryNames;
    if (!names) return requireUnoccupiedPath(kind, target);
    const occupied = process.platform === "win32" ? names.some((name) => name.toLowerCase() === fileName.toLowerCase()) :
      names.includes(fileName);
    if (occupied) throw storageError(kind, target, "STORAGE_PATH_OCCUPIED", "The target path is occupied");
  }
}
