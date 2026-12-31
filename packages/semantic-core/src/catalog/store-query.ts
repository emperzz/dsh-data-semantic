import { lstatSync } from "node:fs";
import { parse as parsePath } from "node:path";
import { isAssetCreation } from "../changes/asset-creation.ts";
import { isAssetImport } from "../changes/asset-import.ts";
import {
  changedAssetIdentity, isAssetEdit, isAssetUpdateProposal,
} from "../changes/asset-update.ts";
import { validHistoryDeletions, validHistoryEdges } from "../changes/catalog-validation.ts";
import { checkChange } from "../changes/checks.ts";
import { documentSnapshotErrors } from "../changes/deletion.ts";
import { isDeletionProposal, isMaintenanceRecord } from "../changes/document-maintenance.ts";
import {
  isKnowledgeEdit, isKnowledgeProposal, type KnowledgeObjectKind,
} from "../changes/knowledge-object.ts";
import { isLineageAttachment } from "../changes/lineage-attachment.ts";
import { isMetricProposal } from "../changes/metric-proposal.ts";
import { findHistoryDeletion, recordBelongsToDocument } from "../changes/rename-chain.ts";
import { CHANGE_DOCUMENT_TYPES, type ChangeDocumentRef, type ChangeDocumentType, type ChangeRecord } from "../changes/types.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { assetFileName } from "../fs/file-names.ts";
import { matchDerivedMetric, metricStructure, unresolvedMetricDraft } from "../metrics/discovery.ts";
import { collectMetricFieldReferences, type MetricDocument } from "../metrics/metric.ts";
import { readKnowledgeContract, type ContractQuery } from "../validation/knowledge-contract.ts";
import { validateCandidate, type KnowledgeKind } from "../validation/candidate.ts";
import { createKnowledgeSearch, discoveryLimit, inventoryRows, knowledgeSummary, normalizeKnowledgeQuery,
  requireIdentifiableEntries, type FieldQuery, type KnowledgeMatch } from "./knowledge-discovery.ts";
import { boundedDefinition, expandedRows, incomingReferences, knowledgePage, type Expansion, type ExpansionQuery,
  type KnowledgePageQuery, type KnowledgeView } from "./knowledge-page.ts";
import { KnowledgeNames, mapReferences, namedKind, type ReadSnapshot } from "./knowledge-references.ts";
import { changePage, changeTargets, openChangePage, type OpenChangeQuery } from "./open-changes.ts";
import { changeCandidate } from "./proposal-comparison.ts";
import { publicationSnapshot, verifyPublications, type SubmissionCheck } from "./publication-verification.ts";
import { readDiagnostics } from "./read-diagnostics.ts";
import type { CatalogBaseline, CatalogEntry } from "./scan.ts";
import type { AssetCreationStore } from "./store-asset-creation.ts";
import type { AssetImportStore } from "./store-asset-import.ts";
import type { AssetUpdateStore } from "./store-asset-update.ts";
import { CatalogCore } from "./store-core.ts";
import type { LineageAttachmentStore } from "./store-lineage.ts";
import type { MaintenanceStore } from "./store-maintenance.ts";
import {
  asChange, knowledgeYaml, storageError, KnowledgeStorageError,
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

function requireKnowledgeId(id: string) {
  if (!id.trim() || /[/\\]/u.test(id)) throw new RangeError("id must be a stable knowledge ID");
}

function requireChangeIds(ids: readonly string[]) {
  if (!ids.length || ids.length > 50 || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== "string" || Buffer.byteLength(id) > 128)) {
    throw new RangeError("ids must contain 1 to 50 distinct change IDs, each at most 128 bytes");
  }
  ids.forEach(requireKnowledgeId);
}

function requireView(view: KnowledgeView) {
  if (view !== "summary" && view !== "full") throw new RangeError("Use view=summary or full");
}

function presentDefinition(kind: ChangeDocumentType, entry: CatalogEntry, names: KnowledgeNames,
  view: KnowledgeView, snapshot?: ReadSnapshot) {
  if (view === "summary") return knowledgeSummary(kind, entry);
  const shown = names.display(entry.document);
  snapshot?.originals.set(shown.document, entry);
  return shown;
}

function requireIds(ids: readonly string[]) {
  if (!ids.length || ids.length > discoveryLimit.ids || new Set(ids).size !== ids.length) {
    throw new RangeError(`ids must contain 1 to ${discoveryLimit.ids} distinct IDs`);
  }
}

