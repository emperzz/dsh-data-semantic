import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { CreateNodeOptions } from "yaml";
import { isAssetCreation, type AssetCreationReviewInput } from "../changes/asset-creation.ts";
import { isAssetImport } from "../changes/asset-import.ts";
import { isAssetUpdateRecord } from "../changes/asset-update.ts";
import { isKnowledgeEdit, isKnowledgeProposal } from "../changes/knowledge-object.ts";
import { isLineageAttachment } from "../changes/lineage-attachment.ts";
import { isMetricProposal } from "../changes/metric-proposal.ts";
import type { ProposalDiagnostic } from "../changes/proposal-batch.ts";
import type { ChangeRecord, ChangeReview } from "../changes/types.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { publishYaml } from "../fs/atomic-write.ts";
import { readYamlDirectory } from "../fs/yaml-directory.ts";
import { formatCatalogYaml } from "../fs/yaml-format.ts";
import { validateCandidate, type KnowledgeKind } from "../validation/candidate.ts";
import type { SchemaBundle } from "../validation/types.ts";
import { catalogDirectories, scanDocuments, type CatalogBaseline, type CatalogEntry, type CatalogWrite } from "./scan.ts";
import {
  asChange, codeOf, fileNameFor, invalidMetadata, knowledgeKinds, knowledgeYaml, requireDirectory, requireText,
  requireUnoccupiedPath, reviewYaml, storageError, withWriteLock, KnowledgeStorageError, type ProposalContext,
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
) => { record: T; diagnostics: ProposalDiagnostic[] };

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
    return { baseline, changes: this.read("change", baseline) };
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
    if (scan.diagnostics.length) throw new KnowledgeStorageError(scan.diagnostics);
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
    baseline?: CatalogBaseline): void {
    const writes = Array.isArray(input) ? input : [input];
    const report = inspectCatalog(this.root, this.bundle, { writes, removal, baseline });
    const diagnostics = ignoreDiagnostic ? report.diagnostics.filter((item) => !ignoreDiagnostic(item)) : report.diagnostics;
    if (diagnostics.length) {
      const candidate = writes.find(({ kind }) => kind !== "change");
      const projectedSource = candidate && join(this.directory(candidate.kind), candidate.fileName);
      throw new KnowledgeStorageError(diagnostics, undefined, projectedSource ?? candidateSource);
    }
  }

  verifyProposalProjection(write: CatalogWrite | CatalogWrite[], baseline: CatalogBaseline) {
    this.validateProjection(write, undefined, undefined, undefined, baseline);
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
    return context ? prepare(context) : this.withCatalogWrite(() => prepare(this.proposalContext()));
  }

  write(operation: "create" | "replace", kind: KnowledgeKind, document: unknown, expectedId?: string): void {
    const directory = this.directory(kind);
    const snapshot = this.validateDocument(kind, this.copy(kind, document));
    const id = asString(snapshot.id);
    if (operation === "replace" && id !== expectedId) {
      throw storageError(kind, directory, "STORAGE_ID_CHANGED", `Cannot replace document "${expectedId}" with ID "${id}"`);
    }

    this.withCatalogWrite(() => {
      const scan = scanDocuments(this.root, kind, this.bundle);
      if (kind === "change") this.requireReadable(kind, scan);
      const matches = scan.byId.get(id) ?? [];
      if (matches.length > (operation === "create" ? 0 : 1)) throw this.duplicate(kind, id, matches);
      const existing = matches[0];
      if (operation === "replace" && !existing) {
        throw storageError(kind, directory, "STORAGE_NOT_FOUND", `Document "${id}" does not exist`);
      }
      if ((kind === "asset" && operation === "replace") ||
          (kind === "change" && (snapshot.workflow === "asset-edit" || existing?.document.workflow === "asset-edit" ||
            isAssetUpdateRecord(snapshot as unknown as ChangeRecord) || (existing && isAssetUpdateRecord(asChange(existing)))))) {
        throw storageError(kind, existing?.source ?? directory, "ASSET_UPDATE_WORKFLOW_REQUIRED",
          "Use the asset update proposal or human edit workflow");
      }
      if (kind === "change" && (isAssetCreation(snapshot as unknown as ChangeRecord) ||
          (existing?.schemaValid && isAssetCreation(asChange(existing))))) {
        throw storageError(kind, existing?.source ?? directory, "ASSET_CREATION_WORKFLOW_REQUIRED",
          "Use the asset creation proposal and review workflow to write this record");
      }
      if (kind === "change" && [snapshot, existing?.document].some((record) => record?.workflow === "asset-dependency-import")) {
        throw storageError(kind, existing?.source ?? directory, "ASSET_IMPORT_WORKFLOW_REQUIRED",
          "Use the asset dependency import proposal and review workflow to write this record");
      }
      if (kind === "change" && (isMetricProposal(snapshot as unknown as ChangeRecord) ||
          (existing?.schemaValid && isMetricProposal(asChange(existing))))) {
        throw storageError("change", existing?.source ?? directory, "METRIC_PROPOSAL_WORKFLOW_REQUIRED",
          "Use the metric proposal and review workflow to write this record");
      }
      if (kind === "change" && [snapshot, existing?.document].some((record) =>
        record?.workflow === "knowledge-edit" || record?.workflow === "knowledge-proposal")) {
        throw storageError(kind, existing?.source ?? directory, "KNOWLEDGE_WORKFLOW_REQUIRED",
          "Use the knowledge object workflow to write this record");
      }
      if (kind === "change" && [snapshot, existing?.document].some((record) => record?.workflow === "document-maintenance")) {
        throw storageError(kind, existing?.source ?? directory, "MAINTENANCE_WORKFLOW_REQUIRED",
          "Use the document maintenance workflow to write this record");
      }
      const fileName = existing?.fileName ?? fileNameFor(kind, id, snapshot);
      if (operation === "create") requireUnoccupiedPath(kind, join(directory, fileName));
      const write = this.projection(kind, fileName, snapshot);
      this.validateProjection(write);
      this.publish(write, operation);
    });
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
    applying: T, entry: CatalogEntry | undefined, write: CatalogWrite | CatalogWrite[] | undefined, operation: "create" | "replace",
    candidateSource?: string, guard?: {
      ignoreDiagnostic: (item: CatalogDiagnostic) => boolean;
      check: (next: CatalogWrite | undefined, settled: CatalogWrite) => void;
    },
  ): T {
    const fileName = entry?.fileName ?? applying.id + ".yaml";
    const applied: T = { ...applying, status: "applied" };
    const yaml = isKnowledgeEdit(applying) || isKnowledgeProposal(applying) || isAssetImport(applying) ||
      isLineageAttachment(applying) ? knowledgeYaml : reviewYaml;
    const settledWrite = this.projection("change", fileName, applied, yaml);
    const writes = Array.isArray(write) ? write : write ? [write] : [];
    this.validateProjection([...writes, settledWrite], candidateSource, undefined, guard?.ignoreDiagnostic);
    if (entry?.document.status !== "applying") {
      this.publish(this.projection("change", fileName, applying, yaml), entry ? "replace" : "create");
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
        throw storageError("asset", existing.source, "ASSET_CREATION_TARGET_EXISTS", `Asset "${id}" already exists`);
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
