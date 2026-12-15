import { lstatSync } from "node:fs";
import { basename } from "node:path";
import { isAssetCreation, type AssetCreationRecord } from "../changes/asset-creation.ts";
import { isAppliedAssetMetricImport } from "../changes/asset-import.ts";
import {
  assetUpdateCandidate, changedAssetIdentity, isAssetEdit, isAssetUpdateProposal,
  type AssetEditRecord, type AssetUpdateRecord,
} from "../changes/asset-update.ts";
import { validHistoryDeletions, validHistoryEdges } from "../changes/catalog-validation.ts";
import { isMaintenanceRecord } from "../changes/document-maintenance.ts";
import {
  isKnowledgeEdit, isKnowledgeProposal, knowledgeProposalCandidate, type KnowledgeObjectKind,
} from "../changes/knowledge-object.ts";
import { isLineageAttachment } from "../changes/lineage-attachment.ts";
import { isMetricProposal, metricProposalCandidate } from "../changes/metric-proposal.ts";
import { findHistoryDeletion, recordBelongsToDocument } from "../changes/rename-chain.ts";
import type { ChangeDocumentType, ChangeRecord } from "../changes/types.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { assetFileName, isTolerantIdFileName } from "../fs/file-names.ts";
import { matchDerivedMetric, metricStructure, unresolvedMetricDraft } from "../metrics/discovery.ts";
import type { MetricDocument } from "../metrics/metric.ts";
import { readKnowledgeContract } from "../validation/knowledge-contract.ts";
import { validateCandidate, type KnowledgeKind } from "../validation/candidate.ts";
import { createKnowledgeSearch, discoveryLimit, normalizeKnowledgeQuery, type FieldQuery } from "./knowledge-discovery.ts";
import { scanDocuments, type CatalogEntry } from "./scan.ts";
import type { AssetCreationStore } from "./store-asset-creation.ts";
import type { AssetImportStore } from "./store-asset-import.ts";
import type { AssetUpdateStore } from "./store-asset-update.ts";
import type { ProposalBatchStore } from "./store-batch.ts";
import { CatalogCore } from "./store-core.ts";
import type { LineageAttachmentStore } from "./store-lineage.ts";
import {
  asChange, knowledgeKinds, requireDirectory, reviewYaml, storageError, KnowledgeStorageError, type ProposalPreview,
} from "./store-shared.ts";
import type { CatalogDiagnostic } from "./types.ts";
import { inspectAssetBindings, inspectCatalog } from "./validate-catalog.ts";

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

export interface QueryDependencies {
  creations: AssetCreationStore;
  updates: AssetUpdateStore;
  batches: ProposalBatchStore;
  imports: AssetImportStore;
  lineage: LineageAttachmentStore;
}

/** Read-only catalog queries, discovery search and change history. */
export class KnowledgeQueryStore {
  readonly #core: CatalogCore;
  readonly #deps: QueryDependencies;

  constructor(core: CatalogCore, deps: QueryDependencies) {
    this.#core = core;
    this.#deps = deps;
  }

  list(kind: KnowledgeKind): JsonObject[] {
    return this.#core.read(kind).entries.map(({ document }) => document);
  }

  listAssetsWithMetadata() {
    return this.listDocumentsWithMetadata("asset");
  }

  listDocumentsWithMetadata(kind: "asset" | KnowledgeObjectKind) {
    return this.#documentsWithMetadata(this.#core.read(kind).entries);
  }