function resolveRoots(names: KnowledgeNames, kind: ChangeDocumentType, refs: readonly string[]) {
  const ids: string[] = [];
  const roots = refs.map((reference, index) => {
    try {
      const id = names.resolve(kind, reference, "/ids/" + index);
      requireKnowledgeId(id);
      ids.push(id);
      return id;
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      return { reference, status: "error" as const, diagnostics: error.diagnostics };
    }
  });
  if (ids.length) requireIds(ids);
  return { ids, roots };
}

function readFailure(error: unknown) {
  if (!(error instanceof KnowledgeStorageError)) throw error;
  const [issue] = error.diagnostics;
  if ("code" in issue && issue.code === "KNOWLEDGE_NOT_FOUND") return { status: "not_found" as const };
  return { status: "error" as const, diagnostics: error.diagnostics };
}

function checkShared(diagnostics: CatalogDiagnostic[]) {
  const shared = diagnostics.filter(item => item.kind === "catalog" ||
    ("code" in item && item.code === "CATALOG_READ_DIRECTORY"));
  if (shared.length) throw new KnowledgeStorageError(shared);
}

interface DiscoveryIndex {
  byId: Map<string, CatalogEntry[]>;
  diagnostics: CatalogDiagnostic[];
}

function isWorkbenchChange(record: ChangeRecord) {
  return isAssetCreation(record) || isAssetUpdateProposal(record) || isMetricProposal(record) || isAssetEdit(record) ||
    isKnowledgeProposal(record) || isKnowledgeEdit(record) || isAssetImport(record) || record.workflow === "document-maintenance" ||
    isLineageAttachment(record);
}

export interface QueryDependencies {
  maintenance: MaintenanceStore;
  creations: AssetCreationStore;
  updates: AssetUpdateStore;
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

  listDocumentsWithMetadata(kind: "asset" | KnowledgeObjectKind) {
    return this.#documentsWithMetadata(this.#core.read(kind).entries);
  }

  listMetricDocumentsWithMetadata() {
    const scan = this.#core.scan("metric");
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
    const fields = this.#core.scan("field");
    const metrics = this.#core.scan("metric");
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
    const fields = this.#core.scan("field");
    const scan = this.#core.scan("metric");
    const { fieldIds, metrics, diagnostics } = inspectAssetBindings(fields, scan.entries);
    const names = new KnowledgeNames(kind => kind === "field" ? fields.entries : scan.entries);
    return { fieldIds, metrics, names, diagnostics: [...fields.diagnostics, ...scan.diagnostics, ...diagnostics] };
  }

  matchMetricDraft(scope: unknown, editingId?: string, assistant = false) {
    const extra = isPlainObject(scope) ? Object.keys(scope).find((key) => key !== "parent_metric_ids" && key !== "where") : undefined;
    if (extra !== undefined) return { ...unresolvedMetricDraft([
      { code: "METRIC_SCOPE_PROPERTY", path: "/", message: `指标草稿口径包含未知属性「${extra}」。` },
    ]), diagnostics: [] };
    const { fieldIds, metrics, names, diagnostics } = this.#readMetricCatalog();
    const draft = { ...(isPlainObject(scope) ? structuredClone(scope) : {}),
      id: editingId ?? "00000000000000000000000000", name: "指标草稿", type: "derived" };
    if (assistant) {
      if (editingId) draft.id = editingId = names.resolve("metric", editingId, "/editing_id");
      mapReferences(draft, (kind, value, path) => names.resolve(kind, value, path));
    }
    const validation = validateCandidate("metric", draft, { bundle: this.#core.bundle });
    if (!validation.ok) return { ...unresolvedMetricDraft(validation.diagnostics.map(({ keyword, path, message }) =>
      ({ code: keyword, path, message }))), diagnostics: [] };
    const candidate = { ...draft, id: editingId ?? "" } as Extract<MetricDocument, { type: "derived" }>;
    const result = matchDerivedMetric(candidate, metrics, fieldIds);
    const ids = new Set([...candidate.parent_metric_ids, ...result.identical.map(item => item.id), ...result.parents.map(item => item.id)]);
    const fields = collectMetricFieldReferences(candidate);
    // Walk the in-memory graph once, including inherited filters and atomic operands.
    for (const id of ids) {
      const metric = metrics.documents.get(id);
      if (metric) fields.push(...collectMetricFieldReferences(metric));
      for (const edge of metrics.index.outgoing.get(id) ?? []) ids.add(edge.to_metric_id);
    }
    if (editingId) ids.add(editingId);
    const shown = assistant ? names.display(result) : { document: result };
    return { ...shown.document, diagnostics: [...diagnostics, ...("diagnostics" in shown ? shown.diagnostics ?? [] : [])], ...this.#applyingHints([
      ...Array.from(ids, id => ({ type: "metric" as const, id })),
      ...fields.map(({ fieldId }) => ({ type: "field" as const, id: fieldId })),
    ]) };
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
    this.#core.validateProjection(this.#core.projection("asset", existing.fileName, candidate, knowledgeYaml));
  }

