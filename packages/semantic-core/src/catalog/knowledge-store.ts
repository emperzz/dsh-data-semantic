import { createHash } from "node:crypto";
import { closeSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse, type CreateNodeOptions } from "yaml";
import {
  isAssetCreation,
  type AssetCreationInput,
  type AssetCreationRecord,
  type AssetCreationReviewInput,
} from "../changes/asset-creation.ts";
import {
  hasAssetImportEdits, importDependencyKeys, importFingerprint, importMembers, isAssetImport, matchesAssetImportApproval,
  type AssetImportCandidate, type AssetImportInput, type AssetImportPreview, type AssetImportRecord,
} from "../changes/asset-import.ts";
import {
  assetUpdateCandidate, changedAssetIdentity, isAssetEdit, isAssetUpdateProposal, isAssetUpdateRecord, sameAssetColumnOrder,
  type AssetEditInput, type AssetEditRecord, type AssetUpdateActor, type AssetUpdateApproval,
  type AssetUpdateDiagnostic, type AssetUpdateInput, type AssetUpdatePreflight, type AssetUpdateRecord,
} from "../changes/asset-update.ts";
import { projectAssetColumns } from "../changes/column-patch.ts";
import {
  isMetricProposal,
  matchesMetricApproval,
  metricProposalCandidate,
  type MetricProposalInput,
  type MetricProposalRecord,
} from "../changes/metric-proposal.ts";
import {
  isKnowledgeEdit, isKnowledgeProposal, KNOWLEDGE_OBJECT_KINDS, knowledgeProposalCandidate, matchesKnowledgeEditSnapshots,
  matchesKnowledgeProposalSnapshots,
  type KnowledgeEditInput, type KnowledgeEditRecord, type KnowledgeObjectKind,
  type KnowledgeProposalInput, type KnowledgeProposalKind, type KnowledgeProposalRecord,
} from "../changes/knowledge-object.ts";
import { checkProposalKeys } from "../changes/proposal-keys.ts";
import {
  firstDifferentPath, isLineageAttachment, isLineageRequest, lineageMemberMatches, projectLineageMember,
  type LineageCandidates, type LineageDetail, type LineagePreview, type LineageRecord, type LineageRequest, type LineageSnapshot,
} from "../changes/lineage-attachment.ts";
import { PROPOSAL_KEYS } from "../changes/keys.ts";
import type {
  AutoReviewPolicy, AutoReviewPolicyInput, ProposalBatchItem, ProposalBatchResult, ProposalDiagnostic, StoredProposalBatch,
} from "../changes/proposal-batch.ts";
import { isMaintenanceRecord, locatorPaths, maintenanceTargetFile, openChangePaths, referencePaths, renamedAsset,
  type MaintenanceBlocker, type MaintenanceInput, type MaintenancePreview, type MaintenanceRecord, type MaintenanceRequest,
} from "../changes/document-maintenance.ts";
import { validHistoryDeletions, validHistoryEdges } from "../changes/catalog-validation.ts";
import { findHistoryDeletion, recordBelongsToDocument, resolveDocumentId } from "../changes/rename-chain.ts";
import { CHANGE_DOCUMENT_TYPES, type ChangeDocumentType, type ChangeEvidence, type ChangeOperation, type ChangeRecord, type ChangeReview, type ImportDependency, type ImportTarget } from "../changes/types.ts";
import { generateUlid } from "../changes/ulid.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { publishYaml } from "../fs/atomic-write.ts";
import { assetFileName, isTolerantIdFileName } from "../fs/file-names.ts";
import { formatCatalogYaml } from "../fs/yaml-format.ts";
import { readYamlDirectory, type YamlDirectoryScan } from "../fs/yaml-directory.ts";
import type { MetricDocument } from "../metrics/metric.ts";
import { matchDerivedMetric, metricStructure, unresolvedMetricDraft } from "../metrics/discovery.ts";
import { validateCandidate, type KnowledgeKind } from "../validation/candidate.ts";
import { getSchemaBundle } from "../validation/load-schema.ts";
import { readKnowledgeContract } from "../validation/knowledge-contract.ts";
import type { SchemaBundle } from "../validation/types.ts";
import { catalogDirectories, scanDocuments, type CatalogEntry, type CatalogWrite } from "./scan.ts";
import type { CatalogDiagnostic } from "./types.ts";
import { inspectAssetBindings, inspectCatalog } from "./validate-catalog.ts";
import { createKnowledgeSearch, discoveryLimit, normalizeKnowledgeQuery, type FieldQuery } from "./knowledge-discovery.ts";

const knowledgeKinds = Object.keys(catalogDirectories) as KnowledgeKind[];
// Snapshots can repeat objects from the proposal or baseline.
const reviewYaml = { aliasDuplicateObjects: false };
// Block scalars can discard indentation from a body made entirely of whitespace.
const knowledgeYaml = { ...reviewYaml, blockQuote: false } as const;
const batchIdPattern = /^[a-f0-9]{64}$/u;
const assistant = "dsh-assistant";
const automaticReviewer = "semantic-auto-review";
const policyDimensions = new Set<string>(PROPOSAL_KEYS.asset);
const proposalBatchLimit = 50;

interface ProposalPreview {
  baseline: ReadonlyMap<KnowledgeKind, YamlDirectoryScan>;
  candidate?: JsonObject;
}

export class KnowledgeStorageError extends Error {
  readonly diagnostics: readonly CatalogDiagnostic[];
  readonly candidateSource?: string;

  constructor(diagnostics: readonly CatalogDiagnostic[], options?: ErrorOptions, candidateSource?: string) {
    super(diagnostics.map(({ source, message }) => source + ": " + message).join("\n"), options);
    this.name = "KnowledgeStorageError";
    this.diagnostics = diagnostics;
    this.candidateSource = candidateSource;
  }
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function storageError(kind: KnowledgeKind | "catalog", source: string, code: string, message: string, cause?: unknown) {
  return new KnowledgeStorageError([{ kind, source, code, message }], { cause });
}

function requireDirectory(path: string, kind: KnowledgeKind): void {
  try {
    // A resource directory is part of this catalog, including on Windows where
    // a directory junction can otherwise point the scanner at another catalog.
    if (lstatSync(path).isDirectory()) return;
  } catch (error) {
    throw storageError(kind, path, "STORAGE_DIRECTORY", "Cannot access the resource directory", error);
  }
  throw storageError(kind, path, "STORAGE_DIRECTORY", "The resource path must be a directory");
}

function fileNameFor(kind: KnowledgeKind, id: string, document: JsonObject): string {
  if (kind === "asset") {
    return assetFileName(document.kind, id);
  }
  return id + ".yaml";
}

function withWriteLock<T>(root: string, write: () => T): T {
  const lock = join(root, ".write-lock");
  try {
    mkdirSync(lock);
  } catch (error) {
    if (codeOf(error) === "EEXIST") {
      throw storageError("catalog", lock, "CATALOG_BUSY", "The catalog is already locked for writing", error);
    }
    throw storageError("catalog", lock, "STORAGE_LOCK", "Cannot acquire the catalog write lock", error);
  }

  let failure: unknown;
  let committed = false;
  try {
    const result = write();
    committed = true;
    return result;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      rmdirSync(lock);
    } catch (error) {
      if (committed) {
        throw storageError("catalog", lock, "STORAGE_COMMITTED_LOCK",
          "The catalog operation completed but the write lock could not be released", error);
      }
      const diagnostics = failure instanceof KnowledgeStorageError ? failure.diagnostics : [];
      throw new KnowledgeStorageError([
        ...diagnostics,
        { kind: "catalog", source: lock, code: "STORAGE_LOCK_RELEASE", message: "Cannot release the catalog write lock" },
      ], { cause: new AggregateError([failure, error]) });
    }
  }
}

function requireUnoccupiedPath(kind: KnowledgeKind, target: string): void {
  try {
    if (lstatSync(target, { throwIfNoEntry: false }) === undefined) return;
  } catch (error) {
    throw storageError(kind, target, "STORAGE_PATH", "Cannot check the target path", error);
  }
  throw storageError(kind, target, "STORAGE_PATH_OCCUPIED", "The target path is occupied");
}

function asChange(entry: CatalogEntry): ChangeRecord {
  return entry.document as unknown as ChangeRecord;
}

function fileVersion(path: string): { revision: string; bytes?: Buffer } | undefined {
  const options = { bigint: true, throwIfNoEntry: false } as const;
  const stat = lstatSync(path, options);
  if (!stat) return undefined;
  if (!stat.isFile()) return { revision: "" };
  const identity = [stat.dev, stat.ino, stat.birthtimeNs, stat.mtimeNs, stat.size];
  const fd = openSync(path, "r");
  try {
    const opened = fstatSync(fd, options);
    if (!opened.isFile() || !isDeepStrictEqual(identity, [opened.dev, opened.ino, opened.birthtimeNs, opened.mtimeNs, opened.size])) {
      return { revision: "" };
    }
    const bytes = readFileSync(fd);
    const current = lstatSync(path, options);
    if (!current?.isFile() ||
        !isDeepStrictEqual(identity, [current.dev, current.ino, current.birthtimeNs, current.mtimeNs, current.size])) return { revision: "" };
    return { revision: createHash("sha256").update(identity.join(":")).update(bytes).digest("hex"), bytes };
  } finally {
    closeSync(fd);
  }
}

function fileRevision(path: string): string | undefined {
  return fileVersion(path)?.revision;
}

function lineageVersion(entry: CatalogEntry | undefined) {
  if (!entry?.schemaValid) return undefined;
  try {
    const version = fileVersion(entry.source);
    if (!version?.bytes ||
        !isDeepStrictEqual(parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(version.bytes)), entry.document)) {
      return undefined;
    }
    return {
      revision: createHash("sha256").update(entry.fileName).update(":").update(version.revision).digest("hex"),
      digest: createHash("sha256").update(version.bytes).digest("hex"),
    };
  } catch {
    // An unreadable or replaced member must never be eligible for publication.
    return undefined;
  }
}

function lineageLocation(id: string, path: string, file: string, upstreamId: string) {
  return { id, path, file, locator: upstreamId, upstreamId };
}

function lineageDiagnostic(id: string, source: string, path: string, code: string, message: string): CatalogDiagnostic {
  return { kind: "asset", source, path, code, relatedId: id, message };
}

function isAppliedAssetMetricImport(record: ChangeRecord): record is ChangeRecord & {
  operation: "create"; status: "applied";
} {
  return record.document.type === "asset" && record.operation === "create" && record.status === "applied" &&
    Boolean(record.apply?.metrics_after?.length);
}

function requireText(value: unknown, source: string, path: string, code?: string): asserts value is string {
  if (typeof value === "string" && value.trim()) return;
  throw invalidMetadata(source, path, "Expected non-blank text", code);
}

function invalidMetadata(source: string, path: string, message: string, code = "ASSET_CREATION_METADATA"): KnowledgeStorageError {
  return new KnowledgeStorageError([{
    kind: "change", source, path, code, message,
  }]);
}

function validateOpenAssetProposal(proposal: JsonObject, source: string): void {
  const issues = checkProposalKeys("asset", proposal);
  if (issues.length) {
    throw new KnowledgeStorageError(issues.map(({ code, key, message }) => ({
      kind: "change", source, code, path: "/proposal/" + key, message,
    })));
  }
}

function storedJson<T>(path: string): T | undefined {
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!stat.isFile()) throw new Error("Expected a regular file");
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (error) {
    throw storageError("catalog", path, "STORAGE_WORKBENCH_STATE", "Cannot read workbench state", error);
  }
}

function proposalDiagnostics(error: unknown): ProposalDiagnostic[] {
  if (!(error instanceof KnowledgeStorageError)) {
    return [{ code: "STORAGE_PROPOSAL", message: "语义服务无法完成此条目。" }];
  }
  return error.diagnostics.map((item) => ({
    ...("code" in item ? { code: item.code } : {}), ...(item.path ? { path: item.path } : {}), message: item.message,
  }));
}

function retryableProposal(diagnostics: ProposalDiagnostic[]) {
  return diagnostics.some(({ code }) => code?.startsWith("STORAGE_") || code?.endsWith("_PENDING") ||
    code?.endsWith("_TARGET_MISSING") || code?.endsWith("_TARGET_EXISTS") || code?.endsWith("_BASE_CONFLICT") ||
    ["CATALOG_BUSY", "CATALOG_MISSING_REFERENCE", "CATALOG_MISSING_FIELD", "CATALOG_MISSING_METRIC", "CHANGE_NOT_SETTLED",
      "CATALOG_LINEAGE_CYCLE", "DOMAIN_UNKNOWN_RELATED_CARD", "FIELD_DUPLICATE_NAME", "KNOWLEDGE_TARGET_CONFLICT", "METRIC_UNKNOWN_FIELD",
      "METRIC_UNKNOWN_METRIC", "METRIC_DEPENDENCY_INVALID", "METRIC_DEPENDENCY_CYCLE", "METRIC_DUPLICATE_NAME",
      "METRIC_DUPLICATE_DERIVATION"].includes(code ?? ""));
}

function normalizeBatchInput(value: unknown): unknown {
  // The persisted request and the request used for validation must have identical JSON semantics.
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) => {
    if (item === undefined || typeof item === "function" || typeof item === "symbol" ||
        (typeof item === "number" && !Number.isFinite(item))) throw new Error("Expected a JSON value");
    return item;
  }));
}

function isPolicyInput(value: unknown): value is AutoReviewPolicyInput {
  return isPlainObject(value) && Object.keys(value).length === 1 && typeof value.enabled === "boolean";
}

function isLegacyPolicyInput(value: unknown): boolean {
  if (!isPlainObject(value) || Object.keys(value).some((key) => !["enabled", "operation", "assetIds", "dimensions"].includes(key))) return false;
  const { enabled, operation, assetIds, dimensions } = value;
  return typeof enabled === "boolean" && operation === "update" &&
    Array.isArray(assetIds) && assetIds.every((id) => typeof id === "string" && id.length > 0 && id.trim() === id) &&
    Array.isArray(dimensions) && dimensions.every((key) => policyDimensions.has(key)) &&
    (!enabled || (assetIds.length > 0 && dimensions.length > 0));
}

function batchTarget(input: JsonObject): Pick<ProposalBatchItem, "document" | "operation"> {
  const { kind, operation } = input;
  if (kind !== "asset" && kind !== "field" && kind !== "domain" && kind !== "metric") return {};
  if (operation !== "create" && operation !== "update") return {};
  const doc = input[kind];
  const id = operation === "create" ? isPlainObject(doc) && doc.id : input[kind + "_id"];
  return typeof id === "string" && id.trim() ? { document: { type: kind, id }, operation } : {};
}

function boundedLimit(limit: number, maximum: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > maximum) {
    throw new RangeError(`limit must be an integer from 1 to ${maximum}`);
  }
  return limit;
}

function requireQuery(query: string) {
  if (!normalizeKnowledgeQuery(query)) throw new RangeError("query must be non-blank");
}

function isWorkbenchChange(record: ChangeRecord) {
  return isAssetCreation(record) || isAssetUpdateProposal(record) || isMetricProposal(record) || isAssetEdit(record) ||
    isKnowledgeProposal(record) || isKnowledgeEdit(record) || record.import_fields !== undefined || isMaintenanceRecord(record) ||
    isLineageAttachment(record);
}

/** File-backed knowledge storage for domain services. */
export class KnowledgeStore {
  readonly #root: string;
  readonly #bundle: SchemaBundle;

  constructor(catalogRoot: string, { bundle = getSchemaBundle() }: { bundle?: SchemaBundle } = {}) {
    if (!catalogRoot.trim()) {
      throw storageError("catalog", catalogRoot, "STORAGE_ROOT", "An explicit catalog directory is required");
    }
    this.#bundle = bundle;
    const root = resolve(catalogRoot);
    try {
      mkdirSync(root, { recursive: true });
      this.#root = realpathSync.native(root);
    } catch (error) {
      throw storageError("catalog", root, "STORAGE_ROOT", "Cannot initialize the catalog directory", error);
    }
    for (const kind of knowledgeKinds) {
      const directory = this.#directory(kind);
      try {
        mkdirSync(directory, { recursive: true });
      } catch (error) {
        throw storageError(kind, directory, "STORAGE_DIRECTORY", "Cannot initialize the resource directory", error);
      }
      requireDirectory(directory, kind);
    }
  }

  list(kind: KnowledgeKind): JsonObject[] {
    return this.#read(kind).entries.map(({ document }) => document);
  }

  listAssetsWithMetadata() {
    return this.listDocumentsWithMetadata("asset");
  }

  listDocumentsWithMetadata(kind: "asset" | KnowledgeObjectKind) {
    return this.#documentsWithMetadata(this.#read(kind).entries);
  }