  listMetricDocumentsWithMetadata() {
    requireDirectory(this.#core.directory("metric"), "metric");
    const scan = scanDocuments(this.#core.root, "metric", this.#core.bundle);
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
    for (const kind of ["field", "metric"] as const) requireDirectory(this.#core.directory(kind), kind);
    const fields = scanDocuments(this.#core.root, "field", this.#core.bundle);
    const metrics = scanDocuments(this.#core.root, "metric", this.#core.bundle);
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
    for (const kind of ["field", "metric"] as const) requireDirectory(this.#core.directory(kind), kind);
    const fields = scanDocuments(this.#core.root, "field", this.#core.bundle);
    const scan = scanDocuments(this.#core.root, "metric", this.#core.bundle);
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
    const validation = validateCandidate("metric", draft, { bundle: this.#core.bundle });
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
    const candidate = this.#core.validateDocument("asset", after);
    if (assetId === undefined) {
      const write = this.#deps.creations.assetCreationWrite(candidate);
      this.#deps.creations.checkManualAssetCreation(candidate, write);
      this.#core.validateProjection(write);
      return;
    }
    const existing = this.#core.read("asset").byId.get(assetId)?.[0];
    if (!existing) {
      throw storageError("asset", this.#core.directory("asset"), "ASSET_EDIT_NOT_FOUND", `Asset "${assetId}" does not exist`);
    }
    const identity = changedAssetIdentity(existing.document, candidate);
    if (identity) this.#deps.updates.rejectAssetIdentity(identity);
    this.#core.validateProjection(this.#core.projection("asset", existing.fileName, candidate, reviewYaml));
  }

  get(kind: KnowledgeKind, id: string): JsonObject | undefined {
    return this.#core.read(kind).byId.get(id)?.[0]?.document;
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
    const { entry: { document } } = this.#discoveryEntry(kind, id);
    return { kind, id, document };
  }

  getKnowledgeSchema(kind: ChangeDocumentType) {
    return readKnowledgeContract(kind, this.#core.bundle);
  }

  listPendingChanges({ kind, documentId, limit = 20 }: { kind?: ChangeDocumentType; documentId?: string; limit?: number } = {}) {
    boundedLimit(limit, discoveryLimit.search);
    if (documentId !== undefined && !documentId.trim()) throw new RangeError("document_id must be non-blank");
    const { entries, diagnostics } = this.#discoveryCatalog(["change"]);
    const errors = diagnostics.filter((item) => !isUnsettled(item));
    if (errors.length) throw new KnowledgeStorageError(errors);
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
    const baseline = this.#deps.batches.proposalBaseline();
    const { entry, unsettled } = this.#discoveryEntry("change", id, baseline);
    const change = asChange(entry);
    // Lineage stores snapshots per member and checks them in lineageDetail below.
    if (change.status === "applying" && change.operation !== "delete" && !isLineageAttachment(change)) {
      if (isAssetCreation(change)) this.#deps.creations.validateApprovalSnapshot(entry, change);
      else this.#core.validateDocument(change.document.type, change.apply?.after);
    }
    let candidate = change.apply?.after ?? (isAssetUpdateProposal(change) ? assetUpdateCandidate(change) :
      isMetricProposal(change) ? metricProposalCandidate(change) : isKnowledgeProposal(change) ? knowledgeProposalCandidate(change) :
      change.proposal);
    let diagnostics: readonly CatalogDiagnostic[] = [];
    try {
      if (isAssetUpdateProposal(change) && change.status === "pending") {
        const plan = this.#deps.updates.assetUpdatePlan(entry, change, undefined, undefined, baseline);
        candidate = plan.candidate ?? candidate;
        diagnostics = plan.diagnostics;
      } else if (change.import_fields !== undefined) {
        diagnostics = this.#deps.imports.assetImportDetail(entry, change).diagnostics;
      } else if (isLineageAttachment(change)) {
        diagnostics = this.#deps.lineage.lineageDetail(entry, change).diagnostics;
      }
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      diagnostics = error.diagnostics;
    }
    return { change, ...(candidate ? { candidate } : {}), diagnostics: [...unsettled, ...diagnostics] };
  }

  #discoveryCatalog(kinds: readonly KnowledgeKind[], baseline?: ProposalPreview["baseline"]) {
    if (!baseline) for (const kind of knowledgeKinds) requireDirectory(this.#core.directory(kind), kind);
    const entries = new Map<KnowledgeKind, readonly CatalogEntry[]>();
    const { diagnostics } = inspectCatalog(this.#core.root, this.#core.bundle, [], undefined, (type, found) => entries.set(type, found), baseline);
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
      if (sources.has(source) || source === this.#core.directory(kind) || source === this.#core.root) return true;
      const name = basename(source);
      return kind === "asset" ? ["table", "view"].some((type) => name === assetFileName(type, id) || name === assetFileName(type, id, ".yml")) :
        isTolerantIdFileName(name, id);
    });
    const errors = issues.filter((item) => !isUnsettled(item));
    if (errors.length) throw new KnowledgeStorageError(errors);
    if (matches.length > 1) throw this.#core.duplicate(kind, id, matches);
    if (!matches[0]) throw storageError(kind, this.#core.directory(kind), "KNOWLEDGE_NOT_FOUND", `Knowledge ${kind} "${id}" does not exist`);
    return { entry: matches[0], unsettled: issues.filter(isUnsettled) };
  }

  listWorkbenchChanges(): ChangeRecord[] {
    return this.#core.read("change").entries.map(asChange).filter(isWorkbenchChange);
  }

  getWorkbenchChangeDetail(id: string): ChangeRecord | undefined {
    const entry = this.#core.read("change").byId.get(id)?.[0];
    if (!entry) return undefined;
    const record = asChange(entry);
    return isMaintenanceRecord(record) || isAssetEdit(record) || isKnowledgeEdit(record) ||
      isAppliedAssetMetricImport(record) ? record : undefined;
  }

  listDocumentHistory(kind: ChangeDocumentType, id: string): ChangeRecord[] {
    const entries = this.#core.read("change").entries;
    const edges = validHistoryEdges(entries, this.#core.bundle);
    const deletions = validHistoryDeletions(entries, this.#core.bundle);
    return entries.map(asChange).filter((record) => {
      if (!isWorkbenchChange(record)) return false;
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
}

function isUnsettled(item: CatalogDiagnostic) {
  return item.kind === "change" && "code" in item && item.code === "CHANGE_NOT_SETTLED";
}