  get(kind: KnowledgeKind, id: string): JsonObject | undefined {
    return this.#core.read(kind).byId.get(id)?.[0]?.document;
  }

  hasPublishedObject(kind: ChangeDocumentType, id: string): boolean {
    const scan = this.#core.scan(kind);
    const matches = scan.byId.get(id);
    // Metric details remain available when another metric is malformed.
    if (kind === "metric" && matches?.length === 1 && matches[0].schemaValid) return true;
    this.#core.requireReadable(kind, scan);
    return !!matches?.length;
  }

  searchKnowledge(kind: ChangeDocumentType, query: string, limit = 20) {
    boundedLimit(limit, discoveryLimit.search);
    requireQuery(query);
    const result = this.#publishedKnowledgeSearch(kind)(query, limit);
    return { ...result, ...this.#matchHints(result.matches) };
  }

  listKnowledge(kind: ChangeDocumentType, { database, limit = 20, ...page }: KnowledgePageQuery & { database?: string }) {
    boundedLimit(limit, discoveryLimit.search);
    if (!CHANGE_DOCUMENT_TYPES.includes(kind)) throw new RangeError("Invalid knowledge kind");
    if (database !== undefined && (kind !== "asset" || !database.trim())) {
      throw new RangeError("database must be a non-blank logical database for kind=asset only");
    }
    const { entries, diagnostics } = this.#discoveryCatalog(kind);
    const rows = inventoryRows(kind, entries.get(kind) ?? [], diagnostics, database);
    return knowledgePage({ kind, database: database ?? null }, rows, this.#core.root, { ...page, limit },
      targets => this.#applyingHints(targets));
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
    const items = queries.map(({ key, query, limit = 5 }) => {
      const { matches, ...result } = search(query, limit);
      return { key, query, ...result, candidates: matches };
    });
    return { items, ...this.#matchHints(items.flatMap(item => item.candidates)) };
  }

  getPublishedKnowledge(kind: ChangeDocumentType, id: string, view: KnowledgeView = "full", snapshot?: ReadSnapshot) {
    requireView(view);
    const catalog = this.#discoveryCatalog(kind);
    id = catalog.names.resolve(kind, id);
    requireKnowledgeId(id);
    const { entry } = this.#discoveryEntry(kind, id, catalog);
    return { kind, id, ...presentDefinition(kind, entry, catalog.names, view, snapshot),
      ...this.#applyingHints([{ type: kind, id }], snapshot?.changes) };
  }

  getPublishedKnowledgeBatch(kind: ChangeDocumentType, ids: readonly string[], view: KnowledgeView = "full", snapshot?: ReadSnapshot) {
    requireView(view);
    requireIds(ids);
    const catalog = this.#discoveryCatalog(kind);
    checkShared(catalog.diagnostics);
    const { ids: targets, roots } = resolveRoots(catalog.names, kind, ids);
    let remaining: number = discoveryLimit.documentBytes;
    const items = roots.map(id => {
      if (typeof id !== "string") return id;
      const { result, bytes } = boundedDefinition(this.#definition(kind, id, catalog, catalog.names, view, snapshot), remaining);
      remaining -= bytes;
      return { id, ...result };
    });
    return { kind, items, ...this.#applyingHints(targets.map(id => ({ type: kind, id })), snapshot?.changes) };
  }

  #definition(kind: ChangeDocumentType, id: string, catalog: DiscoveryIndex, names: KnowledgeNames,
    view: KnowledgeView, snapshot?: ReadSnapshot) {
    try {
      const { entry } = this.#discoveryEntry(kind, id, catalog);
      return { status: "ok" as const, ...presentDefinition(kind, entry, names, view, snapshot) };
    } catch (error) {
      return readFailure(error);
    }
  }

  expandKnowledge(kind: ChangeDocumentType, ids: readonly string[], expand: Expansion,
    { limit = 50, recursive = false, view = "summary", ...page }: ExpansionQuery, snapshot?: ReadSnapshot) {
    requireIds(ids);
    if (view !== "ids") requireView(view);
    boundedLimit(limit, discoveryLimit.search);
    if (!CHANGE_DOCUMENT_TYPES.includes(kind)) throw new RangeError("Invalid knowledge kind");
    if (typeof recursive !== "boolean") throw new RangeError("recursive must be a boolean");
    if (expand !== "references" && expand !== "referenced_by") {
      throw new RangeError("Use expand=references or referenced_by");
    }
    const reverse = expand === "referenced_by";
    const { entries, indexes, diagnostics, names } = this.#scanDiscovery(reverse && kind !== "domain" ? "asset" : kind);
    checkShared(diagnostics);
    const { ids: targets, roots } = resolveRoots(names, kind, ids);
    const incoming = reverse ? incomingReferences(kind, source => {
      const documents = entries.get(source)!;
      requireIdentifiableEntries(documents, indexes.get(source)!.diagnostics);
      return documents;
    }) : undefined;
    const rows = expandedRows(kind, targets, { recursive, view }, incoming, target => {
      const index = indexes.get(target.kind)!;
      const result = this.#definition(target.kind, target.id, index, names, view === "ids" ? "summary" : view, snapshot);
      // An identity conflict cannot establish which object owns the references.
      if (result.status === "error" && result.diagnostics.some(issue => issue.path === "/id")) return { result };
      const matches = index.byId.get(target.id);
      return { result, entry: matches?.length === 1 ? matches[0] : undefined };
    });
    // A failed spelling is not a graph vertex. Restore it in input order
    // without attributing dependencies or applying changes to it.
    let position = 0;
    const ordered = roots.map(root => typeof root === "string" ? rows[position++]
      : { item: { kind, ...root, ...(view !== "ids" && { via: [] }) }, unresolved: true });
    const scope = { kind, ids: roots.map(root => typeof root === "string" ? root : root.reference), expand, recursive, view };
    return knowledgePage<typeof ordered[number]["item"], typeof scope>(scope, ordered.concat(rows.slice(position)),
      this.#core.root, { ...page, limit }, targets => this.#applyingHints(targets, snapshot?.changes));
  }

  #matchHints(matches: KnowledgeMatch[]) {
    return this.#applyingHints(matches.flatMap(({ kind, id, bindings }) => [
      { type: kind, id },
      ...(bindings ?? []).map(({ assetId, fieldId }) => kind === "field"
        ? { type: "asset" as const, id: assetId } : { type: "field" as const, id: fieldId }),
    ]));
  }

  #applyingHints(targets: ChangeDocumentRef[], changes: readonly CatalogEntry[] = this.#core.read("change").entries) {
    const key = ({ type, id }: ChangeDocumentRef) => type + ":" + id;
    const wanted = new Set(targets.map(key));
    const applying_changes = changes.flatMap(entry => {
      const record = asChange(entry);
      if (record.status !== "applying") return [];
      // Check record integrity here. Only list/detail queries load all target directories.
      const errors = checkChange(record, {
        fileName: entry.fileName, documentExists: () => true,
        validateSnapshot: (type, document) => documentSnapshotErrors(type, this.#core.bundle, document),
      }).filter(item => item.code !== "CHANGE_NOT_SETTLED");
      if (errors.length) throw new KnowledgeStorageError(errors.map(item => ({ ...item, kind: "change", source: entry.source })));
      this.#validateApplyingSnapshot(entry, record);
      const matched_documents = changeTargets(record).filter(target => wanted.has(key(target)));
      return matched_documents.length ? [{ id: record.id, status: record.status, matched_documents }] : [];
    });
    return applying_changes.length ? { applying_changes } : {};
  }

  getKnowledgeSchema(kind: ChangeDocumentType, query?: ContractQuery) {
    return readKnowledgeContract(kind, this.#core.bundle, query);
  }

  listKnowledgeHistory(kind: ChangeDocumentType, documentId: string, limit = 20, cursor?: string) {
    if (namedKind(kind)) documentId = this.resolveKnowledgeId(kind, documentId);
    requireKnowledgeId(documentId);
    boundedLimit(limit, discoveryLimit.search);
    const rows = this.listDocumentHistory(kind, documentId).map(record => ({
      record, evidence_sources: [...new Set(record.evidence?.map(item => item.source))],
    }));
    return changePage(rows, ["history", kind, documentId], limit, cursor);
  }

  listPendingChanges(query: OpenChangeQuery = {}) {
    const { status = "pending", kind, documentId, limit = 20 } = query;
    boundedLimit(limit, discoveryLimit.search);
    if (!["pending", "applying", "open"].includes(status)) throw new RangeError("status must be pending, applying or open");
    if (documentId !== undefined && !documentId.trim()) throw new RangeError("document_id must be non-blank");
    const { entries, diagnostics, names } = this.#discoveryCatalog("change");
    const errors = diagnostics.filter((item) => !isUnsettled(item));
    if (errors.length) throw new KnowledgeStorageError(readDiagnostics(errors));
    const changes = (entries.get("change") ?? []).map(entry => {
      const change = asChange(entry);
      this.#validateApplyingSnapshot(entry, change);
      return change;
    }).filter(change => change.status === "applying" || (change.status === "pending" && isWorkbenchChange(change)));
    return openChangePage(changes, kind && documentId ? { ...query, documentId: names.resolve(kind, documentId, "/document_id") } : query, limit);
  }

  #validateApplyingSnapshot(entry: CatalogEntry, change: ChangeRecord) {
    // Lineage stores snapshots per member and checks them in lineageDetail.
    if (change.status === "applying" && change.operation !== "delete" && !isLineageAttachment(change)) {
      if (isAssetCreation(change)) this.#deps.creations.validateApprovalSnapshot(entry, change);
      else this.#core.validateDocument(change.document.type, change.apply?.after);
    }
  }

  verifyKnowledgeChanges(ids: readonly string[], submission?: SubmissionCheck) {
    requireChangeIds(ids);
    return this.#verify(ids, submission);
  }

  reviewKnowledgeChanges(ids: readonly string[]) {
    requireChangeIds(ids);
    const failure = (id: string, error: unknown) => {
      const { status, diagnostics } = readFailure(error);
      return { id, read: status, change: undefined, diagnostics: diagnostics ?? [] };
    };
    // Review recorded decisions only. Live approval plans belong to the single-change detail.
    let index: DiscoveryIndex;
    try {
      index = publicationSnapshot(this.#core).get("change")!;
    } catch (error) {
      return ids.map(id => failure(id, error));
    }
    return ids.map(id => {
      try {
        const { entry, unsettled } = this.#batchChange(id, index);
        return { id, read: "ok" as const, change: asChange(entry), diagnostics: unsettled };
      } catch (error) {
        return failure(id, error);
      }
    });
  }

  verifySessionChanges(sessions: ReadonlySet<string>, ids: readonly string[]) {
    return this.#verify(ids, undefined, sessions);
  }

  #batchChange(id: string, index: DiscoveryIndex) {
    const result = this.#discoveryEntry("change", id, index);
    const record = asChange(result.entry);
    if (isAssetCreation(record) && record.status === "applied") this.#deps.creations.validateApprovalSnapshot(result.entry, record);
    this.#validateApplyingSnapshot(result.entry, record);
    return result;
  }

  #verify(ids: readonly string[], submission?: SubmissionCheck, sessions?: ReadonlySet<string>) {
    return verifyPublications(this.#core, ids, submission, (kind, id, index) =>
      (kind === "change" ? this.#batchChange(id, index) : this.#discoveryEntry(kind, id, index)).entry, sessions);
  }

  getKnowledgeChange(id: string) {
    requireKnowledgeId(id);
    const baseline = this.#core.proposalBaseline();
    const { entry, unsettled } = this.#discoveryEntry("change", id, this.#discoveryCatalog("change", baseline));
    const change = asChange(entry);
    this.#validateApplyingSnapshot(entry, change);
    let candidate = changeCandidate(change);
    let diagnostics: readonly CatalogDiagnostic[] = [];
    try {
      if (isAssetUpdateProposal(change) && change.status === "pending") {
        const plan = this.#deps.updates.assetUpdatePlan(entry, change, undefined, undefined, baseline);
        candidate = plan.candidate ?? candidate;
        diagnostics = plan.diagnostics;
      } else if (isDeletionProposal(change) && change.status === "pending") {
        this.#deps.maintenance.checkDeletion(change, baseline);
      } else if (isAssetImport(change)) {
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

  #scanDiscovery(discovery: KnowledgeKind, baseline?: CatalogBaseline) {
    const entries = new Map<KnowledgeKind, readonly CatalogEntry[]>();
    const indexes = new Map<KnowledgeKind, DiscoveryIndex>();
    const { diagnostics } = inspectCatalog(this.#core.root, this.#core.bundle, {
      discovery, baseline, onScan: (type, found, byId) => {
        entries.set(type, found);
        indexes.set(type, { byId, diagnostics: [] });
      },
    });
    for (const item of diagnostics) {
      if (item.kind !== "catalog") indexes.get(item.kind)?.diagnostics.push(item);
    }
    const names = new KnowledgeNames(type => entries.get(type) ?? []);
    return { entries, indexes, diagnostics, names };
  }

  resolveKnowledgeId(kind: ChangeDocumentType, value: string) {
    return new KnowledgeNames(type => this.#core.read(type).entries).resolve(kind, value, "/document_id");
  }

  #discoveryCatalog(kind: KnowledgeKind, baseline?: CatalogBaseline, bindings = false) {
    const { entries, indexes, diagnostics, names } = this.#scanDiscovery(bindings ? "asset" : kind, baseline);
    const byId = indexes.get(kind)?.byId ?? new Map<string, CatalogEntry[]>();
    return { entries, byId, names, diagnostics: diagnostics.filter((item) => item.kind === "catalog" || item.kind === kind ||
      ("code" in item && item.code === "CATALOG_READ_DIRECTORY") ||
      (bindings && (item.kind === "asset" || item.kind === "field"))) };
  }

  #publishedKnowledgeSearch(kind: ChangeDocumentType) {
    const hasBindings = kind === "asset" || kind === "field";
    const { entries, diagnostics } = this.#discoveryCatalog(kind, undefined, hasBindings);
    if (diagnostics.length) throw new KnowledgeStorageError(readDiagnostics(diagnostics));
    const of = (type: KnowledgeKind) => (entries.get(type) ?? []).filter(({ schemaValid }) => schemaValid);
    return createKnowledgeSearch(kind, of(kind), hasBindings ? of("asset") : [], kind === "asset" ? of("field") : []);
  }

  #discoveryEntry(kind: KnowledgeKind, id: string,
    { byId, diagnostics }: DiscoveryIndex = this.#discoveryCatalog(kind)) {
    const matches = byId.get(id) ?? [];
    const sources = new Set(matches.map(({ source }) => source));
    const issues = diagnostics.filter(({ source }) => {
      if (sources.has(source) || source === this.#core.directory(kind) || source === this.#core.root) return true;
      // The scanner accepts YAML extensions of either case. Keep the ID case-sensitive.
      const { name } = parsePath(source);
      return kind === "asset" ? ["table", "view"].some(type => name === assetFileName(type, id, "")) : name === id;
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
    return record.workflow === "document-maintenance" || isAssetEdit(record) || isKnowledgeEdit(record) ||
      (isAssetImport(record) && record.status === "applied" && record.apply?.metrics_after?.length) ? record : undefined;
  }

  listDocumentHistory(kind: ChangeDocumentType, id: string): ChangeRecord[] {
    const entries = this.#core.read("change").entries;
    const edges = validHistoryEdges(entries);
    const deletions = validHistoryDeletions(entries, this.#core.bundle);
    return entries.map(asChange).filter((record) => {
      if (!isWorkbenchChange(record)) return false;
      if (record.status === "applied" && isAssetImport(record)) {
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
      if (record.operation === "delete" && record.status !== "rejected") return record.document.id === id;
      if (isMaintenanceRecord(record) && record.status === "applying") {
        return record.document.id === id || record.apply.before.id === id;
      }
      const deleted = findHistoryDeletion(edges, deletions, record);
      return deleted ? deleted.document.id === id : recordBelongsToDocument(edges, record, id);
    });
  }
}

function isUnsettled(item: CatalogDiagnostic) {
  return item.kind === "change" && "code" in item && item.code === "CHANGE_NOT_SETTLED";
}