  listMetricDocumentsWithMetadata() {
    requireDirectory(this.#directory("metric"), "metric");
    const scan = scanDocuments(this.#root, "metric", this.#bundle);
    const unreadable = scan.diagnostics.filter((item) => "code" in item && item.code === "CATALOG_READ_DIRECTORY");
    if (unreadable.length) throw new KnowledgeStorageError(unreadable);
    return this.#documentsWithMetadata(scan.entries.filter(({ schemaValid, id }) => schemaValid && scan.byId.get(id)?.length === 1));
  }

  #documentsWithMetadata(entries: CatalogEntry[]) {
    return entries.map(({ document, source }) => {
      let updatedAt: string | undefined;
      try {
        const metadata = lstatSync(source);
        if (metadata.isFile()) updatedAt = metadata.mtime.toISOString();
      } catch {
        // The catalog can change after the read. The document has no fallback timestamp.
      }
      return { document, updatedAt };
    });
  }

  listAssetBindings() {
    for (const kind of ["field", "metric"] as const) requireDirectory(this.#directory(kind), kind);
    const fields = scanDocuments(this.#root, "field", this.#bundle);
    const metrics = scanDocuments(this.#root, "metric", this.#bundle);
    for (const scan of [fields, metrics]) {
      const unreadable = scan.diagnostics.filter((diagnostic) =>
        "code" in diagnostic && diagnostic.code === "CATALOG_READ_DIRECTORY");
      if (unreadable.length) throw new KnowledgeStorageError(unreadable);
    }
    const bindings = inspectAssetBindings(fields, metrics.entries);
    const summarize = ({ byId }: typeof fields, usable: ReadonlySet<string>) =>
      [...byId].map(([id, [entry]]) => ({ id, name: asString(entry.document.name) || id, usable: usable.has(id) }));
    return { fields: summarize(fields, bindings.fieldIds), metrics: summarize(metrics, bindings.metrics.usableIds) };
  }

  #readMetricCatalog() {
    for (const kind of ["field", "metric"] as const) requireDirectory(this.#directory(kind), kind);
    const fields = scanDocuments(this.#root, "field", this.#bundle);
    const scan = scanDocuments(this.#root, "metric", this.#bundle);
    const { fieldIds, metrics, diagnostics } = inspectAssetBindings(fields, scan.entries);
    return { fieldIds, metrics, diagnostics: [...fields.diagnostics, ...scan.diagnostics, ...diagnostics] };
  }

  matchMetricDraft(scope: unknown, editingId?: string) {
    const draft = { ...(isPlainObject(scope) ? scope : {}), schema_version: "3.0",
      id: editingId ?? "00000000000000000000000000", name: "指标草稿", type: "derived" };
    const extra = isPlainObject(scope) ? Object.keys(scope).find((key) => key !== "parent_metric_ids" && key !== "where") : undefined;
    if (extra !== undefined) return { ...unresolvedMetricDraft([
      { code: "METRIC_SCOPE_PROPERTY", path: "/", message: `指标草稿口径包含未知属性「${extra}」。` },
    ]), diagnostics: [] };
    const validation = validateCandidate("metric", draft, { bundle: this.#bundle });
    if (!validation.ok) return { ...unresolvedMetricDraft(validation.diagnostics.map(({ keyword, path, message }) =>
      ({ code: keyword, path, message }))), diagnostics: [] };
    const { fieldIds, metrics, diagnostics } = this.#readMetricCatalog();
    const candidate = { ...draft, id: editingId ?? "" } as Extract<MetricDocument, { type: "derived" }>;
    const result = matchDerivedMetric(candidate, metrics, fieldIds);
    return { ...result, diagnostics };
  }

  getMetricStructure(id: string) {
    const { metrics } = this.#readMetricCatalog();
    return metricStructure(id, metrics);
  }

  validateAssetDraft(assetId: string | undefined, after: unknown): void {
    const candidate = this.#validateDocument("asset", after);
    if (assetId === undefined) {
      const write = this.#assetCreationWrite(candidate);
      this.#checkManualAssetCreation(candidate, write);
      this.#validateProjection(write);
      return;
    }
    const existing = this.#read("asset").byId.get(assetId)?.[0];
    if (!existing) {
      throw storageError("asset", this.#directory("asset"), "ASSET_EDIT_NOT_FOUND", `Asset "${assetId}" does not exist`);
    }
    const identity = changedAssetIdentity(existing.document, candidate);
    if (identity) this.#rejectAssetIdentity(identity);
    this.#validateProjection(this.#projection("asset", existing.fileName, candidate, reviewYaml));
  }

  get(kind: KnowledgeKind, id: string): JsonObject | undefined {
    return this.#read(kind).byId.get(id)?.[0]?.document;
  }

  searchKnowledge(kind: ChangeDocumentType, query: string, limit = 20) {
    boundedLimit(limit, discoveryLimit.search);
    requireQuery(query);
    return this.#publishedKnowledgeSearch(kind)(query, limit);
  }

  resolveKnowledgeFields(queries: readonly FieldQuery[]) {
    if (queries.length < 1 || queries.length > discoveryLimit.fields) {
      throw new RangeError(`queries must contain 1 to ${discoveryLimit.fields} items`);
    }
    const keys = new Set<string>();
    for (const { key, query, limit = 5 } of queries) {
      if (!key.trim() || key.length > 128 || keys.has(key)) throw new RangeError("queries must have unique non-blank keys");
      keys.add(key);
      requireQuery(query);
      boundedLimit(limit, discoveryLimit.fieldCandidates);
    }
    const search = this.#publishedKnowledgeSearch("field");
    return { items: queries.map(({ key, query, limit = 5 }) => {
      const { status, matches } = search(query, limit);
      return { key, query, status, candidates: matches };
    }) };
  }

  getPublishedKnowledge(kind: ChangeDocumentType, id: string) {
    const { document } = this.#discoveryEntry(kind, id);
    return { kind, id, document };
  }

  getKnowledgeSchema(kind: ChangeDocumentType) {
    return readKnowledgeContract(kind, this.#bundle);
  }

  listPendingChanges({ kind, documentId, limit = 20 }: { kind?: ChangeDocumentType; documentId?: string; limit?: number } = {}) {
    boundedLimit(limit, discoveryLimit.search);
    if (documentId !== undefined && !documentId.trim()) throw new RangeError("document_id must be non-blank");
    const { entries, diagnostics } = this.#discoveryCatalog(["change"]);
    if (diagnostics.length) throw new KnowledgeStorageError(diagnostics);
    const changes = (entries.get("change") ?? []).map(asChange).filter((record) =>
      record.status === "pending" && isWorkbenchChange(record) &&
      (kind === undefined || record.document.type === kind) && (documentId === undefined || record.document.id === documentId));
    changes.sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at) ||
      (left.id < right.id ? -1 : Number(left.id > right.id)));
    return { changes: changes.slice(0, limit).map(({ id, document, operation, status, rationale, created_at, workflow }) => ({
      id, document, operation, status, created_at, ...(rationale ? { rationale: rationale.slice(0, 240) } : {}),
      ...(workflow ? { workflow } : {}),
    })) };
  }

  getKnowledgeChange(id: string) {
    const baseline = this.#proposalBaseline();
    const entry = this.#discoveryEntry("change", id, baseline);
    const change = asChange(entry);
    let candidate = change.apply?.after ?? (isAssetUpdateProposal(change) ? assetUpdateCandidate(change) :
      isMetricProposal(change) ? metricProposalCandidate(change) : isKnowledgeProposal(change) ? knowledgeProposalCandidate(change) :
      change.proposal);
    let diagnostics: readonly CatalogDiagnostic[] = [];
    try {
      if (isAssetUpdateProposal(change) && change.status === "pending") {
        const plan = this.#assetUpdatePlan(entry, change, undefined, undefined, baseline);
        candidate = plan.candidate ?? candidate;
        diagnostics = plan.diagnostics;
      } else if (change.import_fields !== undefined) {
        diagnostics = this.#assetImportDetail(entry, change).diagnostics;
      } else if (isLineageAttachment(change)) {
        diagnostics = this.#lineageDetail(entry, change).diagnostics;
      }
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      diagnostics = error.diagnostics;
    }
    return { change, ...(candidate ? { candidate } : {}), diagnostics };
  }

  #discoveryCatalog(kinds: readonly KnowledgeKind[], baseline?: ProposalPreview["baseline"]) {
    if (!baseline) for (const kind of knowledgeKinds) requireDirectory(this.#directory(kind), kind);
    const entries = new Map<KnowledgeKind, readonly CatalogEntry[]>();
    const { diagnostics } = inspectCatalog(this.#root, this.#bundle, [], undefined, (type, found) => entries.set(type, found), baseline);
    return { entries, diagnostics: diagnostics.filter((item) => item.kind === "catalog" || kinds.includes(item.kind)) };
  }

  #publishedKnowledgeSearch(kind: ChangeDocumentType) {
    const hasBindings = kind === "asset" || kind === "field";
    const { entries, diagnostics } = this.#discoveryCatalog(hasBindings ? ["asset", "field"] : [kind]);
    if (diagnostics.length) throw new KnowledgeStorageError(diagnostics);
    const of = (type: KnowledgeKind) => (entries.get(type) ?? []).filter(({ schemaValid }) => schemaValid);
    return createKnowledgeSearch(kind, of(kind), hasBindings ? of("asset") : [], kind === "asset" ? of("field") : []);
  }

  #discoveryEntry(kind: KnowledgeKind, id: string, baseline?: ProposalPreview["baseline"]) {
    if (!id.trim() || /[/\\]/u.test(id)) throw new RangeError("id must be a stable knowledge ID");
    const { entries, diagnostics } = this.#discoveryCatalog([kind], baseline);
    const matches = entries.get(kind)?.filter((entry) => entry.id === id) ?? [];
    const sources = new Set(matches.map(({ source }) => source));
    const issues = diagnostics.filter(({ source }) => {
      if (sources.has(source) || source === this.#directory(kind) || source === this.#root) return true;
      const name = basename(source);
      return kind === "asset" ? ["table", "view"].some((type) => name === assetFileName(type, id) || name === assetFileName(type, id, ".yml")) :
        isTolerantIdFileName(name, id);
    });
    if (issues.length) throw new KnowledgeStorageError(issues);
    if (matches.length > 1) throw this.#duplicate(kind, id, matches);
    if (!matches[0]) throw storageError(kind, this.#directory(kind), "KNOWLEDGE_NOT_FOUND", `Knowledge ${kind} "${id}" does not exist`);
    return matches[0];
  }

  create(kind: KnowledgeKind, document: unknown): void {
    this.#write("create", kind, document);
  }

  replace(kind: KnowledgeKind, id: string, document: unknown): void {
    this.#write("replace", kind, document, id);
  }

  previewMaintenance(request: MaintenanceRequest): MaintenancePreview {
    const { source, after, revision, blockers } = this.#prepareMaintenance(request);
    return { id: generateUlid(Date.now()), documentId: source.id, revision, blockers,
      ...(after ? { targetId: asString(after.id) } : {}) };
  }

  getMaintenance(id: string): MaintenanceRecord | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isMaintenanceRecord(record) ? record : undefined;
  }

  applyMaintenance(input: MaintenanceInput): MaintenanceRecord {
    const { id, by, target, reason, revision, kind, documentId } = this.#copy("change", input);
    const directory = this.#directory("change");
    requireText(by, directory, "/proposer", "MAINTENANCE_INPUT");
    if (kind !== "asset" && target !== undefined) {
      throw invalidMetadata(directory, "/target", "只有资产可以改名。", "MAINTENANCE_INPUT");
    }
    if (target === undefined || reason !== undefined) requireText(reason, directory, "/rationale", "MAINTENANCE_INPUT");
    return this.#withCatalogWrite(() => {
      const changes = this.#read("change");
      const entry = changes.byId.get(id)?.[0];
      if (entry) {
        const record = asChange(entry);
        if (isMaintenanceRecord(record) && record.document.type === kind && record.apply.before.id === documentId &&
            record.proposer === by && record.maintenance.source_revision === revision && record.rationale === reason &&
            (target === undefined ? record.operation === "delete" : record.operation === "update" &&
              isDeepStrictEqual(renamedAsset(record.apply.before, target), record.apply.after))) {
          return this.#settleMaintenance(record, entry);
        }
        throw storageError("change", entry.source, "MAINTENANCE_ID_CONFLICT", "该请求 ID 已用于其他操作。");
      }
      const prepared = this.#prepareMaintenance({ kind, documentId, target });
      this.#requireUnblocked(prepared.blockers);
      if (prepared.revision !== revision) {
        throw storageError(kind, prepared.source.source, "MAINTENANCE_STALE", `对象 ${documentId} 已变化，请重新预览。`);
      }
      const at = new Date(this.#nextChangeTime(changes.entries)).toISOString();
      const record: MaintenanceRecord = {
        schema_version: "1.0", id, workflow: "document-maintenance", origin: "human", proposer: by,
        document: { type: kind, id: prepared.after ? asString(prepared.after.id) : documentId },
        operation: prepared.after ? "update" : "delete", status: "applying", created_at: at,
        ...(reason === undefined ? {} : { rationale: reason }),
        apply: { at, before: prepared.source.document, after: prepared.after ?? {} },
        maintenance: { source_file: prepared.source.fileName, source_revision: revision,
          ...(prepared.targetFile ? { target_file: prepared.targetFile } : {}) },
      };
      this.#validateDocument("change", record);
      return this.#settleMaintenance(record);
    });
  }

  resumeMaintenance(id: string): MaintenanceRecord {
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!record || !isMaintenanceRecord(record)) {
        throw storageError("change", this.#directory("change"), "MAINTENANCE_NOT_FOUND", `找不到操作 ${id}。`);
      }
      return this.#settleMaintenance(record, entry);
    });
  }

  #prepareMaintenance({ kind, documentId, target }: MaintenanceRequest) {
    if (!CHANGE_DOCUMENT_TYPES.includes(kind) || (target !== undefined && kind !== "asset")) {
      throw invalidMetadata(this.#directory("change"), "/document/type", "对象类型不支持此操作。", "MAINTENANCE_INPUT");
    }
    const scan = this.#read(kind);
    const source = scan.byId.get(documentId)?.[0];
    if (!source) throw storageError(kind, this.#directory(kind), "MAINTENANCE_NOT_FOUND", `找不到对象 ${documentId}。`);
    const revision = fileRevision(source.source);
    if (!revision) throw storageError(kind, source.source, "MAINTENANCE_STALE", `对象 ${documentId} 的文件已变化。`);
    const after = target === undefined ? undefined : this.#validateDocument("asset", renamedAsset(source.document, target));
    const targetId = after && asString(after.id);
    const targetFile = after && maintenanceTargetFile(after, source.fileName);
    const blockers = this.#maintenanceBlockers(kind, documentId, targetId || undefined);
    if (targetId && targetFile) {
      for (const path of locatorPaths(source.document, targetId)) {
        blockers.push({ kind, id: source.id, source: source.source, path, code: "MAINTENANCE_REFERENCE",
          message: `该上游位置 ${targetId} 会在改名后引用资产自身。` });
      }
      const targetPath = join(this.#directory(kind), targetFile);
      const existing = scan.byId.get(targetId)?.[0];
      if (existing || fileRevision(targetPath) !== undefined) {
        blockers.push({ kind, id: targetId, source: existing?.source ?? targetPath, path: "/id",
          code: "MAINTENANCE_TARGET_OCCUPIED", message: `目标 ${targetId} 已被占用。` });
      }
    }
    return { source, revision, after, targetFile, blockers };
  }

  #maintenanceBlockers(kind: ChangeDocumentType, id: string, targetId?: string, except?: string): MaintenanceBlocker[] {
    const blockers: MaintenanceBlocker[] = [];
    const documents = new Map(CHANGE_DOCUMENT_TYPES.map((type) => [type, this.#read(type)]));
    for (const from of CHANGE_DOCUMENT_TYPES) {
      // A rename can briefly have both versions on disk. They are the same subject of the operation.
      for (const entry of documents.get(from)!.entries) {
        if (from === kind && (entry.id === id || entry.id === targetId)) continue;
        for (const path of referencePaths(from, entry.document, kind, id)) {
          blockers.push({ kind: from, id: entry.id, source: entry.source, path,
            code: "MAINTENANCE_REFERENCE", message: `${entry.id} 在 ${path} 引用了 ${id}。` });
        }
        if (from === "asset") for (const path of locatorPaths(entry.document, targetId)) {
          blockers.push({ kind: from, id: entry.id, source: entry.source, path, code: "MAINTENANCE_REFERENCE",
            message: `${entry.id} 的 ${path} 指向改名目标 ${targetId}。` });
        }
      }
    }
    const changes = this.#read("change").entries;
    const edges = validHistoryEdges(changes, this.#bundle);
    for (const entry of changes) {
      if (entry.id === except) continue;
      const record = asChange(entry);
      const resolved = resolveDocumentId(edges, record.document.type, record.document.id, record.created_at, record.id);
      const live = documents.get(record.document.type)?.byId.get(resolved)?.[0]?.document;
      for (const path of openChangePaths(record, kind, id, targetId, resolved, live, this.#bundle)) {
        blockers.push({ kind: "change", id: entry.id, source: entry.source, path,
          code: "MAINTENANCE_OPEN_CHANGE", message: `请先处理未结束的变更 ${entry.id}。` });
      }
    }
    return blockers;
  }

  #requireUnblocked(blockers: MaintenanceBlocker[]): void {
    if (blockers.length) throw new KnowledgeStorageError(blockers.map(({ id, ...blocker }) => ({ ...blocker, relatedId: id })));
  }

  #settleMaintenance(record: MaintenanceRecord, entry?: CatalogEntry): MaintenanceRecord {
    if (record.status === "applied") return record;
    const kind = record.document.type;
    const { source_file, target_file, source_revision } = record.maintenance;
    const beforeId = asString(record.apply.before.id);
    const targetId = target_file ? record.document.id : undefined;
    const directory = this.#directory(kind);
    const source = join(directory, source_file);
    const target = target_file && join(directory, target_file);
    const staged = join(directory, ".maintenance-" + record.id);
    const snapshot = record.apply.after;
    const stagedWrite = target_file && this.#projection(kind, target_file, snapshot, knowledgeYaml);
    const conflict = (path: string, id: string) => new KnowledgeStorageError([{
      kind, source: path, path: "/id", relatedId: id, code: "MAINTENANCE_RECOVERY_CONFLICT",
      message: `对象 ${id} 的文件身份或内容与已保存的操作不符。`,
    }]);
    const scan = this.#read(kind);
    const liveSource = scan.byId.get(beforeId)?.[0];
    const liveTarget = targetId && scan.byId.get(targetId)?.[0];
    const revision = fileRevision(source);
    const installed = target && fileRevision(target);
    if ((revision !== undefined && (revision !== source_revision || liveSource?.fileName !== source_file ||
          !isDeepStrictEqual(liveSource?.document, record.apply.before))) || (revision === undefined && liveSource)) {
      throw conflict(liveSource?.source ?? source, beforeId);
    }
    const stageRevision = fileRevision(staged);
    if (target && targetId) {
      if ((liveTarget && liveTarget.fileName !== target_file) || (installed !== undefined &&
          (!installed || installed !== stageRevision || !isDeepStrictEqual(liveTarget && liveTarget.document, snapshot)))) {
        throw conflict((liveTarget && liveTarget.source) || target, targetId);
      }
      if (revision === undefined && installed === undefined) throw conflict(source, beforeId);
    } else if ((stageRevision !== undefined && stageRevision !== source_revision) ||
        (revision === undefined && stageRevision === undefined)) {
      throw conflict(stageRevision === undefined ? source : staged, beforeId);
    }
    this.#requireUnblocked(this.#maintenanceBlockers(kind, beforeId, targetId, record.id));
    const fileName = entry?.fileName ?? record.id + ".yaml";
    const applied: MaintenanceRecord = { ...record, status: "applied" };
    const settled = this.#projection("change", fileName, applied, knowledgeYaml);
    this.#validateProjection(stagedWrite ? [stagedWrite, settled] : settled, source, { kind, fileName: source_file });
    if (!entry) this.#publish(this.#projection("change", fileName, record, knowledgeYaml), "create");
    if (target && stagedWrite && installed === undefined) {
      if (stageRevision === undefined) publishYaml(staged, stagedWrite.text, "create");
      else if (!stageRevision || readFileSync(staged, "utf8") !== stagedWrite.text) throw conflict(staged, record.document.id);
      try {
        linkSync(staged, target);
      } catch (error) {
        if (codeOf(error) === "EEXIST") throw conflict(target, record.document.id);
        throw error;
      }
    }
    const requirePublishedTarget = () => {
      if (target && stagedWrite && (!fileRevision(staged) || fileRevision(target) !== fileRevision(staged) ||
          readFileSync(target, "utf8") !== stagedWrite.text)) throw conflict(target, record.document.id);
    };
    requirePublishedTarget();
    if (revision !== undefined) {
      if (fileRevision(source) !== source_revision) throw conflict(source, beforeId);
      if (!target && stageRevision === undefined) linkSync(source, staged);
      if (!target && fileRevision(staged) !== source_revision) throw conflict(staged, beforeId);
      unlinkSync(source);
    }
    requirePublishedTarget();
    this.#publish(settled, "replace");
    try { unlinkSync(staged); } catch { /* The settled record and published target are already durable. */ }
    return applied;
  }

  listAssetCreations(): AssetCreationRecord[] {
    return this.#read("change").entries.map(asChange).filter(isAssetCreation);
  }

  getAssetCreation(id: string): AssetCreationRecord | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isAssetCreation(record) ? record : undefined;
  }

  submitAssetCreation(input: AssetCreationInput): AssetCreationRecord {
    return this.#submitAssetCreation(input);
  }

  submitAssistantAssetCreation(input: Omit<AssetCreationInput, "proposer">) {
    return this.#submitForAutomaticReview((id) => this.#submitAssetCreation({ ...input, proposer: assistant }, id));
  }

  #submitAssetCreation(input: AssetCreationInput, reservedId?: string, preview?: ProposalPreview): AssetCreationRecord {
    const source = this.#directory("change");
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected an asset creation request");
    const { asset, proposer, rationale, evidence, dshSessionId } = this.#copy("change", input);
    requireText(proposer, source, "/proposer");
    requireText(rationale, source, "/rationale");
    if (dshSessionId !== undefined) requireText(dshSessionId, source, "/dsh_session_id");
    const candidate = this.#validateDocument("asset", asset);
    const id = asString(candidate.id);
    const assetWrite = this.#assetCreationWrite(candidate);

    return this.#writeProposal(reservedId, () => {
      this.#checkAssetTarget(id, assetWrite, undefined, preview?.baseline);
      const changes = this.#read("change", preview?.baseline);
      if (changes.entries.map(asChange).some((record) =>
        record.operation === "create" && record.status === "pending" &&
        record.document.type === "asset" && record.document.id === id)) {
        throw storageError("change", source, "ASSET_CREATION_PENDING", `Asset "${id}" already has a pending creation proposal`);
      }
      const now = this.#nextChangeTime(changes.entries);
      const record: AssetCreationRecord = {
        schema_version: "1.0",
        id: reservedId ?? generateUlid(now),
        document: { type: "asset", id },
        operation: "create",
        origin: "agent",
        status: "pending",
        proposal: candidate,
        proposer,
        rationale,
        ...(evidence === undefined ? {} : { evidence }),
        ...(dshSessionId === undefined ? {} : { dsh_session_id: dshSessionId }),
        created_at: new Date(now).toISOString(),
      };
      this.#validateDocument("change", record);
      const changeWrite = this.#projection("change", record.id + ".yaml", record, reviewYaml);
      if (!preview) requireUnoccupiedPath("change", join(source, changeWrite.fileName));
      this.#verifyProposalProjection(assetWrite, preview);
      this.#verifyProposalProjection(changeWrite, preview);
      const persisted = parse(changeWrite.text) as AssetCreationRecord;
      if (preview) preview.candidate = persisted.proposal;
      else this.#publish(changeWrite, "create");
      return persisted;
    }, preview);
  }

  approveAssetCreation(id: string, review: AssetCreationReviewInput): AssetCreationRecord {
    return this.#reviewAssetCreation(id, review, "approved");
  }

  rejectAssetCreation(id: string, review: AssetCreationReviewInput): AssetCreationRecord {
    return this.#reviewAssetCreation(id, review, "rejected");
  }

  submitAssetImport(input: AssetImportInput): AssetImportRecord {
    return this.#submitAssetImport(input);
  }

  submitAssistantAssetImport(input: AssetImportInput) {
    return this.#submitForAutomaticReview((id) => this.#submitAssetImport(input, id));
  }

  #submitAssetImport(input: AssetImportInput, reservedId?: string): AssetImportRecord {
    const source = this.#directory("change");
    const code = "ASSET_IMPORT_INPUT";
    const request = this.#copy("change", input);
    if (!isPlainObject(request)) throw invalidMetadata(source, "/", "需要联合建档请求。", code);
    const extra = Object.keys(request).find((key) =>
      !["asset", "fields", "metrics", "rationale", "evidence", "dshSessionId"].includes(key));
    if (extra) throw invalidMetadata(source, "/" + extra, "联合建档请求包含未支持的参数。", code);
    const { asset, fields, metrics, rationale, evidence, dshSessionId } = request;
    requireText(dshSessionId, source, "/dsh_session_id", code);
    requireText(rationale, source, "/rationale", code);
    if (!Array.isArray(fields) || !fields.length || !Array.isArray(metrics)) {
      throw invalidMetadata(source, "/import_fields", "至少需要一个新字段，指标使用数组。", code);
    }
    const proposal = this.#importSnapshot("asset", asset);
    const newFields = fields.map((field) => this.#importSnapshot("field", field));
    const newMetrics = metrics.map((metric) => this.#importSnapshot("metric", metric) as unknown as MetricDocument);
    if (new Set(newFields.map(({ id }) => id)).size !== newFields.length ||
        new Set(newMetrics.map(({ id }) => id)).size !== newMetrics.length) {
      throw invalidMetadata(source, "/import_fields", "联合包内的新建成员 ID 重复。", "ASSET_IMPORT_DUPLICATE_MEMBER");
    }
    return this.#writeProposal(reservedId, () => {
      const dependencies = this.#readImportDependencies(proposal, newFields, newMetrics);
      this.#requireImportDiagnostics(dependencies.diagnostics);
      const entries = this.#read("change").entries;
      const assetId = asString(proposal.id);
      if (entries.map(asChange).some((record) => record.operation === "create" &&
          record.status === "pending" && record.document.type === "asset" && record.document.id === assetId)) {
        throw storageError("change", source, "ASSET_CREATION_PENDING", `资产 "${assetId}" 已有待审创建提案。`);
      }
      const now = this.#nextChangeTime(entries);
      const record: AssetImportRecord = {
        schema_version: "1.0", id: reservedId ?? generateUlid(now), workflow: "asset-dependency-import", operation: "create",
        origin: "agent", document: { type: "asset", id: assetId }, status: "pending", proposer: assistant,
        dsh_session_id: dshSessionId, rationale, ...(evidence === undefined ? {} : { evidence }),
        created_at: new Date(now).toISOString(), proposal, import_fields: newFields, import_metrics: newMetrics,
        import_dependencies: dependencies.current,
      };
      const targets = this.#inspectImportMembers(record);
      this.#requireImportDiagnostics(targets.diagnostics);
      const changeWrite = this.#projection("change", record.id + ".yaml", record, knowledgeYaml);
      requireUnoccupiedPath("change", join(source, changeWrite.fileName));
      this.#validateProjection([...targets.writes, changeWrite]);
      this.#publish(changeWrite, "create");
      return parse(changeWrite.text) as AssetImportRecord;
    });
  }

  getAssetImport(id: string): AssetImportPreview | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    if (!entry) return undefined;
    const record = asChange(entry);
    if (record.import_fields === undefined) return undefined;
    return this.#assetImportDetail(entry, record);
  }

  previewAssetImport(id: string, input: unknown): AssetImportPreview {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    if (!entry || !record || !isAssetImport(record)) {
      throw storageError("change", this.#directory("change"), "ASSET_IMPORT_NOT_FOUND", `找不到联合建档提案 ${id}。`);
    }
    this.#requirePendingImport(entry, record);
    try {
      return this.#assetImportDetail(entry, record, this.#normalizeImportCandidate(entry, record, input));
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return { record, members: [], diagnostics: [...error.diagnostics], dependencies: [] };
    }
  }

  #requirePendingImport(entry: CatalogEntry, record: AssetImportRecord) {
    if (record.status !== "pending") {
      throw storageError("change", entry.source, "ASSET_IMPORT_REVIEW_CONFLICT", `状态 ${record.status} 已有审阅决定。`);
    }
  }

  #importSnapshot(kind: "asset" | "field" | "metric", document: unknown) {
    return this.#validateDocument(kind, parse(formatCatalogYaml(this.#validateDocument(kind, document), knowledgeYaml)));
  }

  #normalizeImportCandidate(entry: CatalogEntry, record: AssetImportRecord, input: unknown): AssetImportCandidate {
    const candidate = this.#copy("change", input);
    const invalid = (path: string, message: string) => invalidMetadata(entry.source, path, message, "ASSET_IMPORT_CANDIDATE");
    if (!isPlainObject(candidate) || Object.keys(candidate).some((key) => !["asset", "fields", "metrics"].includes(key)) ||
        !Array.isArray(candidate.fields) || !Array.isArray(candidate.metrics)) {
      throw invalid("/candidate", "需要资产、字段及指标候选。");
    }
    const snapshot = (kind: "asset" | "field" | "metric", document: unknown, prefix: string) => {
      try {
        return this.#importSnapshot(kind, document);
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        throw new KnowledgeStorageError(error.diagnostics.map((issue) => ({ ...issue, source: entry.source,
          path: prefix + (issue.path === "/" ? "" : issue.path ?? "") })));
      }
    };
    const asset = snapshot("asset", candidate.asset, "/candidate/asset");
    const identity = changedAssetIdentity(record.proposal, asset);
    if (identity) throw invalid(`/candidate/asset/${identity}`, "资产目标身份不可修改。");
    const members = (kind: "field" | "metric", submitted: { id?: unknown; type?: unknown }[], edited: unknown[]) => {
      const prefix = kind === "field" ? "/candidate/fields" : "/candidate/metrics";
      if (edited.length !== submitted.length) throw invalid(prefix, "包内草稿清单不可修改。");
      return submitted.map((original, index) => {
        const path = `${prefix}/${index}`;
        const item = edited[index];
        if (!isPlainObject(item) || item.id !== original.id) throw invalid(path + "/id", "包内草稿 ID 不可修改。");
        if (kind === "metric" && item.type !== original.type) throw invalid(path + "/type", "包内草稿的指标类型不可修改。");
        return snapshot(kind, item, path);
      });
    };
    return { asset, fields: members("field", record.import_fields, candidate.fields),
      metrics: members("metric", record.import_metrics, candidate.metrics) as unknown as MetricDocument[] };
  }

  #assetImportDetail(entry: CatalogEntry, record: ChangeRecord, candidate?: AssetImportCandidate): AssetImportPreview {
    if (!isAssetImport(record)) {
      return { record, members: [], diagnostics: [], dependencies: (record.import_dependencies ?? []).map((before) => ({
        before, current: record.apply?.import_dependencies?.find(({ type, id }) => type === before.type && id === before.id) ?? before,
      })) };
    }
    const dependencyCheck = this.#inspectImportDependencies(record, candidate);
    const targets = this.#inspectImportMembers(record, dependencyCheck.plan);
    const diagnostics = [...targets.diagnostics, ...dependencyCheck.diagnostics];
    if ((record.status === "pending" || record.status === "applying") && !diagnostics.length) {
      try {
        const intent = record.status === "pending" ? this.#assetImportIntent(record, dependencyCheck.plan, {
          at: record.created_at, by: record.proposer, outcome: "approved",
        }, dependencyCheck.current, targets.targets) : record;
        const projected = { ...intent, status: "applied" as const };
        this.#validateProjection([...targets.writes, this.#projection("change", entry.fileName, projected, knowledgeYaml)]);
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        diagnostics.push(...error.diagnostics);
      }
    }
    return {
      record, members: targets.members, diagnostics, dependencies: dependencyCheck.differences,
      confirmation: diagnostics.length ? undefined : this.#importConfirmation(record, dependencyCheck, targets.targets, candidate),
      ...(candidate && { plan: dependencyCheck.plan }),
      removed: this.#removedImportDrafts(record, dependencyCheck.plan),
    };
  }

  reviewAssetImport(id: string, decision: "approve" | "reject",
    input: AssetCreationReviewInput & { confirmation?: string; candidate?: unknown }): AssetImportRecord {
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isAssetImport(record)) {
        throw storageError("change", this.#directory("change"), "ASSET_IMPORT_NOT_FOUND", `找不到联合建档提案 ${id}。`);
      }
      if (decision !== "approve" && decision !== "reject") {
        throw invalidMetadata(entry.source, "/review/outcome", "联合建档审阅决定无效。", "ASSET_IMPORT_INPUT");
      }
      const review = this.#reviewDecision(input, entry.source, decision === "approve" ? "approved" : "rejected", "ASSET_IMPORT_INPUT");
      if (input.candidate !== undefined) {
        this.#requirePendingImport(entry, record);
        if (decision !== "approve") throw invalidMetadata(entry.source, "/candidate", "仅批准可提交修正候选。", "ASSET_IMPORT_INPUT");
      }
      if ((record.status === "applied" && decision === "approve") ||
          (record.status === "rejected" && decision === "reject")) return record;
      if (record.status === "applying" && decision === "approve") {
        const targets = this.#inspectImportMembers(record);
        this.#requireImportDiagnostics([...targets.diagnostics, ...this.#inspectImportDependencies(record).diagnostics]);
        return this.#settleDocumentChange(record, entry, targets.writes, "create");
      }
      this.#requirePendingImport(entry, record);
      if (decision === "reject") {
        const rejected: AssetImportRecord = { ...record, status: "rejected", review };
        const write = this.#projection("change", entry.fileName, rejected, knowledgeYaml);
        this.#validateProjection(write);
        this.#publish(write, "replace");
        return rejected;
      }
      const candidate = input.candidate === undefined ? undefined : this.#normalizeImportCandidate(entry, record, input.candidate);
      return this.#approveAssetImport(entry, record, review, input.confirmation, candidate);
    });
  }

  #approveAssetImport(entry: CatalogEntry, record: AssetImportRecord, review: ChangeReview,
    confirmation?: string, candidate?: AssetImportCandidate): AssetImportRecord {
    const dependencies = this.#inspectImportDependencies(record, candidate);
    const { plan } = dependencies;
    const targets = this.#inspectImportMembers(record, plan);
    this.#requireImportDiagnostics([...targets.diagnostics, ...dependencies.diagnostics]);
    if (this.#importConfirmation(record, dependencies, targets.targets, candidate) !== confirmation) {
      const changed = dependencies.differences.flatMap(({ before, current }, index): CatalogDiagnostic[] =>
        isDeepStrictEqual(before, current) ? [] : [{
          kind: "change", source: entry.source, path: `/import_dependencies/${index}`,
          relatedId: current?.id ?? before?.id, code: "ASSET_IMPORT_DEPENDENCY_CHANGED",
          message: `依赖 ${current?.name ?? before?.name}（${current?.id ?? before?.id}）与原提交有差异，请重新预览和确认。`,
        }]);
      if (candidate) {
        changed.unshift({
          kind: "change", source: entry.source, path: "/candidate", code: "ASSET_IMPORT_CONFIRMATION_CHANGED",
          message: "候选、目标或复用依赖与确认依据不一致，请重新预览和确认。",
        });
        for (const { type, id, name } of dependencies.current) {
          for (const location of dependencies.references.get(type + ":" + id) ?? []) {
            changed.push({
              kind: location.kind, source: location.id, path: location.path, relatedId: id,
              code: "ASSET_IMPORT_CONFIRMATION_CHANGED", message: `请核对复用依赖 ${name}（${id}）。`,
            });
          }
        }
      }
      if (!changed.length) changed.push({
        kind: "change", source: entry.source, path: "/import_dependencies", code: "ASSET_IMPORT_DEPENDENCY_CHANGED",
        message: "依赖已恢复为提案提交时的定义，请返回预览并核对当前依赖。",
      });
      this.#requireImportDiagnostics(changed);
    }
    const applying = this.#assetImportIntent(record, plan, review, dependencies.current, targets.targets);
    return this.#settleDocumentChange(applying, entry, targets.writes, "create");
  }

  #assetImportIntent(record: AssetImportRecord, plan: AssetImportCandidate, review: ChangeReview,
    dependencies: ImportDependency[], targets: ImportTarget[]): AssetImportRecord {
    if (hasAssetImportEdits(record, plan)) review = { ...review, outcome: "approved_with_edits" };
    return {
      ...record, status: "applying", review,
      apply: { at: review.at, after: plan.asset, fields_after: plan.fields, metrics_after: plan.metrics,
        import_dependencies: dependencies, import_targets: targets },
    };
  }

  #requireImportDiagnostics(diagnostics: CatalogDiagnostic[]): void {
    if (diagnostics.length) throw new KnowledgeStorageError(diagnostics);
  }

  #importConfirmation(record: AssetImportRecord, { current }: { current: ImportDependency[] },
    targets: ImportTarget[], candidate?: AssetImportCandidate) {
    if (record.status === "pending" && (candidate || !isDeepStrictEqual(record.import_dependencies, current))) {
      return importFingerprint({ record, candidate, targets, current });
    }
  }

  #importSnapshotFromRecord(record: AssetImportRecord): AssetImportCandidate {
    return { asset: record.apply?.after ?? record.proposal, fields: record.apply?.fields_after ?? record.import_fields,
      metrics: record.apply?.metrics_after ?? record.import_metrics };
  }

  #removedImportDrafts(record: AssetImportRecord, plan: AssetImportCandidate) {
    const fields = new Set(plan.fields.map(({ id }) => id));
    const metrics = new Set(plan.metrics.map(({ id }) => id));
    return [
      ...record.import_fields.filter(({ id }) => !fields.has(id))
        .map(({ id, name }) => ({ type: "field" as const, id: asString(id), name: asString(name) })),
      ...record.import_metrics.filter(({ id }) => !metrics.has(id))
        .map(({ id, name }) => ({ type: "metric" as const, id, name })),
    ];
  }

  #readImportDependencies(asset: JsonObject, fields: JsonObject[], metrics: MetricDocument[], editing = false) {
    const scans = {
      field: scanDocuments(this.#root, "field", this.#bundle),
      metric: scanDocuments(this.#root, "metric", this.#bundle),
    };
    const current: ImportDependency[] = [];
    const definitions = new Map<string, JsonObject>();
    const diagnostics: CatalogDiagnostic[] = [];
    const reachable = importDependencyKeys(asset, fields, metrics, (id) => {
      const entries = scans.metric.byId.get(id);
      return entries?.length === 1 && entries[0]?.schemaValid
        ? entries[0].document as unknown as MetricDocument : undefined;
    });
    const { keys, unusedFields, unusedMetrics, references } = reachable;
    if (!editing && (unusedFields.length || unusedMetrics.length)) {
      diagnostics.push({
        kind: "change", source: this.#directory("change"), path: "/import_fields", code: "ASSET_IMPORT_UNUSED_MEMBER",
        message: "资产未引用这些成员：" + [...unusedFields, ...unusedMetrics].map(({ id }) => id).join("、"),
      });
    }
    if (editing) {
      const draftMetrics = new Set(metrics.map(({ id }) => id));
      for (const [type, drafts] of [["field", reachable.fields], ["metric", reachable.metrics]] as const) {
        for (const { id } of drafts) {
          for (const location of references.get(type + ":" + id) ?? []) {
            if (location.kind === "metric" && !draftMetrics.has(location.id)) {
              diagnostics.push({ kind: location.kind, source: location.id, path: location.path, relatedId: asString(id),
                code: "ASSET_IMPORT_DEPENDENCY_UNAVAILABLE", message: `已发布指标 ${location.id} 引用了尚未发布的草稿 ${id}。` });
            }
          }
        }
      }
    }
    for (const { type, id } of keys) {
      const entries = scans[type].byId.get(id) ?? [];
      const entry = entries[0];
      if (entries.length !== 1 || !entry?.schemaValid) {
        for (const location of references.get(type + ":" + id) ?? []) {
          diagnostics.push({ kind: location.kind, source: location.id, path: location.path, relatedId: id,
            code: "ASSET_IMPORT_DEPENDENCY_UNAVAILABLE", message: `无法读取唯一且有效的${type === "field" ? "字段" : "指标"}依赖 ${id}。` });
        }
      } else {
        current.push({ type, id, name: asString(entry.document.name), hash: importFingerprint(entry.document) });
        definitions.set(type + ":" + id, entry.document);
      }
    }
    return { current, diagnostics, definitions, references, plan: { asset, fields: reachable.fields, metrics: reachable.metrics } };
  }

  #inspectImportDependencies(record: AssetImportRecord, candidate?: AssetImportCandidate) {
    const original = record.import_dependencies;
    const settled = record.apply?.import_dependencies ?? original;
    const closed = record.status === "applied" || record.status === "rejected";
    const snapshot = candidate ?? this.#importSnapshotFromRecord(record);
    const { current, diagnostics, definitions, plan, references } = closed
      ? { current: settled, diagnostics: [] as CatalogDiagnostic[], definitions: undefined, plan: snapshot, references: new Map() }
      : this.#readImportDependencies(snapshot.asset, snapshot.fields, snapshot.metrics, candidate !== undefined);
    const compare = (prior: ImportDependency[]) => {
      const priorByKey = new Map(prior.map((item) => [item.type + ":" + item.id, item]));
      const currentByKey = new Map(current.map((item) => [item.type + ":" + item.id, item]));
      return [...new Set([...priorByKey.keys(), ...currentByKey.keys()])].sort()
        .map((key) => ({ before: priorByKey.get(key), current: currentByKey.get(key), definition: definitions?.get(key) }));
    };
    if (record.status === "applying") {
      for (const difference of compare(settled)) {
        if (!isDeepStrictEqual(difference.current, difference.before)) {
          const dependency = difference.before ?? difference.current!;
          diagnostics.push({ kind: dependency.type, source: this.#directory(dependency.type), path: "/id", relatedId: dependency.id,
            code: "ASSET_IMPORT_RECOVERY_CONFLICT", message: `依赖 ${dependency.name}（${dependency.id}）与首次批准时的定义不符。` });
        }
      }
    }
    return { current, diagnostics, differences: compare(original), plan: candidate ? plan : snapshot, references };
  }

  #inspectImportMembers(record: AssetImportRecord, plan = this.#importSnapshotFromRecord(record)) {
    const members: AssetImportPreview["members"] = [];
    const writes: CatalogWrite[] = [];
    const diagnostics: CatalogDiagnostic[] = [];
    const snapshots = importMembers(plan.asset, plan.fields, plan.metrics);
    const targets = snapshots.map(({ target }) => target);
    const continuing = record.status === "applying";
    if (continuing && !matchesAssetImportApproval(record)) {
      diagnostics.push({ kind: "change", source: join(this.#directory("change"), record.id + ".yaml"), path: "/apply",
        code: "ASSET_IMPORT_RECOVERY_CONFLICT", message: "首次批准保存的成员快照、目标路径或决定与联合提案不符。" });
    }
    const scans = new Map<"asset" | "field" | "metric", ReturnType<typeof scanDocuments>>();
    for (const { target: { type, id, file }, document } of snapshots) {
      const path = join(this.#directory(type), file);
      if (record.status === "applied" || record.status === "rejected") {
        members.push({ type, id, path, status: record.status === "applied" ? "applied" : "pending" });
        continue;
      }
      let scan = scans.get(type);
      if (!scan) {
        scan = scanDocuments(this.#root, type, this.#bundle);
        scans.set(type, scan);
      }
      const existing = scan.byId.get(id) ?? [];
      const occupant = lstatSync(path, { throwIfNoEntry: false });
      if (continuing && existing.length === 1 && existing[0]?.fileName === file &&
          occupant?.isFile() && existing[0].schemaValid && isDeepStrictEqual(existing[0].document, document)) {
        members.push({ type, id, path, status: "published" });
      } else if (existing.length || occupant) {
        const source = existing.find(({ fileName }) => fileName !== file)?.source ?? path;
        const code = continuing ? "ASSET_IMPORT_RECOVERY_CONFLICT" : existing.length ? "ASSET_IMPORT_TARGET_EXISTS" : "STORAGE_PATH_OCCUPIED";
        members.push({ type, id, path: source, status: "conflict" });
        diagnostics.push({ kind: type, source, path: "/id", relatedId: id, code,
          message: continuing ? `成员 ${id} 的文件内容或路径与首次批准不符。` : `成员 ${id} 的目标已占用。` });
      } else {
        members.push({ type, id, path, status: "pending" });
        writes.push(this.#projection(type, file, document, knowledgeYaml));
      }
    }
    return { members, targets, writes, diagnostics };
  }

  getLineageCandidates(upstreamId: string): LineageCandidates {
    const assets = this.#scanLineageAssets();
    const { version } = this.#lineageUpstream(assets, upstreamId);
    const members: LineageCandidates["members"] = [];
    for (const entry of assets.entries) {
      const paths = locatorPaths(entry.document, upstreamId);
      if (!paths.length) continue;
      const identity = lineageVersion(entry);
      for (const path of paths) {
        const eligible = assets.byId.get(entry.id)?.length === 1 && projectLineageMember(entry.document, upstreamId, path);
        members.push({
          ...lineageLocation(entry.id, path, entry.fileName, upstreamId),
          name: asString(entry.document.display_name) || undefined,
          ...(eligible && identity ? { revision: identity.revision } :
            { problem: "定位重复、已挂载、指向自身、资产身份不唯一或文件不可用。" }),
        });
      }
    }
    return { id: generateUlid(Date.now()), upstreamRevision: version.revision, members };
  }

  previewLineageAttachment(input: unknown): LineagePreview {
    this.#requireLineageRequest(input);
    const prepared = this.#prepareLineage(input, "preview");
    const { members, writes, diagnostics } = this.#inspectLineage(prepared, true);
    if (diagnostics.length) return { members, diagnostics };
    try {
      this.#validateProjection(writes, undefined, undefined, this.#lineageProjectionScope(prepared));
      return { members, diagnostics: [] };
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return { members, diagnostics: [...error.diagnostics] };
    }
  }

  attachLineage(input: unknown, by: string): LineageRecord {
    this.#requireLineageRequest(input);
    requireText(by, this.#directory("change"), "/proposer", "LINEAGE_INPUT");
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(input.id)?.[0];
      if (entry) {
        const record = asChange(entry);
        if (!isLineageAttachment(record) || record.proposer !== by || record.document.id !== input.upstreamId ||
            record.lineage_attachment.upstream_revision !== input.upstreamRevision ||
            !isDeepStrictEqual(record.lineage_attachment.members.map(({ id, path, revision }) => ({ id, path, revision })),
              this.#orderedLineageSelection(input))) {
          throw storageError("change", entry.source, "LINEAGE_REQUEST_CONFLICT", "该挂载 ID 已用于其他请求。");
        }
        return this.#settleLineage(record, entry);
      }
      return this.#settleLineage(this.#prepareLineage(input, by));
    });
  }

  getLineageAttachment(id: string): LineageDetail | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    if (!entry) return undefined;
    const record = asChange(entry);
    if (!isLineageAttachment(record)) return undefined;
    return this.#lineageDetail(entry, record);
  }

  #lineageDetail(entry: CatalogEntry, record: LineageRecord): LineageDetail {
    const { members, writes, diagnostics } = this.#inspectLineage(record);
    if (record.status === "applying" && !diagnostics.length) {
      try {
        this.#validateProjection([...writes, this.#projection("change", entry.fileName, { ...record, status: "applied" }, knowledgeYaml)],
          undefined, undefined, this.#lineageProjectionScope(record));
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        diagnostics.push(...error.diagnostics);
      }
    }
    return { record, members, diagnostics };
  }

  resumeLineageAttachment(id: string): LineageRecord {
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isLineageAttachment(record)) {
        throw storageError("change", this.#directory("change"), "LINEAGE_NOT_FOUND", `找不到血缘挂载记录 ${id}。`);
      }
      return this.#settleLineage(record, entry);
    });
  }

  #requireLineageRequest(input: unknown): asserts input is LineageRequest {
    if (!isLineageRequest(input)) {
      throw invalidMetadata(this.#directory("change"), "/selected", "请选择至少一个下游，并为每个下游提供唯一的定位和预览版本。", "LINEAGE_INPUT");
    }
  }

  #scanLineageAssets() {
    requireDirectory(this.#directory("asset"), "asset");
    return scanDocuments(this.#root, "asset", this.#bundle);
  }

  #lineageUpstream(assets: ReturnType<typeof scanDocuments>, upstreamId: string, revision?: string) {
    const entries = assets.byId.get(upstreamId) ?? [];
    const [entry] = entries;
    const version = lineageVersion(entry);
    const code = revision ? "LINEAGE_STALE_CONFLICT" : "LINEAGE_NOT_FOUND";
    if (entries.length !== 1 || !entry || !version || (revision && version.revision !== revision)) {
      throw new KnowledgeStorageError([lineageDiagnostic(upstreamId, entry?.source ?? this.#directory("asset"), "/id",
        code, `上游 ${upstreamId} 的文件不可用、身份不唯一或已变化，请重新读取。`)]);
    }
    return { entry, version };
  }

  #orderedLineageSelection(input: LineageRequest) {
    return input.selected.map(({ id, path, revision }) => ({ id, path, revision })).sort((a, b) => a.id.localeCompare(b.id));
  }

  #prepareLineage(input: LineageRequest, by: string): LineageRecord {
    const { upstreamId, upstreamRevision } = input;
    const assets = this.#scanLineageAssets();
    const upstream = this.#lineageUpstream(assets, upstreamId, upstreamRevision);
    const diagnostics: CatalogDiagnostic[] = [];
    const members: LineageSnapshot[] = [];
    for (const selection of this.#orderedLineageSelection(input)) {
      const { id, path, revision } = selection;
      const entries = assets.byId.get(id) ?? [];
      const [entry] = entries;
      const source = entry?.source ?? this.#directory("asset");
      const version = lineageVersion(entry);
      const after = entry && projectLineageMember(entry.document, upstreamId, path);
      if (entries.length > 1 || (entry && locatorPaths(entry.document, upstreamId).includes(path) && !after)) {
        diagnostics.push(lineageDiagnostic(id, source, path, "LINEAGE_AMBIGUOUS", `下游 ${id} 的定位有歧义或已挂载。`));
      } else if (!after || !entry || version?.revision !== revision) {
        diagnostics.push(lineageDiagnostic(id, source, path, "LINEAGE_STALE_CONFLICT", `下游 ${id} 的文件或定位已变化，请重新预览。`));
      } else {
        members.push({ ...selection, file: entry.fileName, digest: version.digest, before: entry.document, after });
      }
    }
    if (diagnostics.length) throw new KnowledgeStorageError(diagnostics);
    return {
      schema_version: "1.0", id: input.id, document: { type: "asset", id: upstreamId },
      workflow: "lineage-attachment", origin: "human", operation: "update", status: "applying", proposer: by,
      created_at: new Date(this.#nextChangeTime()).toISOString(),
      lineage_attachment: { upstream_file: upstream.entry.fileName, upstream_revision: upstreamRevision,
        upstream_digest: upstream.version.digest, members },
    };
  }

  #inspectLineage(record: LineageRecord, fresh = false, publishedDuringConfirmation?: ReadonlySet<string>) {
    const { document: { id: upstreamId }, lineage_attachment: intent } = record;
    const members: LineagePreview["members"] = [];
    const writes: CatalogWrite[] = [];
    const diagnostics: CatalogDiagnostic[] = [];
    const assets = record.status === "applying" ? this.#scanLineageAssets() : undefined;
    if (assets) {
      const targets = assets.byId.get(upstreamId) ?? [];
      const [target] = targets;
      const version = lineageVersion(target);
      if (targets.length !== 1 || target?.fileName !== intent.upstream_file || version?.digest !== intent.upstream_digest ||
          (fresh && version.revision !== intent.upstream_revision)) {
        diagnostics.push(lineageDiagnostic(upstreamId, target?.source ?? join(this.#directory("asset"), intent.upstream_file),
          "/id", "LINEAGE_RECOVERY_CONFLICT", `上游 ${upstreamId} 与首次确认的文件不符。`));
      }
    }
    for (const member of intent.members) {
      const { id, path, file, before, after, digest } = member;
      const location = lineageLocation(id, path, file, upstreamId);
      if (!assets) {
        members.push({ ...location, status: "applied" });
        continue;
      }
      const entries = assets.byId.get(id) ?? [];
      const [entry] = entries;
      const sameFile = entries.length === 1 && entry?.fileName === file;
      const version = sameFile && lineageVersion(entry);
      const trusted = version && lineageMemberMatches(member, upstreamId);
      const published = publishedDuringConfirmation?.has(file) ?? false;
      if (trusted && (!fresh || published) && isDeepStrictEqual(entry?.document, after)) {
        members.push({ ...location, status: "published" });
      } else if (trusted && !published && version.digest === digest && (!fresh || version.revision === member.revision) &&
          isDeepStrictEqual(entry?.document, before)) {
        members.push({ ...location, status: "pending" });
        writes.push(this.#projection("asset", file, after, knowledgeYaml));
      } else {
        members.push({ ...location, status: "conflict" });
        const current = entry?.document;
        const expected = Array.isArray(current?.upstream) &&
          current.upstream[Number(path.split("/")[2])]?.asset_id === upstreamId ? after : before;
        const difference = sameFile && current ? firstDifferentPath(expected, current) : "/id";
        diagnostics.push(lineageDiagnostic(id, entry?.source ?? join(this.#directory("asset"), file),
          difference || path, "LINEAGE_RECOVERY_CONFLICT", `下游 ${id} 与首次确认的文件或快照不符。`));
      }
    }
    return { members, writes, diagnostics };
  }

  #lineageProjectionScope(record: LineageRecord) {
    const selected = new Map(record.lineage_attachment.members.map(({ file, path }) => [file, path]));
    const assets = this.#scanLineageAssets();
    const unchanged = new Set<string>();
    for (const { id, source, fileName, document, schemaValid } of assets.entries) {
      if (!schemaValid || !Array.isArray(document.upstream)) continue;
      document.upstream.forEach((item: unknown, index: number) => {
        const path = `/upstream/${index}/locator`;
        if (isPlainObject(item) && typeof item.locator === "string" && item.locator !== id && assets.byId.has(item.locator) &&
            selected.get(fileName) !== path) {
          unchanged.add(JSON.stringify([source, path, item.locator]));
        }
      });
    }
    // The ordinary catalog validator still reports these pre-existing paths.
    return (item: CatalogDiagnostic) => item.kind === "asset" && "code" in item && item.code === "CATALOG_LOCATOR_RESOLVED" &&
      unchanged.has(JSON.stringify([item.source, item.path, item.relatedId]));
  }

  #settleLineage(record: LineageRecord, entry?: CatalogEntry): LineageRecord {
    if (record.status === "applied") return record;
    const fresh = !entry;
    const { writes, diagnostics } = this.#inspectLineage(record, fresh);
    if (diagnostics.length) throw new KnowledgeStorageError(diagnostics);
    const published = new Set<string>();
    const ignoreDiagnostic = this.#lineageProjectionScope(record);
    const check = (write: CatalogWrite | undefined, settledWrite: CatalogWrite) => {
      const live = this.#inspectLineage(record, fresh, fresh ? published : undefined);
      if (live.diagnostics.length) throw new KnowledgeStorageError(live.diagnostics);
      if (write ? !live.writes.some(({ fileName }) => fileName === write.fileName) : live.writes.length > 0) {
        throw storageError("change", this.#directory("change"), "LINEAGE_RECOVERY_CONFLICT", "成员发布状态已变化，请重新读取挂载记录。");
      }
      this.#validateProjection([...live.writes, settledWrite], undefined, undefined, ignoreDiagnostic);
      if (write) published.add(write.fileName);
    };
    return this.#settleDocumentChange(record, entry, writes, "replace", undefined, { ignoreDiagnostic, check });
  }

  listAssetUpdates(): AssetUpdateRecord[] {
    return this.#read("change").entries.map(asChange).filter(isAssetUpdateProposal);
  }

  getAutoReviewPolicy(): AutoReviewPolicy {
    const path = join(this.#root, ".auto-review.json");
    const saved = storedJson<AutoReviewPolicy>(path);
    if (saved === undefined) return { enabled: false, version: null };
    const { version, configuredBy, configuredAt, ...scope } = saved ?? {};
    const current = isPolicyInput(scope);
    if ((!current && !isLegacyPolicyInput(scope)) || typeof version !== "string" || !/^[0-9A-HJKMNP-TV-Z]{26}$/u.test(version) ||
        typeof configuredBy !== "string" || !configuredBy.trim() || typeof configuredAt !== "string" ||
        !Number.isFinite(Date.parse(configuredAt))) {
      throw storageError("catalog", path, "STORAGE_AUTO_REVIEW_POLICY", "自动审批策略记录无效。");
    }
    return { enabled: current && scope.enabled, version, configuredBy, configuredAt };
  }

  saveAutoReviewPolicy(scope: unknown, version: string | null, actor: AssetUpdateActor): AutoReviewPolicy {
    const path = join(this.#root, ".auto-review.json");
    if (actor?.owner !== true || typeof actor.by !== "string" || !actor.by.trim()) {
      throw storageError("catalog", path, "AUTO_REVIEW_AUTHORIZATION", "只有所有者可配置自动审批。");
    }
    const input = this.#copy("change", scope);
    if (!isPolicyInput(input)) {
      throw invalidMetadata(path, "/", "自动审批设置需要有效的启用状态。", "AUTO_REVIEW_POLICY_INVALID");
    }
    return this.#withCatalogWrite(() => {
      if (this.getAutoReviewPolicy().version !== version) {
        throw storageError("catalog", path, "AUTO_REVIEW_POLICY_CONFLICT", "策略已变化，请重新读取后保存。");
      }
      const now = Date.now();
      const saved = { enabled: input.enabled, version: generateUlid(now), configuredBy: actor.by, configuredAt: new Date(now).toISOString() };
      publishYaml(path, JSON.stringify(saved), version === null ? "create" : "replace");
      return saved;
    });
  }

  submitProposalBatch(sessionId: string, requestId: string, entries: unknown[]): ProposalBatchResult {
    const directory = join(this.#root, ".proposal-batches");
    const invalid = (path: string, message: string) => invalidMetadata(directory, path, message, "BATCH_METADATA");
    requireText(sessionId, directory, "/session", "BATCH_METADATA");
    if (typeof requestId !== "string" || !requestId.trim() || requestId.length > 128 ||
        !Array.isArray(entries) || entries.length < 1 || entries.length > proposalBatchLimit) {
      throw invalid("/", "需提供批次键和 1 至 50 个条目。");
    }
    const input = this.#independentEntries(entries, directory);
    const id = createHash("sha256").update(JSON.stringify([sessionId, requestId])).digest("hex");
    return this.#withCatalogWrite(() => {
      mkdirSync(directory, { recursive: true });
      requireDirectory(directory, "change");
      const existing = this.#readBatch(id);
      if (existing) {
        const original = new Map(existing.entries.map((entry) => [entry.key, entry.input]));
        if (existing.sessionId !== sessionId || existing.requestId !== requestId || original.size !== input.length ||
            input.some((entry) => !isDeepStrictEqual(original.get(entry.key), entry.input))) {
          throw storageError("change", directory, "BATCH_REQUEST_CONFLICT", "此批次键已绑定其他条目内容。");
        }
        return this.#processBatch(existing);
      }
      const now = this.#nextChangeTime();
      const batch: StoredProposalBatch = { id, sessionId, requestId, createdAt: new Date(now).toISOString(),
        entries: input.map((entry) => ({ ...entry, changeId: generateUlid(now) })) };
      this.#writeBatch(batch, "create");
      return this.#processBatch(batch);
    });
  }

  #independentEntries(entries: unknown, source: string) {
    const invalid = (path: string, message: string) => invalidMetadata(source, path, message, "BATCH_METADATA");
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > proposalBatchLimit) {
      throw invalid("/entries", "需提供 1 至 50 个条目。");
    }
    let normalized: unknown;
    try {
      normalized = normalizeBatchInput(entries);
    } catch {
      throw invalid("/entries", "批次条目必须使用 JSON 数据。");
    }
    if (!Array.isArray(normalized)) throw invalid("/entries", "批次条目必须是数组。");
    const keys = new Set<string>();
    return normalized.map((entry, index) => {
      if (!isPlainObject(entry) || typeof entry.key !== "string" || !entry.key.trim() ||
          entry.key.length > 128 || keys.has(entry.key)) {
        throw invalid("/entries/" + index + "/key", "批次内每个条目都需要唯一的条目键。");
      }
      keys.add(entry.key);
      return { key: entry.key, input: entry };
    });
  }

  validateKnowledgeProposalCandidate(input: JsonObject, includeCandidate = false) {
    const baseline = this.#proposalBaseline();
    return this.#previewIndependentEntry(input, baseline, includeCandidate);
  }

  validateKnowledgeProposalBatch(entries: unknown, includeCandidate = false) {
    const items = this.#independentEntries(entries, this.#directory("change"));
    const baseline = this.#proposalBaseline();
    return { items: items.map(({ key, input }) => ({ key, ...this.#previewIndependentEntry(input, baseline, includeCandidate) })) };
  }

  #proposalBaseline() {
    return new Map(knowledgeKinds.map((kind): [KnowledgeKind, YamlDirectoryScan] => {
      const directory = this.#directory(kind);
      requireDirectory(directory, kind);
      return [kind, readYamlDirectory(directory, kind)];
    }));
  }

  #previewIndependentEntry(input: JsonObject, baseline: ProposalPreview["baseline"], includeCandidate: boolean) {
    const target = batchTarget(input);
    const preview: ProposalPreview = { baseline };
    try {
      const record = this.#submitBatchEntry("candidate-preflight", { input }, preview);
      return { ...target, document: record.document, ok: true, diagnostics: [],
        ...(includeCandidate && preview.candidate ? { candidate: preview.candidate } : {}) };
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return { ...target, ok: false, diagnostics: error.diagnostics };
    }
  }

  listProposalBatches(): ProposalBatchResult[] {
    const directory = join(this.#root, ".proposal-batches");
    if (!lstatSync(directory, { throwIfNoEntry: false })) return [];
    requireDirectory(directory, "change");
    const batches = readdirSync(directory).filter((file) => file.endsWith(".json") && batchIdPattern.test(file.slice(0, -5)))
      .map((file) => this.#readBatch(file.slice(0, -5))).filter((batch) => batch !== undefined);
    const records = this.#read("change").byId;
    return batches.map((batch) => this.#batchResult(batch, records))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }

  getProposalBatch(id: string): ProposalBatchResult | undefined {
    const batch = this.#readBatch(id);
    return batch && this.#batchResult(batch, this.#read("change").byId);
  }

  retryProposalBatchItem(id: string, key: string): ProposalBatchResult {
    return this.#withCatalogWrite(() => {
      const batch = this.#readBatch(id);
      if (!batch?.entries.some((entry) => entry.key === key)) {
        throw storageError("change", this.#root, "BATCH_NOT_FOUND", "找不到批次条目。");
      }
      return this.#processBatch(batch, key);
    });
  }

  #readBatch(id: string): StoredProposalBatch | undefined {
    if (!batchIdPattern.test(id)) return undefined;
    const directory = join(this.#root, ".proposal-batches");
    if (!lstatSync(directory, { throwIfNoEntry: false })) return undefined;
    requireDirectory(directory, "change");
    const path = join(directory, id + ".json");
    const batch = storedJson<StoredProposalBatch>(path);
    if (batch !== undefined && (batch?.id !== id || !Array.isArray(batch.entries))) {
      throw storageError("change", path, "STORAGE_PROPOSAL_BATCH", "批次记录无效。");
    }
    return batch;
  }

  #writeBatch(batch: StoredProposalBatch, operation: "create" | "replace") {
    publishYaml(join(this.#root, ".proposal-batches", batch.id + ".json"), JSON.stringify(batch), operation);
  }

  #batchResult(batch: StoredProposalBatch, records: ReadonlyMap<string, CatalogEntry[]>): ProposalBatchResult {
    const { entries, ...summary } = batch;
    const counts: ProposalBatchResult["counts"] = {};
    const items = entries.map((entry): ProposalBatchItem => {
      const stored = records.get(entry.changeId)?.[0];
      const record = stored && asChange(stored);
      if (record?.dsh_session_id === batch.sessionId && record.proposer === assistant && record.operation !== "delete") {
        return { key: entry.key, status: record.status === "applied" && record.review?.automatic ? "automatic-applied" : record.status,
          changeId: record.id, document: record.document, operation: record.operation, retryable: false,
          diagnostics: record.status === "pending" || record.status === "applying" ? entry.reviewDiagnostics ?? [] : [] };
      }
      const target = batchTarget(entry.input);
      if (entry.accepted || stored) return { ...target, key: entry.key, status: "failed", retryable: false,
        diagnostics: [{ code: "BATCH_CHANGE_MISSING", message: "无法读取已受理的变更记录。" }] };
      return { ...target, key: entry.key, status: entry.failure ? "failed" : "unsubmitted",
        retryable: entry.failure?.retryable ?? true, diagnostics: entry.failure?.diagnostics ?? [] };
    });
    for (const { status } of items) counts[status] = (counts[status] ?? 0) + 1;
    return { ...summary, counts, items };
  }

  #processBatch(batch: StoredProposalBatch, key?: string): ProposalBatchResult {
    for (const entry of batch.entries) {
      if ((key !== undefined && key !== entry.key) || entry.accepted || entry.failure?.retryable === false) continue;
      const existing = this.#read("change").byId.get(entry.changeId)?.[0];
      if (existing) {
        // The proposal was published before its receipt. Its first decision, if any, is authoritative.
        entry.accepted = true;
        delete entry.failure;
        this.#writeBatch(batch, "replace");
        continue;
      }
      try {
        const record = this.#submitBatchEntry(batch.sessionId, entry);
        entry.accepted = true;
        delete entry.failure;
        if (record.id === entry.changeId) {
          const diagnostics = this.#tryAutomaticReview(record);
          if (diagnostics.length) entry.reviewDiagnostics = diagnostics;
        }
      } catch (error) {
        const diagnostics = proposalDiagnostics(error);
        entry.failure = { diagnostics, retryable: retryableProposal(diagnostics) };
      }
      this.#writeBatch(batch, "replace");
    }
    return this.#batchResult(batch, this.#read("change").byId);
  }

  #submitBatchEntry(sessionId: string, { input, changeId }: { input: JsonObject; changeId?: string }, preview?: ProposalPreview): ChangeRecord {
    const { key, kind, operation, rationale, evidence, ...payload } = input;
    const source = this.#directory("change");
    const invalid = (path: string, message: string) => invalidMetadata(source, path, message, "BATCH_ITEM_INVALID");
    if (preview && (rationale !== undefined || evidence !== undefined)) {
      throw invalid("/", "候选预检只接受文档和补丁参数。");
    }
    const reason = preview ? "Candidate preflight" : rationale;
    requireText(reason, source, "/rationale", "BATCH_ITEM_INVALID");
    const args = { rationale: reason, evidence: evidence as ChangeEvidence[] | undefined, proposer: assistant, dshSessionId: sessionId };
    if (kind !== "asset" && kind !== "field" && kind !== "domain" && kind !== "metric") {
      throw invalid("/kind", "请选择资产、字段、领域卡或指标。");
    }
    if (operation === "create" && Object.keys(payload).every((name) => name === kind)) {
      if (kind === "asset") return this.#submitAssetCreation({ ...args, asset: payload.asset }, changeId, preview);
      if (kind === "metric") return this.#submitMetricProposal({ ...args, operation, metric: payload.metric }, changeId, preview);
      return this.#submitKnowledgeProposal({ ...args, kind, operation, document: payload[kind] }, changeId, preview);
    }
    const idKey = kind + "_id";
    const target = payload[idKey];
    if (operation !== "update" || Object.keys(payload).some((name) =>
      name !== idKey && name !== "proposal" && !(kind === "asset" && name === "column_patch"))) {
      throw invalid("/", "条目含不适用于此提案的参数。");
    }
    requireText(target, source, "/" + idKey, "BATCH_ITEM_INVALID");
    const { proposal } = payload;
    if (kind === "asset") return this.#submitAssetUpdate({ ...args, assetId: target, proposal, columnPatch: payload.column_patch }, undefined, changeId, preview);
    if (kind === "metric") return this.#submitMetricProposal({ ...args, operation, metricId: target, proposal }, changeId, preview);
    return this.#submitKnowledgeProposal({ ...args, kind, operation, documentId: target, proposal }, changeId, preview);
  }

  getAssetUpdate(id: string): AssetUpdateRecord | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isAssetUpdateProposal(record) ? record : undefined;
  }

  submitAssetUpdate(input: AssetUpdateInput, owner?: { by: string; owner: true }): AssetUpdateRecord {
    return this.#submitAssetUpdate(input, owner);
  }

  submitAssistantAssetUpdate(input: Omit<AssetUpdateInput, "proposer" | "replacementBase">) {
    return this.#submitForAutomaticReview((id) => this.#submitAssetUpdate({ ...input, proposer: assistant }, undefined, id));
  }

  #submitForAutomaticReview<T extends ChangeRecord>(submit: (id: string) => T): { record: T; diagnostics: ProposalDiagnostic[] } {
    return this.#withCatalogWrite(() => {
      const id = generateUlid(this.#nextChangeTime());
      const record = submit(id);
      const diagnostics = record.id === id ? this.#tryAutomaticReview(record) : [];
      const entry = this.#read("change").byId.get(record.id)?.[0];
      return { record: entry ? asChange(entry) as T : record, diagnostics };
    });
  }

  #submitAssetUpdate(input: AssetUpdateInput, owner?: { by: string; owner: true }, reservedId?: string, preview?: ProposalPreview): AssetUpdateRecord {
    const source = this.#directory("change");
    const code = "ASSET_UPDATE_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected an asset update proposal", code);
    const { assetId, proposal, proposer, rationale, evidence, dshSessionId, columnPatch, requestId, replaces, replacementBase } =
      this.#copy("change", input);
    requireText(assetId, source, "/document/id", code);
    requireText(proposer, source, "/proposer", code);
    requireText(rationale, source, "/rationale", code);
    requireText(dshSessionId, source, "/dsh_session_id", code);
    if (!isPlainObject(proposal)) throw invalidMetadata(source, "/proposal", "Expected an asset update object", code);
    if (requestId !== undefined) requireText(requestId, source, "/request_id", code);
    if (replaces !== undefined) {
      requireText(replaces, source, "/replaces", code);
      requireText(requestId, source, "/request_id", code);
    }

    return this.#writeProposal(reservedId, () => {
      const entries = this.#read("change", preview?.baseline);
      const updates = entries.entries.map(asChange).filter(isAssetUpdateProposal);
      const previous = requestId === undefined ? undefined : updates.find((record) =>
        record.request_id === requestId && record.dsh_session_id === dshSessionId && record.proposer === proposer);
      if (previous) {
        const { review, apply, withdrawal, superseded_by, ...original } = previous;
        if (original.document.id !== assetId || original.rationale !== rationale || original.replaces !== replaces ||
            !isDeepStrictEqual(original.proposal, proposal) || !isDeepStrictEqual(original.evidence, evidence) ||
            !isDeepStrictEqual(original.column_patch, columnPatch) ||
            (replacementBase !== undefined && !isDeepStrictEqual(original.proposal_base, replacementBase))) {
          throw storageError("change", source, "ASSET_UPDATE_REQUEST_CONFLICT", "该提交标识已用于其他提案内容。");
        }
        return { ...original, status: "pending" };
      }
      if (replaces !== undefined) {
        const [priorEntry, prior] = this.#requireAssetUpdate(replaces);
        this.#authorizeAssetUpdate(prior, owner ?? { by: proposer, sessionId: dshSessionId }, priorEntry.source);
        if (prior.document.id !== assetId || prior.status !== "pending") {
          throw storageError("change", priorEntry.source, "ASSET_UPDATE_REPLACEMENT_CONFLICT", "只能替代同一资产的待审提案。");
        }
      }
      const existing = this.#read("asset", preview?.baseline).byId.get(assetId)?.[0];
      if (!existing) {
        throw storageError("asset", this.#directory("asset"), "ASSET_UPDATE_TARGET_MISSING", `Asset "${assetId}" does not exist`);
      }
      if (replacementBase !== undefined && !isDeepStrictEqual(existing.document, replacementBase)) {
        throw storageError("asset", existing.source, "ASSET_UPDATE_BASE_CONFLICT", "替代基线已变化，请重新读取当前资产。");
      }
      if (updates.some((record) => record.id !== replaces &&
        record.document.id === assetId && (record.status === "pending" || record.status === "applying"))) {
        throw storageError("asset", existing.source, "ASSET_UPDATE_PENDING", `Asset "${assetId}" already has an open update proposal`);
      }
      const now = this.#nextChangeTime(entries.entries);
      const record: AssetUpdateRecord = {
        schema_version: "1.0", id: reservedId ?? generateUlid(now), document: { type: "asset", id: assetId },
        operation: "update", status: "pending", origin: "agent", proposer, rationale, proposal,
        proposal_base: existing.document, dsh_session_id: dshSessionId, created_at: new Date(now).toISOString(),
        ...(evidence === undefined ? {} : { evidence }),
        ...(columnPatch === undefined ? {} : { column_patch: columnPatch as AssetUpdateRecord["column_patch"] }),
        ...(requestId === undefined ? {} : { request_id: requestId }),
        ...(replaces === undefined ? {} : { replaces }),
      };
      this.#validateDocument("change", record);
      const candidate = this.#validateDocument("asset", assetUpdateCandidate(record));
      if (replaces && isDeepStrictEqual(existing.document, candidate)) {
        throw storageError("asset", existing.source, "ASSET_UPDATE_NO_CHANGE", "替代提案必须包含有效改动。");
      }
      const changeWrite = this.#projection("change", record.id + ".yaml", record, reviewYaml);
      if (!preview) requireUnoccupiedPath("change", join(source, changeWrite.fileName));
      this.#verifyProposalProjection(changeWrite, preview);
      const documentWrite = this.#projection("asset", existing.fileName, candidate, reviewYaml);
      this.#verifyProposalProjection(documentWrite, preview);
      if (preview) preview.candidate = parse(documentWrite.text) as JsonObject;
      else this.#publish(changeWrite, "create");
      return parse(changeWrite.text) as AssetUpdateRecord;
    }, preview);
  }

  preflightAssetUpdate(id: string, candidate?: unknown, draftBase?: unknown): AssetUpdatePreflight {
    return this.#withCatalogWrite(() => {
      const [entry, record] = this.#requireAssetUpdate(id);
      this.#requirePendingAssetUpdate(entry, record);
      return this.#assetUpdatePlan(entry, record, this.#copy("asset", candidate), this.#copy("asset", draftBase));
    });
  }

  approveAssetUpdate(id: string, review: AssetUpdateApproval): AssetUpdateRecord {
    return this.#reviewAssetUpdate(id, review, "approved");
  }

  rejectAssetUpdate(id: string, review: AssetCreationReviewInput): AssetUpdateRecord {
    return this.#reviewAssetUpdate(id, review, "rejected");
  }

  withdrawAssetUpdate(id: string, actor: AssetUpdateActor, note?: string): AssetUpdateRecord {
    return this.#withCatalogWrite(() => {
      const [entry, record] = this.#requireAssetUpdate(id);
      this.#authorizeAssetUpdate(record, actor, entry.source);
      const review = this.#reviewDecision({ by: actor.by, note }, entry.source, "rejected", "ASSET_UPDATE_METADATA");
      const sessionId = actor.owner ? undefined : actor.sessionId;
      if (record.status === "withdrawn" && record.withdrawal?.session_id === sessionId &&
          record.withdrawal?.by === review.by && record.withdrawal?.note === review.note) return record;
      this.#requirePendingAssetUpdate(entry, record);
      const withdrawn: AssetUpdateRecord = { ...record, status: "withdrawn", withdrawal: {
        by: review.by, at: review.at, ...(sessionId === undefined ? {} : { session_id: sessionId }),
        ...(note === undefined ? {} : { note }),
      } };
      const write = this.#projection("change", entry.fileName, withdrawn, reviewYaml);
      this.#validateProjection(write);
      this.#publish(write, "replace");
      return withdrawn;
    });
  }

  listAssetEdits(id: string): AssetEditRecord[] {
    return this.#read("change").entries.map(asChange).filter(isAssetEdit).filter(({ document }) => document.id === id);
  }

  getAssetEdit(id: string): AssetEditRecord | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isAssetEdit(record) ? record : undefined;
  }

  listWorkbenchChanges(): ChangeRecord[] {
    return this.#read("change").entries.map(asChange).filter(isWorkbenchChange);
  }

  listDocumentHistory(kind: ChangeDocumentType, id: string): ChangeRecord[] {
    const entries = this.#read("change").entries;
    const edges = validHistoryEdges(entries, this.#bundle);
    const deletions = validHistoryDeletions(entries, this.#bundle);
    return this.listWorkbenchChanges().filter((record) => {
      if (record.status === "applied" && record.import_fields !== undefined) {
        if (kind === "field") return Boolean(record.apply?.fields_after?.some((field) => field.id === id));
        if (kind === "metric") return Boolean(record.apply?.metrics_after?.some((metric) => metric.id === id));
      }
      if (record.document.type !== kind) return false;
      if (isLineageAttachment(record)) {
        const related = [record.document.id, ...record.lineage_attachment.members.map((member) => member.id)];
        return related.some((participantId) => {
          const participant = { ...record, document: { ...record.document, id: participantId } };
          const deleted = findHistoryDeletion(edges, deletions, participant);
          return deleted ? deleted.document.id === id : recordBelongsToDocument(edges, participant, id);
        });
      }
      if (record.operation === "delete") return record.document.id === id;
      if (isMaintenanceRecord(record) && record.status === "applying") {
        return record.document.id === id || record.apply.before.id === id;
      }
      const deleted = findHistoryDeletion(edges, deletions, record);
      return deleted ? deleted.document.id === id : recordBelongsToDocument(edges, record, id);
    });
  }

  listKnowledgeObjectChanges(kind: KnowledgeObjectKind, id: string) {
    return this.listDocumentHistory(kind, id);
  }

  listAssetWorkflow(id: string): (AssetCreationRecord | AssetUpdateRecord | AssetEditRecord)[] {
    return this.listDocumentHistory("asset", id)
      .filter((record) => isAssetCreation(record) || isAssetUpdateProposal(record) || isAssetEdit(record));
  }

  createAsset(input: Omit<AssetEditInput, "assetId" | "before">): AssetEditRecord {
    const source = this.#directory("change");
    const code = "ASSET_EDIT_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected an asset creation request", code);
    const { id, after, by, note } = this.#copy("change", input);
    requireText(by, source, "/proposer", code);
    if (note !== undefined) requireText(note, source, "/rationale", code);
    const candidate = this.#validateDocument("asset", after);
    const assetId = asString(candidate.id);

    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      if (entry) {
        const record = asChange(entry);
        if (isAssetEdit(record) && record.operation === "create" && record.proposer === by &&
            record.rationale === note && isDeepStrictEqual(record.apply.after, candidate)) {
          return this.#continueAssetEdit(entry, record);
        }
        throw storageError("change", entry.source, "ASSET_EDIT_REQUEST_CONFLICT", `Change "${id}" belongs to a different request`);
      }
      const at = new Date(this.#nextChangeTime()).toISOString();
      const record: AssetEditRecord = {
        schema_version: "1.0", id, document: { type: "asset", id: assetId },
        operation: "create", origin: "human", workflow: "asset-edit", status: "applying",
        proposer: by, created_at: at, apply: { at, after: candidate },
        ...(note === undefined ? {} : { rationale: note }),
      };
      this.#validateDocument("change", record);
      requireUnoccupiedPath("change", join(source, id + ".yaml"));
      return this.#publishAssetCreation(record, undefined, candidate);
    });
  }

  editAsset(input: AssetEditInput): AssetEditRecord {
    const source = this.#directory("change");
    const code = "ASSET_EDIT_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected an asset edit request", code);
    const { id, assetId, before, after, by, note } = this.#copy("change", input);
    requireText(by, source, "/proposer", code);
    if (note !== undefined) requireText(note, source, "/rationale", code);
    const base = this.#validateDocument("asset", before);
    const candidate = this.#validateDocument("asset", after);
    const identity = base.id !== assetId ? "id" : changedAssetIdentity(base, candidate);
    if (identity) this.#rejectAssetIdentity(identity);
    if (isDeepStrictEqual(base, candidate)) {
      throw storageError("asset", this.#directory("asset"), "ASSET_EDIT_NO_CHANGE", "The asset edit has no changes");
    }

    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      if (entry) {
        const record = asChange(entry);
        if (isAssetEdit(record) && record.proposer === by && record.rationale === note &&
            record.document.id === assetId && isDeepStrictEqual(record.apply.before, base) &&
            isDeepStrictEqual(record.apply.after, candidate)) {
          return this.#continueAssetEdit(entry, record);
        }
        throw storageError("change", entry.source, "ASSET_EDIT_REQUEST_CONFLICT", `Change "${id}" belongs to a different request`);
      }
      const at = new Date(this.#nextChangeTime()).toISOString();
      const record: AssetEditRecord = {
        schema_version: "1.0", id, document: { type: "asset", id: assetId },
        operation: "update", origin: "human", workflow: "asset-edit", status: "applying",
        proposer: by, created_at: at, apply: { at, before: base, after: candidate },
        ...(note === undefined ? {} : { rationale: note }),
      };
      this.#validateDocument("change", record);
      requireUnoccupiedPath("change", join(source, id + ".yaml"));
      return this.#publishAssetUpdate(record, undefined, base, candidate);
    });
  }

  resumeAssetEdit(id: string): AssetEditRecord {
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isAssetEdit(record)) {
        throw storageError("change", this.#directory("change"), "ASSET_EDIT_NOT_FOUND", `Asset edit "${id}" does not exist`);
      }
      return this.#continueAssetEdit(entry, record);
    });
  }

  #continueAssetEdit(entry: CatalogEntry, record: AssetEditRecord): AssetEditRecord {
    if (record.status === "applied") return record;
    const { at, after } = record.apply;
    if (record.operation === "update") return this.#publishAssetUpdate(record, entry, record.apply.before, after);
    if (at !== record.created_at || after.id !== record.document.id) {
      throw storageError("change", entry.source, "ASSET_CREATION_RECOVERY_CONFLICT",
        "The stored snapshot does not match the manual creation");
    }
    return this.#publishAssetCreation(record, entry, this.#validateDocument("asset", after));
  }

  getKnowledgeProposal(kind: KnowledgeProposalKind, id: string): KnowledgeProposalRecord | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isKnowledgeProposal(record) && record.document.type === kind ? record : undefined;
  }

  getKnowledgeEdit(id: string): KnowledgeEditRecord | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isKnowledgeEdit(record) ? record : undefined;
  }

  getAppliedAssetMetricImport(id: string): ChangeRecord | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isAppliedAssetMetricImport(record) ? record : undefined;
  }

  submitKnowledgeProposal(input: KnowledgeProposalInput): KnowledgeProposalRecord {
    return this.#submitKnowledgeProposal(input);
  }

  submitAssistantKnowledgeProposal(input: KnowledgeProposalInput) {
    return this.#submitForAutomaticReview((id) => this.#submitKnowledgeProposal({ ...input, proposer: assistant }, id));
  }

  #submitKnowledgeProposal(input: KnowledgeProposalInput, reservedId?: string, preview?: ProposalPreview): KnowledgeProposalRecord {
    const source = this.#directory("change");
    const code = "KNOWLEDGE_PROPOSAL_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected a knowledge proposal", code);
    const draft = this.#copy("change", input);
    const { kind, operation, proposer, rationale, evidence, dshSessionId } = draft;
    if (kind !== "field" && kind !== "domain") throw invalidMetadata(source, "/document/type", "Expected field or domain", code);
    if (operation !== "create" && operation !== "update") throw invalidMetadata(source, "/operation", "Expected create or update", code);
    requireText(proposer, source, "/proposer", code);
    requireText(rationale, source, "/rationale", code);
    requireText(dshSessionId, source, "/dsh_session_id", code);
    const proposal = operation === "create" ? this.#validateDocument(kind, draft.document) : draft.proposal;
    if (!isPlainObject(proposal) || !Object.keys(proposal).length) {
      throw invalidMetadata(source, "/proposal", "Expected a non-empty proposal", code);
    }
    const target = operation === "create" ? proposal.id : draft.documentId;
    requireText(target, source, "/document/id", code);
    const issues = checkProposalKeys(kind, proposal, operation);
    if (issues.length) throw new KnowledgeStorageError(issues.map(({ code, key, message }) => ({
      kind: "change", source, code, path: "/proposal/" + key, message,
    })));

    return this.#writeProposal(reservedId, () => {
      const changes = this.#read("change", preview?.baseline);
      if (changes.entries.map(asChange).some((record) => isKnowledgeProposal(record) &&
          record.document.type === kind && record.document.id === target &&
          (record.status === "pending" || record.status === "applying"))) {
        throw storageError("change", source, "KNOWLEDGE_PROPOSAL_PENDING", `"${target}" already has an open proposal`);
      }
      const existing = this.#read(kind, preview?.baseline).byId.get(target)?.[0];
      if (operation === "update" && !existing) {
        throw this.#knowledgeConflict(kind, "KNOWLEDGE_BASE_CONFLICT", "The proposal target does not exist");
      }
      const now = this.#nextChangeTime(changes.entries);
      const common = {
        schema_version: "1.0", id: reservedId ?? generateUlid(now), document: { type: kind, id: target },
        workflow: "knowledge-proposal", status: "pending", origin: "agent", proposer, rationale, proposal,
        dsh_session_id: dshSessionId, ...(evidence === undefined ? {} : { evidence }),
        created_at: new Date(now).toISOString(),
      } as const;
      const record: KnowledgeProposalRecord = operation === "update" && existing
        ? { ...common, operation, proposal_base: existing.document }
        : { ...common, operation: "create" };
      const candidate = this.#validateDocument(kind, knowledgeProposalCandidate(record));
      const documentWrite = this.#knowledgeDocumentWrite(kind, target, operation, record.proposal_base, candidate, false, preview?.baseline);
      if (documentWrite) this.#verifyProposalProjection(documentWrite, preview);
      const changeWrite = this.#projection("change", record.id + ".yaml", record, knowledgeYaml);
      if (!preview) requireUnoccupiedPath("change", join(source, changeWrite.fileName));
      this.#verifyProposalProjection(changeWrite, preview);
      if (preview) preview.candidate = documentWrite ? parse(documentWrite.text) as JsonObject : candidate;
      else this.#publish(changeWrite, "create");
      return record;
    }, preview);
  }

  reviewKnowledgeProposal(kind: KnowledgeProposalKind, id: string, input: AssetCreationReviewInput,
    outcome: "approved" | "rejected"): KnowledgeProposalRecord {
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isKnowledgeProposal(record) || record.document.type !== kind) {
        throw storageError("change", this.#directory("change"), "KNOWLEDGE_PROPOSAL_NOT_FOUND", `Proposal "${id}" does not exist`);
      }
      if ((record.status === "applied" && outcome === "approved") ||
          (record.status === "rejected" && outcome === "rejected")) return record;
      if (record.status !== "pending" && !(record.status === "applying" && outcome === "approved")) {
        throw storageError("change", entry.source, "KNOWLEDGE_REVIEW_CONFLICT",
          `Cannot record a different decision for a proposal in state "${record.status}"`);
      }
      if (record.status === "applying") {
        if (!record.apply || !matchesKnowledgeProposalSnapshots(record, record.apply)) {
          throw storageError("change", entry.source, "KNOWLEDGE_RECOVERY_CONFLICT", "Stored approval does not match the proposal");
        }
        return this.#publishKnowledgeChange(record, entry, record.apply);
      }
      const review = this.#reviewDecision(input, entry.source, outcome, "KNOWLEDGE_PROPOSAL_METADATA");
      if (outcome === "rejected") {
        const rejected: KnowledgeProposalRecord = { ...record, status: "rejected", review };
        const write = this.#projection("change", entry.fileName, rejected, knowledgeYaml);
        this.#validateProjection(write);
        this.#publish(write, "replace");
        return rejected;
      }
      return this.#applyKnowledgeProposal(entry, record, review);
    });
  }

  #applyKnowledgeProposal(entry: CatalogEntry, record: KnowledgeProposalRecord, review: ChangeReview): KnowledgeProposalRecord {
    const candidate = knowledgeProposalCandidate(record);
    this.#checkAutomaticUpdate(entry, record, review, candidate);
    const apply = { at: review.at, after: candidate,
      ...(record.operation === "update" ? { before: record.proposal_base } : {}) };
    return this.#publishKnowledgeChange({ ...record, status: "applying", review, apply }, entry, apply);
  }

  validateKnowledgeDraft(kind: KnowledgeObjectKind, documentId: string, after: unknown, before?: unknown): void {
    const candidate = this.#validateDocument(kind, after);
    const base = before === undefined ? undefined : this.#validateDocument(kind, before);
    const write = this.#knowledgeDocumentWrite(kind, documentId, base ? "update" : "create", base, candidate);
    if (write) this.#validateProjection(write);
  }

  editKnowledgeObject(input: KnowledgeEditInput): KnowledgeEditRecord {
    const source = this.#directory("change");
    const code = "KNOWLEDGE_EDIT_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected a knowledge edit", code);
    const { kind, id, documentId, before, after, by, note } = this.#copy("change", input);
    if (!KNOWLEDGE_OBJECT_KINDS.includes(kind)) {
      throw invalidMetadata(source, "/document/type", "Expected field, domain or metric", code);
    }
    requireText(by, source, "/proposer", code);
    if (note !== undefined) requireText(note, source, "/rationale", code);
    const base = before === undefined ? undefined : this.#validateDocument(kind, before);
    const candidate = this.#validateDocument(kind, after);
    if (base && isDeepStrictEqual(base, candidate)) {
      throw this.#knowledgeConflict(kind, "KNOWLEDGE_EDIT_NO_CHANGE", "The edit has no changes");
    }
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      if (entry) {
        const record = asChange(entry);
        if (isKnowledgeEdit(record) && record.document.type === kind && record.document.id === documentId &&
            record.proposer === by && record.rationale === note && isDeepStrictEqual(record.apply.before, base) &&
            isDeepStrictEqual(record.apply.after, candidate)) return this.#continueKnowledgeEdit(entry, record);
        throw storageError("change", entry.source, "KNOWLEDGE_EDIT_REQUEST_CONFLICT", `Change "${id}" belongs to a different request`);
      }
      const at = new Date(this.#nextChangeTime()).toISOString();
      const record: KnowledgeEditRecord = {
        schema_version: "1.0", id, document: { type: kind, id: documentId },
        operation: base ? "update" : "create", origin: "human", workflow: "knowledge-edit", status: "applying",
        proposer: by, created_at: at, apply: { at, after: candidate, ...(base ? { before: base } : {}) },
        ...(note === undefined ? {} : { rationale: note }),
      };
      this.#validateDocument("change", record);
      requireUnoccupiedPath("change", join(source, id + ".yaml"));
      return this.#publishKnowledgeChange(record, undefined, record.apply);
    });
  }

  resumeKnowledgeEdit(kind: KnowledgeObjectKind, id: string): KnowledgeEditRecord {
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isKnowledgeEdit(record) || record.document.type !== kind) {
        throw storageError("change", this.#directory("change"), "KNOWLEDGE_EDIT_NOT_FOUND", `Edit "${id}" does not exist`);
      }
      return this.#continueKnowledgeEdit(entry, record);
    });
  }

  #continueKnowledgeEdit(entry: CatalogEntry, record: KnowledgeEditRecord): KnowledgeEditRecord {
    if (!matchesKnowledgeEditSnapshots(record)) {
      throw storageError("change", entry.source, "KNOWLEDGE_RECOVERY_CONFLICT", "Stored snapshots do not match the edit");
    }
    return record.status === "applied" ? record : this.#publishKnowledgeChange(record, entry, record.apply);
  }

  #publishKnowledgeChange<T extends KnowledgeProposalRecord | KnowledgeEditRecord>(
    applying: T, entry: CatalogEntry | undefined, snapshots: NonNullable<ChangeRecord["apply"]>,
  ): T {
    const { type: kind, id } = applying.document;
    const candidate = this.#validateDocument(kind, snapshots.after);
    const write = this.#knowledgeDocumentWrite(kind, id, applying.operation, snapshots.before, candidate,
      entry?.document.status === "applying");
    return this.#settleDocumentChange(applying, entry, write, applying.operation === "create" ? "create" : "replace",
      write ? undefined : this.#read(kind).byId.get(id)?.[0]?.source);
  }

  #knowledgeDocumentWrite(kind: KnowledgeObjectKind, id: string, operation: ChangeOperation,
    before: JsonObject | undefined, after: JsonObject, continuing = false, baseline?: ProposalPreview["baseline"]): CatalogWrite | undefined {
    if (after.id !== id || (before && before.id !== id)) {
      throw this.#knowledgeConflict(kind, "KNOWLEDGE_IDENTITY", "The document ID must remain stable");
    }
    if (before && before.schema_version !== after.schema_version) {
      throw this.#knowledgeConflict(kind, "KNOWLEDGE_IDENTITY", "The schema version must remain stable", undefined, "/schema_version");
    }
    const existing = this.#read(kind, baseline).byId.get(id)?.[0];
    const fileName = existing?.fileName ?? fileNameFor(kind, id, after);
    if (continuing && existing && (operation === "update" || fileName === fileNameFor(kind, id, after)) &&
        isDeepStrictEqual(existing.document, after)) return undefined;

    if (operation === "create") {
      if (existing) throw this.#knowledgeConflict(kind, continuing ? "KNOWLEDGE_RECOVERY_CONFLICT" : "KNOWLEDGE_TARGET_CONFLICT",
        `"${id}" already exists`, existing.source);
      this.#requireProposalTargetAvailable(kind, fileName, baseline);
    } else if (!existing || !isDeepStrictEqual(existing.document, before)) {
      throw this.#knowledgeConflict(kind, continuing ? "KNOWLEDGE_RECOVERY_CONFLICT" : "KNOWLEDGE_BASE_CONFLICT",
        `Current document "${id}" does not match the stored baseline`, existing?.source);
    }
    return this.#projection(kind, fileName, after, knowledgeYaml);
  }

  #knowledgeConflict(kind: KnowledgeObjectKind, code: string, message: string, source = this.#directory(kind), path = "/id") {
    return new KnowledgeStorageError([{ kind, source, code, path, message }], undefined, source);
  }

  #rejectAssetIdentity(identity: string): never {
    const source = this.#directory("asset");
    throw new KnowledgeStorageError([{
      kind: "asset", source, path: "/" + identity, code: "ASSET_UPDATE_IDENTITY",
      message: `Asset edits must preserve ${identity}`,
    }], undefined, source);
  }

  #requireAssetUpdate(id: string): [CatalogEntry, AssetUpdateRecord] {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    if (!entry || !record || !isAssetUpdateProposal(record)) {
      throw storageError("change", this.#directory("change"), "ASSET_UPDATE_NOT_FOUND", `Asset update "${id}" does not exist`);
    }
    return [entry, record];
  }

  #requirePendingAssetUpdate(entry: CatalogEntry, record: AssetUpdateRecord): void {
    if (record.status !== "pending") {
      throw storageError("change", entry.source, "ASSET_UPDATE_REVIEW_CONFLICT",
        `当前状态 "${record.status}" 无法记录新的决定。`);
    }
  }

  #authorizeAssetUpdate(record: AssetUpdateRecord, actor: AssetUpdateActor, source: string): void {
    if (actor.owner !== true && actor.sessionId !== record.dsh_session_id) {
      throw storageError("change", source, "ASSET_UPDATE_AUTHORIZATION", "只能操作当前来源会话的提案。");
    }
  }

  #assetUpdatePlan(entry: CatalogEntry, record: AssetUpdateRecord, draft?: unknown, draftBase?: unknown,
    baseline?: ProposalPreview["baseline"]): AssetUpdatePreflight {
    const existing = this.#read("asset", baseline).byId.get(record.document.id)?.[0];
    const before = existing?.document;
    const source = existing?.source ?? this.#directory("asset");
    let candidate = assetUpdateCandidate(record);
    const invalid = (diagnostics: readonly AssetUpdateDiagnostic[]): AssetUpdatePreflight => ({
      ok: false, candidate, before, candidateSource: source, diagnostics,
    });
    const issue = (path: string, code: string, message: string) =>
      invalid([{ kind: "asset", source, code, path, message }]);
    try {
      validateOpenAssetProposal(record.proposal, entry.source);
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return invalid(error.diagnostics);
    }
    if (!existing || !before || changedAssetIdentity(record.proposal_base, before) ||
        (!record.column_patch && !isDeepStrictEqual(before, record.proposal_base))) {
      return issue("/id", "ASSET_UPDATE_BASE_CONFLICT", "当前资产与提交基线不符。请检查差异，必要时替代该提案。");
    }
    if (record.column_patch) {
      const projected = projectAssetColumns(before, record.column_patch);
      candidate = projected.candidate;
      if (projected.conflicts.length) {
        return invalid(projected.conflicts.map(({ path, ...columnConflict }) => ({
          kind: "asset", source, path, columnConflict, code: "ASSET_UPDATE_COLUMN_CONFLICT",
          message: `列 ${columnConflict.name} 的属性 ${columnConflict.property} 已变化，或目标列缺失或重复。可替代或拒绝此提案。`,
        })));
      }
    }
    const proposed = candidate;
    if (draft !== undefined) {
      if (record.column_patch && !isDeepStrictEqual(proposed, draftBase)) {
        return issue("/columns", "ASSET_UPDATE_DRAFT_CONFLICT", "候选编辑期间，实时资产投影已变化。请重新读取候选后编辑。");
      }
      const validation = validateCandidate("asset", draft, { bundle: this.#bundle, source });
      if (!validation.ok) return invalid(validation.diagnostics);
      if (!isPlainObject(draft)) return issue("/", "ASSET_UPDATE_METADATA", "审阅候选必须是完整资产。");
      candidate = draft;
    }
    const identity = changedAssetIdentity(before, candidate);
    if (identity) return issue("/" + identity, "ASSET_UPDATE_IDENTITY", `审阅必须保留资产身份 ${identity}。`);
    if (record.column_patch && !sameAssetColumnOrder(before, candidate)) {
      return issue("/columns", "ASSET_UPDATE_COLUMN_STRUCTURE", "定向列提案必须保持实时列名和顺序。");
    }
    const write = this.#projection("asset", existing.fileName, candidate, reviewYaml);
    candidate = parse(write.text) as JsonObject;
    if (isDeepStrictEqual(before, candidate)) {
      return issue(record.column_patch ? "/columns" : "/", "ASSET_UPDATE_NO_CHANGE", "候选与当前资产相同，无可发布的差异。");
    }
    const catalog: [KnowledgeKind, readonly CatalogEntry[]][] = [];
    const report = inspectCatalog(this.#root, this.#bundle, [write], undefined, (kind, entries) => {
      catalog.push([kind, entries]);
    }, baseline);
    if (!report.ok) return invalid(report.diagnostics);
    const hash = createHash("sha256").update(JSON.stringify([record.id, existing.fileName, before]));
    for (const [kind, entries] of catalog) {
      hash.update(JSON.stringify([kind, entries.map(({ fileName, document }) => [fileName, document])]));
    }
    return { ok: true, basis: hash.digest("hex"), candidate, before, candidateSource: source,
      edited: !isDeepStrictEqual(proposed, candidate), diagnostics: [] };
  }

  #reviewAssetUpdate(id: string, input: AssetUpdateApproval, outcome: "approved" | "rejected"): AssetUpdateRecord {
    return this.#withCatalogWrite(() => {
      const [entry, record] = this.#requireAssetUpdate(id);
      if ((record.status === "applied" && outcome === "approved") ||
          (record.status === "rejected" && outcome === "rejected")) return record;
      if (record.status === "applying" && outcome === "approved") {
        if (!record.apply?.before) {
          throw storageError("change", entry.source, "ASSET_UPDATE_SNAPSHOT_MISMATCH", "缺少原批准快照。");
        }
        return this.#publishAssetUpdate(record, entry, record.apply.before, record.apply.after);
      }
      this.#requirePendingAssetUpdate(entry, record);
      const review = this.#reviewDecision(input, entry.source, outcome, "ASSET_UPDATE_METADATA");
      if (outcome === "rejected") {
        const rejected: AssetUpdateRecord = { ...record, status: "rejected", review };
        const write = this.#projection("change", entry.fileName, rejected, reviewYaml);
        this.#validateProjection(write);
        this.#publish(write, "replace");
        return rejected;
      }
      const plan = this.#assetUpdatePlan(entry, record, this.#copy("asset", input.candidate), this.#copy("asset", input.draftBase));
      if (!plan.ok) {
        throw new KnowledgeStorageError(plan.diagnostics, undefined, plan.candidateSource);
      }
      if ((input.requireBasis || input.basis !== undefined || input.candidate !== undefined || record.column_patch) &&
          input.basis !== plan.basis) {
        throw new KnowledgeStorageError([{ kind: "asset", source: plan.candidateSource ?? entry.source,
          path: "/", code: "ASSET_UPDATE_PREFLIGHT_CONFLICT", message: "预检依据已过期，请重新预检候选。" }]);
      }
      return this.#applyAssetUpdatePlan(entry, record, plan, review);
    });
  }

  #tryAutomaticReview(record: ChangeRecord): ProposalDiagnostic[] {
    if (record.origin !== "agent" || record.status !== "pending") return [];
    try {
      const policy = this.getAutoReviewPolicy();
      if (!policy.enabled || !policy.version || !policy.configuredBy || !policy.configuredAt) return [];
      const entry = this.#read("change").byId.get(record.id)?.[0];
      if (!entry) return [];
      const review: ChangeReview = {
        ...this.#reviewDecision({ by: automaticReviewer }, entry.source, "approved"),
        automatic: true,
        policy: { version: policy.version, configured_by: policy.configuredBy, configured_at: policy.configuredAt },
      };
      if (isAssetUpdateProposal(record)) {
        this.#requirePendingAssetUpdate(entry, record);
        this.#applyAssetUpdatePlan(entry, record, this.#assetUpdatePlan(entry, record), review);
      } else if (isAssetCreation(record)) {
        this.#applyAssetCreation(entry, record, review);
      } else if (isAssetImport(record)) {
        this.#approveAssetImport(entry, record, review);
      } else if (isMetricProposal(record)) {
        this.#applyMetricProposal(entry, record, review);
      } else if (isKnowledgeProposal(record)) {
        this.#applyKnowledgeProposal(entry, record, review);
      }
      return [];
    } catch (error) {
      return proposalDiagnostics(error);
    }
  }

  #applyAssetUpdatePlan(entry: CatalogEntry, record: AssetUpdateRecord, plan: AssetUpdatePreflight, review: ChangeReview) {
    const { before, candidate: after } = plan;
    if (!plan.ok || !before || !after) {
      throw new KnowledgeStorageError(plan.diagnostics, undefined, plan.candidateSource);
    }
    const applying: AssetUpdateRecord = {
      ...record, status: "applying", review: plan.edited ? { ...review, outcome: "approved_with_edits" } : review,
      apply: { at: review.at, before, after },
    };
    return this.#publishAssetUpdate(applying, entry, before, after);
  }

  #publishAssetUpdate<T extends AssetEditRecord | AssetUpdateRecord>(
    applying: T, entry: CatalogEntry | undefined, before: JsonObject, after: JsonObject,
  ): T {
    if (isAssetUpdateProposal(applying)) {
      validateOpenAssetProposal(applying.proposal, entry?.source ?? this.#directory("change"));
    }
    const id = applying.document.id;
    const continuing = entry?.document.status === "applying";
    const existing = this.#read("asset").byId.get(id)?.[0];
    const alreadyPublished = continuing && existing !== undefined && isDeepStrictEqual(existing.document, after);
    if (!existing || (!alreadyPublished && !isDeepStrictEqual(existing.document, before))) {
      throw storageError("asset", existing?.source ?? this.#directory("asset"),
        continuing ? "ASSET_UPDATE_RECOVERY_CONFLICT" : "ASSET_UPDATE_BASE_CONFLICT",
        `Current asset "${id}" does not match the ${continuing ? "stored snapshots" : "editing baseline"}`);
    }
    const write = alreadyPublished ? undefined : this.#projection("asset", existing.fileName, after, reviewYaml);
    return this.#settleDocumentChange(applying, entry, write, "replace", existing.source);
  }

  listMetricProposals(): MetricProposalRecord[] {
    return this.#read("change").entries.map(asChange).filter(isMetricProposal);
  }

  getMetricProposal(id: string): MetricProposalRecord | undefined {
    const entry = this.#read("change").byId.get(id)?.[0];
    const record = entry && asChange(entry);
    return record && isMetricProposal(record) ? record : undefined;
  }

  submitMetricProposal(input: MetricProposalInput): MetricProposalRecord {
    return this.#submitMetricProposal(input);
  }

  submitAssistantMetricProposal(input: MetricProposalInput) {
    return this.#submitForAutomaticReview((id) => this.#submitMetricProposal({ ...input, proposer: assistant }, id));
  }

  #submitMetricProposal(input: MetricProposalInput, reservedId?: string, preview?: ProposalPreview): MetricProposalRecord {
    const source = this.#directory("change");
    const code = "METRIC_PROPOSAL_METADATA";
    if (!isPlainObject(input)) throw invalidMetadata(source, "/", "Expected a metric proposal", code);
    const draft = this.#copy("change", input);
    const { operation, proposer, rationale, evidence, dshSessionId } = draft;
    requireText(proposer, source, "/proposer", code);
    requireText(rationale, source, "/rationale", code);
    requireText(dshSessionId, source, "/dsh_session_id", code);
    if (operation !== "create" && operation !== "update") {
      throw invalidMetadata(source, "/operation", "Expected create or update", code);
    }
    const proposal = operation === "create" ? this.#validateDocument("metric", draft.metric) : draft.proposal;
    if (!isPlainObject(proposal)) throw invalidMetadata(source, "/proposal", "Expected a metric proposal object", code);
    const id = operation === "create" ? asString(proposal.id) : draft.metricId;
    requireText(id, source, "/document/id", code);

    return this.#writeProposal(reservedId, () => {
      const existing = this.#read("metric", preview?.baseline).byId.get(id)?.[0];
      if (operation === "create" && existing) {
        throw storageError("metric", existing.source, "METRIC_PROPOSAL_TARGET_EXISTS", `Metric "${id}" already exists`);
      }
      if (operation === "update" && !existing) {
        throw storageError("metric", source, "METRIC_PROPOSAL_TARGET_MISSING", `Metric "${id}" does not exist`);
      }
      const changes = this.#read("change", preview?.baseline);
      if (changes.entries.map(asChange).filter(isMetricProposal).some((record) =>
        record.document.id === id && (record.status === "pending" || record.status === "applying"))) {
        throw storageError("change", source, "METRIC_PROPOSAL_PENDING", `Metric "${id}" already has an open proposal`);
      }
      const now = this.#nextChangeTime(changes.entries);
      const common = {
        schema_version: "1.0", id: reservedId ?? generateUlid(now), document: { type: "metric", id },
        status: "pending", origin: "agent", proposer, rationale, proposal, dsh_session_id: dshSessionId,
        ...(evidence === undefined ? {} : { evidence }),
        created_at: new Date(now).toISOString(),
      } as const;
      const record: MetricProposalRecord = existing
        ? { ...common, operation: "update", proposal_base: existing.document }
        : { ...common, operation: "create" };
      this.#validateDocument("change", record);
      const candidate = this.#validateDocument("metric", metricProposalCandidate(record));
      const fileName = existing?.fileName ?? fileNameFor("metric", id, candidate);
      if (!existing) this.#requireProposalTargetAvailable("metric", fileName, preview?.baseline);
      const changeWrite = this.#projection("change", record.id + ".yaml", record, reviewYaml);
      if (!preview) requireUnoccupiedPath("change", join(source, changeWrite.fileName));
      const documentWrite = this.#projection("metric", fileName, candidate, reviewYaml);
      this.#verifyProposalProjection(documentWrite, preview);
      this.#verifyProposalProjection(changeWrite, preview);
      if (preview) preview.candidate = parse(documentWrite.text) as JsonObject;
      else this.#publish(changeWrite, "create");
      return parse(changeWrite.text) as MetricProposalRecord;
    }, preview);
  }

  approveMetricProposal(id: string, review: AssetCreationReviewInput): MetricProposalRecord {
    return this.#reviewMetricProposal(id, review, "approved");
  }

  rejectMetricProposal(id: string, review: AssetCreationReviewInput): MetricProposalRecord {
    return this.#reviewMetricProposal(id, review, "rejected");
  }

  #reviewMetricProposal(
    id: string,
    input: AssetCreationReviewInput,
    outcome: "approved" | "rejected",
  ): MetricProposalRecord {
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isMetricProposal(record)) {
        throw storageError("change", this.#directory("change"), "METRIC_PROPOSAL_NOT_FOUND",
          `Metric proposal "${id}" does not exist`);
      }
      if ((record.status === "applied" && outcome === "approved") ||
          (record.status === "rejected" && outcome === "rejected")) return record;
      if (record.status === "applying" && outcome === "approved") return this.#publishMetricApproval(entry, record);
      if (record.status !== "pending") {
        throw storageError("change", entry.source, "METRIC_PROPOSAL_REVIEW_CONFLICT",
          `Cannot record a different decision for a proposal in state "${record.status}"`);
      }
      const review = this.#reviewDecision(input, entry.source, outcome, "METRIC_PROPOSAL_METADATA");
      if (outcome === "rejected") {
        const rejected: MetricProposalRecord = { ...record, status: "rejected", review };
        const write = this.#projection("change", entry.fileName, rejected, reviewYaml);
        this.#validateProjection(write);
        this.#publish(write, "replace");
        return rejected;
      }
      return this.#applyMetricProposal(entry, record, review);
    });
  }

  #applyMetricProposal(entry: CatalogEntry, record: MetricProposalRecord, review: ChangeReview): MetricProposalRecord {
    const candidate = metricProposalCandidate(record);
    this.#checkAutomaticUpdate(entry, record, review, candidate);
    return this.#publishMetricApproval(entry, {
      ...record, status: "applying", review,
      apply: {
        at: review.at, after: candidate,
        ...(record.operation === "update" ? { before: record.proposal_base } : {}),
      },
    });
  }

  #checkAutomaticUpdate(entry: CatalogEntry, record: ChangeRecord, review: ChangeReview, candidate: JsonObject): void {
    if (review.automatic && record.operation === "update" && isDeepStrictEqual(candidate, record.proposal_base)) {
      throw storageError("change", entry.source, "AUTO_REVIEW_NO_CHANGE", "提案没有实际修改，仍可人工审阅。");
    }
  }

  #publishMetricApproval(entry: CatalogEntry, applying: MetricProposalRecord): MetricProposalRecord {
    const { document, apply, operation } = applying;
    const continuing = entry.document.status === "applying";
    const candidate = metricProposalCandidate(applying);
    if (!apply || candidate.id !== document.id ||
        (operation === "update" && applying.proposal_base.id !== document.id) ||
        !matchesMetricApproval(applying, candidate)) {
      throw storageError("change", entry.source, "METRIC_PROPOSAL_RECOVERY_CONFLICT",
        "The stored approval does not match the metric proposal");
    }
    const existing = this.#read("metric").byId.get(document.id)?.[0];
    const fileName = existing?.fileName ?? fileNameFor("metric", document.id, candidate);
    const alreadyPublished = continuing && existing !== undefined &&
      (operation === "update" || fileName === fileNameFor("metric", document.id, candidate)) &&
      isDeepStrictEqual(existing.document, apply.after);
    if (!alreadyPublished) {
      if (operation === "create" && existing) {
        throw storageError("metric", existing.source,
          continuing ? "METRIC_PROPOSAL_RECOVERY_CONFLICT" : "METRIC_PROPOSAL_TARGET_EXISTS",
          `Metric "${document.id}" already exists`);
      }
      if (operation === "update" && (!existing || !isDeepStrictEqual(existing.document, apply.before))) {
        throw storageError("metric", existing?.source ?? this.#directory("metric"),
          continuing ? "METRIC_PROPOSAL_RECOVERY_CONFLICT" : "METRIC_PROPOSAL_BASE_CONFLICT",
          `Current metric "${document.id}" does not match the reviewed baseline`);
      }
      if (!existing) requireUnoccupiedPath("metric", join(this.#directory("metric"), fileName));
    }
    const write = alreadyPublished ? undefined : this.#projection("metric", fileName, candidate, reviewYaml);
    return this.#settleDocumentChange(applying, entry, write, operation === "create" ? "create" : "replace", existing?.source);
  }

  #reviewDecision(
    input: AssetCreationReviewInput,
    source: string,
    outcome: "approved" | "rejected",
    code?: string,
  ): ChangeReview {
    if (!isPlainObject(input)) throw invalidMetadata(source, "/review", "Expected a review request", code);
    const { by, note } = input;
    requireText(by, source, "/review/by", code);
    if (note !== undefined) requireText(note, source, "/review/note", code);
    return { by, at: new Date(this.#nextChangeTime()).toISOString(), outcome, ...(note === undefined ? {} : { note }) };
  }

  #reviewAssetCreation(
    id: string,
    input: AssetCreationReviewInput,
    outcome: "approved" | "rejected",
  ): AssetCreationRecord {
    return this.#withCatalogWrite(() => {
      const entry = this.#read("change").byId.get(id)?.[0];
      const record = entry && asChange(entry);
      if (!entry || !record || !isAssetCreation(record)) {
        throw storageError("change", this.#directory("change"), "ASSET_CREATION_NOT_FOUND",
          `Asset creation proposal "${id}" does not exist`);
      }
      if ((record.status === "applied" && outcome === "approved") ||
          (record.status === "rejected" && outcome === "rejected")) return record;
      if (record.status === "applying" && outcome === "approved") {
        return this.#publishApproval(entry, record);
      }
      if (record.status !== "pending") {
        throw storageError("change", entry.source, "ASSET_CREATION_REVIEW_CONFLICT",
          `Cannot record a different decision for a proposal in state "${record.status}"`);
      }
      const review = this.#reviewDecision(input, entry.source, outcome);
      if (outcome === "rejected") {
        const rejected: AssetCreationRecord = { ...record, status: "rejected", review };
        const write = this.#projection("change", entry.fileName, rejected, reviewYaml);
        this.#validateProjection(write);
        this.#publish(write, "replace");
        return rejected;
      }

      return this.#applyAssetCreation(entry, record, review);
    });
  }

  #applyAssetCreation(entry: CatalogEntry, record: AssetCreationRecord, review: ChangeReview): AssetCreationRecord {
    return this.#publishApproval(entry, {
      ...record, status: "applying", review, apply: { at: review.at, after: record.proposal },
    });
  }

  #publishApproval(entry: CatalogEntry, applying: AssetCreationRecord): AssetCreationRecord {
    const { apply, document, review } = applying;
    if (!apply || apply.after.id !== document.id || review?.outcome !== "approved" ||
        (review.automatic && !review.policy) ||
        apply.at !== review.at || !isDeepStrictEqual(apply.after, applying.proposal)) {
      throw storageError("change", entry.source, "ASSET_CREATION_RECOVERY_CONFLICT",
        "The stored approval does not match the asset creation proposal");
    }
    return this.#publishAssetCreation(applying, entry, this.#validateDocument("asset", apply.after));
  }

  #assetCreationWrite(candidate: JsonObject): CatalogWrite {
    return this.#projection("asset", fileNameFor("asset", asString(candidate.id), candidate), candidate, reviewYaml);
  }

  #checkManualAssetCreation(candidate: JsonObject, write: CatalogWrite): undefined {
    const id = asString(candidate.id);
    this.#checkAssetTarget(id, write);
    const pending = this.#read("change").entries.find((entry) => {
      const record = asChange(entry);
      return record.document.type === "asset" && record.document.id === id &&
        record.operation === "create" && record.status === "pending";
    });
    if (pending) {
      throw storageError("change", pending.source, "ASSET_CREATION_PENDING",
        `资产 "${id}" 已有待审创建提案，请先在「变更」中处理该提案。`);
    }
  }

  #publishAssetCreation<T extends AssetCreationRecord | AssetEditRecord>(
    applying: T, entry: CatalogEntry | undefined, candidate: JsonObject,
  ): T {
    const assetWrite = this.#assetCreationWrite(candidate);
    const continuing = entry?.document.status === "applying";
    const existing = applying.origin === "human" && !entry
      ? this.#checkManualAssetCreation(candidate, assetWrite)
      : this.#checkAssetTarget(applying.document.id, assetWrite, continuing ? candidate : undefined);
    return this.#settleDocumentChange(applying, entry, existing ? undefined : assetWrite, "create", existing?.source);
  }

  #settleDocumentChange<T extends ChangeRecord>(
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
    const settledWrite = this.#projection("change", fileName, applied, yaml);
    const writes = Array.isArray(write) ? write : write ? [write] : [];
    this.#validateProjection([...writes, settledWrite], candidateSource, undefined, guard?.ignoreDiagnostic);
    if (entry?.document.status !== "applying") {
      this.#publish(this.#projection("change", fileName, applying, yaml), entry ? "replace" : "create");
    }
    for (const member of writes) {
      guard?.check(member, settledWrite);
      this.#publish(member, operation);
    }
    guard?.check(undefined, settledWrite);
    this.#publish(settledWrite, "replace");
    return applied;
  }

  #checkAssetTarget(id: string, write: CatalogWrite, recoverySnapshot?: JsonObject, baseline?: ProposalPreview["baseline"]): CatalogEntry | undefined {
    const directory = this.#directory("asset");
    const entries = this.#read("asset", baseline).byId.get(id) ?? [];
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
    this.#requireProposalTargetAvailable("asset", write.fileName, baseline);
  }

  #requireProposalTargetAvailable(kind: KnowledgeKind, fileName: string, baseline?: ProposalPreview["baseline"]) {
    const target = join(this.#directory(kind), fileName);
    const names = baseline?.get(kind)?.directoryNames;
    if (!names) return requireUnoccupiedPath(kind, target);
    const occupied = process.platform === "win32" ? names.some((name) => name.toLowerCase() === fileName.toLowerCase()) :
      names.includes(fileName);
    if (occupied) throw storageError(kind, target, "STORAGE_PATH_OCCUPIED", "The target path is occupied");
  }

  #read(kind: KnowledgeKind, baseline?: ProposalPreview["baseline"]) {
    if (!baseline) requireDirectory(this.#directory(kind), kind);
    const scan = scanDocuments(this.#root, kind, this.#bundle, undefined, undefined, baseline?.get(kind));
    if (scan.diagnostics.length) throw new KnowledgeStorageError(scan.diagnostics);
    for (const [id, matches] of scan.byId) {
      if (matches.length > 1) throw this.#duplicate(kind, id, matches);
    }
    return scan;
  }

  #directory(kind: KnowledgeKind): string {
    return join(this.#root, catalogDirectories[kind]);
  }

  #nextChangeTime(entries = this.#read("change").entries): number {
    // Preview IDs can arrive out of order across browser sessions.
    return entries.reduce((latest, entry) => {
      const record = asChange(entry);
      return Math.max(latest, Date.parse(record.apply?.at ?? record.created_at) + 1);
    }, Date.now());
  }

  #duplicate(kind: KnowledgeKind, id: string, matches: CatalogEntry[]): KnowledgeStorageError {
    return new KnowledgeStorageError(matches.map(({ source }) => ({
      kind, source, code: "STORAGE_DUPLICATE_ID", path: "/id", message: `Document ID "${id}" already exists`,
    })));
  }

  #copy<T>(kind: KnowledgeKind, document: T): T {
    const directory = this.#directory(kind);
    try {
      // Validate and serialize the same data, independent of caller-side
      // getters and YAML's optional toJSON conversion.
      return structuredClone(document);
    } catch (error) {
      throw storageError(kind, directory, "STORAGE_DOCUMENT", "Cannot copy knowledge document data", error);
    }
  }

  #validateDocument(kind: KnowledgeKind, document: unknown): JsonObject {
    const directory = this.#directory(kind);
    const candidate = validateCandidate(kind, document, { bundle: this.#bundle, source: directory });
    if (!candidate.ok) throw new KnowledgeStorageError(candidate.diagnostics, undefined, directory);
    if (!isPlainObject(document)) {
      throw storageError(kind, directory, "STORAGE_DOCUMENT", "Expected a knowledge document");
    }
    return document;
  }

  #projection(
    kind: KnowledgeKind,
    fileName: string,
    document: JsonObject | ChangeRecord,
    options?: CreateNodeOptions,
  ): CatalogWrite {
    return { kind, fileName, text: formatCatalogYaml(document, options) };
  }

  #validateProjection(input: CatalogWrite | CatalogWrite[], candidateSource?: string,
    removal?: Pick<CatalogWrite, "kind" | "fileName">, ignoreDiagnostic?: (item: CatalogDiagnostic) => boolean,
    baseline?: ProposalPreview["baseline"]): void {
    const writes = Array.isArray(input) ? input : [input];
    const report = inspectCatalog(this.#root, this.#bundle, writes, removal, undefined, baseline);
    const diagnostics = ignoreDiagnostic ? report.diagnostics.filter((item) => !ignoreDiagnostic(item)) : report.diagnostics;
    if (diagnostics.length) {
      const candidate = writes.find(({ kind }) => kind !== "change");
      const projectedSource = candidate && join(this.#directory(candidate.kind), candidate.fileName);
      throw new KnowledgeStorageError(diagnostics, undefined, projectedSource ?? candidateSource);
    }
  }

  #verifyProposalProjection(write: CatalogWrite, preview?: ProposalPreview) {
    this.#validateProjection(write, undefined, undefined, undefined, preview?.baseline);
  }

  #publish({ kind, fileName, text }: CatalogWrite, operation: "create" | "replace"): void {
    const target = join(this.#directory(kind), fileName);
    try {
      publishYaml(target, text, operation);
    } catch (error) {
      if (operation === "create" && codeOf(error) === "EEXIST") {
        throw storageError(kind, target, "STORAGE_PATH_OCCUPIED", "The target path is occupied", error);
      }
      throw storageError(kind, target, "STORAGE_PUBLISH", "Cannot publish the YAML file", error);
    }
  }

  #withCatalogWrite<T>(write: () => T): T {
    return withWriteLock(this.#root, () => {
      for (const kind of knowledgeKinds) requireDirectory(this.#directory(kind), kind);
      return write();
    });
  }

  #writeProposal<T>(reservedId: string | undefined, prepare: () => T, preview?: ProposalPreview): T {
    // Managed submissions already hold the lock. Preflight projects into its in-memory baseline.
    return reservedId || preview ? prepare() : this.#withCatalogWrite(prepare);
  }

  #write(operation: "create" | "replace", kind: KnowledgeKind, document: unknown, expectedId?: string): void {
    const directory = this.#directory(kind);
    const snapshot = this.#validateDocument(kind, this.#copy(kind, document));
    const id = asString(snapshot.id);
    if (operation === "replace" && id !== expectedId) {
      throw storageError(kind, directory, "STORAGE_ID_CHANGED", `Cannot replace document "${expectedId}" with ID "${id}"`);
    }

    this.#withCatalogWrite(() => {
      const matches = scanDocuments(this.#root, kind, this.#bundle).byId.get(id) ?? [];
      if (matches.length > (operation === "create" ? 0 : 1)) throw this.#duplicate(kind, id, matches);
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
      if (kind === "change" && [snapshot, existing?.document].some((record) => record &&
          (record.import_fields !== undefined || record.workflow === "asset-dependency-import"))) {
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
        throw storageError("change", existing?.source ?? directory, "KNOWLEDGE_WORKFLOW_REQUIRED",
          "Use the knowledge object workflow to write this record");
      }
      if (kind === "change" && [snapshot, existing?.document].some((record) => record?.workflow === "document-maintenance")) {
        throw storageError("change", existing?.source ?? directory, "MAINTENANCE_WORKFLOW_REQUIRED",
          "Use the document maintenance workflow to write this record");
      }
      const fileName = existing?.fileName ?? fileNameFor(kind, id, snapshot);
      if (operation === "create") requireUnoccupiedPath(kind, join(directory, fileName));
      const write = this.#projection(kind, fileName, snapshot);
      this.#validateProjection(write);
      this.#publish(write, operation);
    });
  }
}
