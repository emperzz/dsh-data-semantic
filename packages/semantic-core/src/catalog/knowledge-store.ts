import { mkdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  isAssetCreation,
  type AssetCreationInput,
  type AssetCreationRecord,
  type AssetCreationReviewInput,
} from "../changes/asset-creation.ts";
import {
  isAssetImport,
  type AssetImportInput, type AssetImportPreview, type AssetImportRecord,
} from "../changes/asset-import.ts";
import {
  isAssetUpdateProposal,
  type AssetEditInput, type AssetEditRecord, type AssetUpdateActor, type AssetUpdateApproval,
  type AssetUpdateInput, type AssetUpdatePreflight, type AssetUpdateRecord,
} from "../changes/asset-update.ts";
import {
  isMetricProposal,
  type MetricProposalInput,
  type MetricProposalRecord,
} from "../changes/metric-proposal.ts";
import {
  isKnowledgeProposal,
  type KnowledgeEditInput, type KnowledgeEditRecord, type KnowledgeObjectKind,
  type KnowledgeProposalInput, type KnowledgeProposalKind, type KnowledgeProposalRecord,
} from "../changes/knowledge-object.ts";
import type {
  LineageCandidates, LineageDetail, LineagePreview, LineageRecord,
} from "../changes/lineage-attachment.ts";
import type { AutoReviewPolicy, ProposalBatchResult } from "../changes/proposal-batch.ts";
import {
  isDeletionProposal, type MaintenanceInput, type MaintenancePreview, type MaintenanceRecord, type MaintenanceRequest,
} from "../changes/document-maintenance.ts";
import type { ChangeDocumentType, ChangeRecord, ChangeReview } from "../changes/types.ts";
import type { JsonObject } from "../document.ts";
import type { KnowledgeKind } from "../validation/candidate.ts";
import type { ContractQuery } from "../validation/knowledge-contract.ts";
import { getSchemaBundle } from "../validation/load-schema.ts";
import type { SchemaBundle } from "../validation/types.ts";
import type { FieldQuery } from "./knowledge-discovery.ts";
import type { BindingCheck, ReadSnapshot } from "./knowledge-references.ts";
import type { Expansion, ExpansionQuery, KnowledgePageQuery, KnowledgeView } from "./knowledge-page.ts";
import type { OpenChangeQuery } from "./open-changes.ts";
import { CatalogCore } from "./store-core.ts";
import { AssetCreationStore } from "./store-asset-creation.ts";
import { MetricProposalStore } from "./store-metric-proposal.ts";
import { KnowledgeObjectStore } from "./store-knowledge-object.ts";
import { AssetImportStore } from "./store-asset-import.ts";
import { AssetUpdateStore, type AssetUpdateReference } from "./store-asset-update.ts";
import { ProposalBatchStore, type BatchSubmission } from "./store-batch.ts";
import { LineageAttachmentStore } from "./store-lineage.ts";
import { MaintenanceStore } from "./store-maintenance.ts";
import { KnowledgeQueryStore } from "./store-query.ts";
import type { SubmissionCheck } from "./publication-verification.ts";
import {
  asChange, knowledgeKinds, proposalDiagnostics, requireDirectory, storageError, KnowledgeStorageError, type CandidateResolver, type ProposalContext,
} from "./store-shared.ts";

export { KnowledgeStorageError };

const automaticReviewer = "semantic-auto-review";

/** File-backed knowledge storage for domain services. */
export class KnowledgeStore {
  readonly #core: CatalogCore;
  readonly #creations: AssetCreationStore;
  readonly #metrics: MetricProposalStore;
  readonly #knowledge: KnowledgeObjectStore;
  readonly #imports: AssetImportStore;
  readonly #updates: AssetUpdateStore;
  readonly #batches: ProposalBatchStore;
  readonly #lineage: LineageAttachmentStore;
  readonly #maintenance: MaintenanceStore;
  readonly #queries: KnowledgeQueryStore;

  /** Canonical root bound once at startup and shared with evaluation workers. */
  get catalogRoot() { return this.#core.root; }

  constructor(catalogRoot: string, { bundle = getSchemaBundle(), openExisting = false }:
    { bundle?: SchemaBundle; openExisting?: boolean } = {}) {
    if (!catalogRoot.trim()) {
      throw storageError("catalog", catalogRoot, "STORAGE_ROOT", "An explicit catalog directory is required");
    }
    const root = resolve(catalogRoot);
    let resolved: string;
    try {
      if (!openExisting) mkdirSync(root, { recursive: true });
      resolved = realpathSync.native(root);
    } catch (error) {
      throw storageError("catalog", root, "STORAGE_ROOT", "Cannot initialize the catalog directory", error);
    }
    if (openExisting && resolved !== root) {
      throw storageError("catalog", root, "STORAGE_ROOT", "The bound catalog directory has changed");
    }
    this.#core = new CatalogCore(resolved, bundle);
    for (const kind of knowledgeKinds) {
      const directory = this.#core.directory(kind);
      try {
        if (!openExisting) mkdirSync(directory, { recursive: true });
      } catch (error) {
        throw storageError(kind, directory, "STORAGE_DIRECTORY", "Cannot initialize the resource directory", error);
      }
      requireDirectory(directory, kind);
    }
    this.#creations = new AssetCreationStore(this.#core, (submit) => this.#submitForAutomaticReview(submit));
    this.#metrics = new MetricProposalStore(this.#core, (submit) => this.#submitForAutomaticReview(submit));
    this.#knowledge = new KnowledgeObjectStore(this.#core, (submit) => this.#submitForAutomaticReview(submit));
    this.#imports = new AssetImportStore(this.#core, (submit) => this.#submitForAutomaticReview(submit));
    this.#updates = new AssetUpdateStore(this.#core, this.#creations, (submit) => this.#submitForAutomaticReview(submit));
    this.#maintenance = new MaintenanceStore(this.#core);
    this.#batches = new ProposalBatchStore(this.#core, {
      maintenance: this.#maintenance,
      creations: this.#creations, metrics: this.#metrics, knowledge: this.#knowledge, updates: this.#updates,
      reviewAutomatically: (record) => this.#reviewAutomatically(record),
    });
    this.#lineage = new LineageAttachmentStore(this.#core);
    this.#queries = new KnowledgeQueryStore(this.#core, {
      maintenance: this.#maintenance,
      creations: this.#creations, updates: this.#updates, imports: this.#imports, lineage: this.#lineage,
    });
  }

  list(kind: KnowledgeKind): JsonObject[] {
    return this.#queries.list(kind);
  }

  listDocumentsWithMetadata(kind: "asset" | KnowledgeObjectKind) {
    return this.#queries.listDocumentsWithMetadata(kind);
  }

  listMetricDocumentsWithMetadata() {
    return this.#queries.listMetricDocumentsWithMetadata();
  }

  listAssetBindings() {
    return this.#queries.listAssetBindings();
  }

  matchMetricDraft(scope: unknown, editingId?: string, assistant = false) {
    return this.#queries.matchMetricDraft(scope, editingId, assistant);
  }

  resolveKnowledgeId(kind: ChangeDocumentType, value: string) {
    return this.#queries.resolveKnowledgeId(kind, value);
  }

  getMetricStructure(id: string) {
    return this.#queries.getMetricStructure(id);
  }

  validateAssetDraft(assetId: string | undefined, after: unknown): void {
    this.#queries.validateAssetDraft(assetId, after);
  }

  get(kind: KnowledgeKind, id: string): JsonObject | undefined {
    return this.#queries.get(kind, id);
  }

  hasPublishedObject(kind: ChangeDocumentType, id: string): boolean {
    return this.#queries.hasPublishedObject(kind, id);
  }

  searchKnowledge(kind: ChangeDocumentType, query: string, limit = 20) {
    return this.#queries.searchKnowledge(kind, query, limit);
  }

  listKnowledge(kind: ChangeDocumentType, options: KnowledgePageQuery & { database?: string }) {
    return this.#queries.listKnowledge(kind, options);
  }

  expandKnowledge(kind: ChangeDocumentType, ids: readonly string[], expand: Expansion, options: ExpansionQuery, snapshot?: ReadSnapshot) {
    return this.#queries.expandKnowledge(kind, ids, expand, options, snapshot);
  }

  resolveKnowledgeFields(queries: readonly FieldQuery[]) {
    return this.#queries.resolveKnowledgeFields(queries);
  }

  // Capture lifecycle boundaries before reading definitions. Reuse this scan for settlement hints.
  beginKnowledgeRead(): ReadSnapshot {
    return { changes: this.#core.read("change").entries, originals: new WeakMap() };
  }

  getPublishedKnowledge(kind: ChangeDocumentType, id: string, view?: KnowledgeView, snapshot?: ReadSnapshot) {
    return this.#queries.getPublishedKnowledge(kind, id, view, snapshot);
  }

  getPublishedKnowledgeBatch(kind: ChangeDocumentType, ids: readonly string[], view?: KnowledgeView, snapshot?: ReadSnapshot) {
    return this.#queries.getPublishedKnowledgeBatch(kind, ids, view, snapshot);
  }

  getKnowledgeSchema(kind: ChangeDocumentType, query?: ContractQuery) {
    return this.#queries.getKnowledgeSchema(kind, query);
  }

  listKnowledgeHistory(kind: ChangeDocumentType, documentId: string, limit?: number, cursor?: string) {
    return this.#queries.listKnowledgeHistory(kind, documentId, limit, cursor);
  }

  listPendingChanges(options?: OpenChangeQuery) {
    return this.#queries.listPendingChanges(options);
  }

  verifyKnowledgeChanges(ids: readonly string[], submission?: SubmissionCheck) {
    return this.#queries.verifyKnowledgeChanges(ids, submission);
  }

  reviewKnowledgeChanges(ids: readonly string[]) {
    return this.#queries.reviewKnowledgeChanges(ids);
  }

  verifySessionChanges(sessions: ReadonlySet<string>, ids: readonly string[]) {
    return this.#queries.verifySessionChanges(sessions, ids);
  }

  getKnowledgeChange(id: string) {
    return this.#queries.getKnowledgeChange(id);
  }

  listWorkbenchChanges(): ChangeRecord[] {
    return this.#queries.listWorkbenchChanges();
  }

  getWorkbenchChangeDetail(id: string): ChangeRecord | undefined {
    return this.#queries.getWorkbenchChangeDetail(id);
  }

  listDocumentHistory(kind: ChangeDocumentType, id: string): ChangeRecord[] {
    return this.#queries.listDocumentHistory(kind, id);
  }

  previewMaintenance(request: MaintenanceRequest): MaintenancePreview {
    return this.#maintenance.previewMaintenance(request);
  }

  getMaintenance(id: string) {
    return this.#maintenance.getMaintenance(id);
  }

  reviewDeletion(id: string, review: AssetCreationReviewInput, outcome: "approved" | "rejected") {
    return this.#maintenance.reviewDeletion(id, review, outcome);
  }

  applyMaintenance(input: MaintenanceInput): MaintenanceRecord {
    return this.#maintenance.applyMaintenance(input);
  }

  resumeMaintenance(id: string): MaintenanceRecord {
    return this.#maintenance.resumeMaintenance(id);
  }

  getLineageCandidates(upstreamId: string): LineageCandidates {
    return this.#lineage.getLineageCandidates(upstreamId);
  }

  previewLineageAttachment(input: unknown): LineagePreview {
    return this.#lineage.previewLineageAttachment(input);
  }

  attachLineage(input: unknown, by: string): LineageRecord {
    return this.#lineage.attachLineage(input, by);
  }

  getLineageAttachment(id: string): LineageDetail | undefined {
    return this.#lineage.getLineageAttachment(id);
  }

  resumeLineageAttachment(id: string): LineageRecord {
    return this.#lineage.resumeLineageAttachment(id);
  }

  getAutoReviewPolicy(): AutoReviewPolicy {
    return this.#batches.getAutoReviewPolicy();
  }

  saveAutoReviewPolicy(scope: unknown, version: string | null, actor: AssetUpdateActor): AutoReviewPolicy {
    return this.#batches.saveAutoReviewPolicy(scope, version, actor);
  }

  submitProposalBatch(sessionId: string, requestId: string, entries: unknown[], evidenceChecks?: ProposalContext["evidenceChecks"],
    resolveCandidate?: CandidateResolver, scope?: BatchSubmission): ProposalBatchResult {
    return this.#batches.submitProposalBatch(sessionId, requestId, entries, evidenceChecks, resolveCandidate, scope);
  }

  validateKnowledgeProposalCandidate(input: JsonObject, includeCandidate = false, resolveRead?: CandidateResolver) {
    return this.#batches.validateKnowledgeProposalCandidate(input, includeCandidate, resolveRead);
  }

  validateKnowledgeProposalBatch(entries: unknown, includeCandidate = false, resolveRead?: CandidateResolver) {
    return this.#batches.validateKnowledgeProposalBatch(entries, includeCandidate, resolveRead);
  }

  listProposalBatches(): ProposalBatchResult[] {
    return this.#batches.listProposalBatches();
  }

  getProposalBatch(id: string): ProposalBatchResult | undefined {
    return this.#batches.getProposalBatch(id);
  }

  unmarkedUserSession(id: string, key: string) {
    return this.#batches.unmarkedUserSession(id, key);
  }

  retryProposalBatchItem(id: string, key: string, verifiedSession?: string): ProposalBatchResult {
    return this.#batches.retryProposalBatchItem(id, key, verifiedSession);
  }

  getAssetUpdate(id: string): AssetUpdateRecord | undefined {
    return this.#updates.getAssetUpdate(id);
  }

  submitAssetUpdate(input: AssetUpdateInput, owner?: { by: string; owner: true }): AssetUpdateRecord {
    return this.#updates.submitAssetUpdate(input, owner);
  }

  submitAssistantAssetUpdate(input: Omit<AssetUpdateInput, "proposer" | "replacementBase" | "assetId"> & { assetId?: string }, evidenceChecks?: ProposalContext["evidenceChecks"],
    reference?: AssetUpdateReference) {
    return this.#updates.submitAssistantAssetUpdate(input, evidenceChecks, reference);
  }

  preflightAssetUpdate(id: string, candidate?: unknown, draftBase?: unknown): AssetUpdatePreflight {
    return this.#updates.preflightAssetUpdate(id, candidate, draftBase);
  }

  approveAssetUpdate(id: string, review: AssetUpdateApproval): AssetUpdateRecord {
    return this.#updates.approveAssetUpdate(id, review);
  }

  rejectAssetUpdate(id: string, review: AssetCreationReviewInput): AssetUpdateRecord {
    return this.#updates.rejectAssetUpdate(id, review);
  }

  withdrawAssetUpdate(id: string, actor: AssetUpdateActor, note?: string): AssetUpdateRecord {
    return this.#updates.withdrawAssetUpdate(id, actor, note);
  }

  createAsset(input: Omit<AssetEditInput, "assetId" | "before">): AssetEditRecord {
    return this.#updates.createAsset(input);
  }

  editAsset(input: AssetEditInput): AssetEditRecord {
    return this.#updates.editAsset(input);
  }

  resumeAssetEdit(id: string): AssetEditRecord {
    return this.#updates.resumeAssetEdit(id);
  }

  submitAssetImport(input: AssetImportInput): AssetImportRecord {
    return this.#imports.submitAssetImport(input);
  }

  submitAssistantAssetImport(input: AssetImportInput, evidenceChecks?: ProposalContext["evidenceChecks"], check?: BindingCheck) {
    return this.#imports.submitAssistantAssetImport(input, evidenceChecks, check);
  }

  validateAssetImportCandidate(input: Pick<AssetImportInput, "asset" | "fields" | "metrics">, includeCandidate = false) {
    return this.#imports.validateAssetImportCandidate(input, includeCandidate);
  }

  getAssetImport(id: string): AssetImportPreview | undefined {
    return this.#imports.getAssetImport(id);
  }

  previewAssetImport(id: string, input: unknown): AssetImportPreview {
    return this.#imports.previewAssetImport(id, input);
  }

  reviewAssetImport(id: string, decision: "approve" | "reject",
    input: AssetCreationReviewInput & { confirmation?: string; candidate?: unknown }): AssetImportRecord {
    return this.#imports.reviewAssetImport(id, decision, input);
  }

  getKnowledgeProposal(kind: KnowledgeProposalKind, id: string): KnowledgeProposalRecord | undefined {
    return this.#knowledge.getKnowledgeProposal(kind, id);
  }

  submitKnowledgeProposal(input: KnowledgeProposalInput): KnowledgeProposalRecord {
    return this.#knowledge.submitKnowledgeProposal(input);
  }

  submitAssistantKnowledgeProposal(input: KnowledgeProposalInput, evidenceChecks?: ProposalContext["evidenceChecks"], check?: BindingCheck) {
    return this.#knowledge.submitAssistantKnowledgeProposal(input, evidenceChecks, check);
  }

  reviewKnowledgeProposal(kind: KnowledgeProposalKind, id: string, input: AssetCreationReviewInput,
    outcome: "approved" | "rejected"): KnowledgeProposalRecord {
    return this.#knowledge.reviewKnowledgeProposal(kind, id, input, outcome);
  }

  validateKnowledgeDraft(kind: KnowledgeObjectKind, documentId: string, after: unknown, before?: unknown): void {
    this.#knowledge.validateKnowledgeDraft(kind, documentId, after, before);
  }

  editKnowledgeObject(input: KnowledgeEditInput): KnowledgeEditRecord {
    return this.#knowledge.editKnowledgeObject(input);
  }

  resumeKnowledgeEdit(kind: KnowledgeObjectKind, id: string): KnowledgeEditRecord {
    return this.#knowledge.resumeKnowledgeEdit(kind, id);
  }

  getMetricProposal(id: string): MetricProposalRecord | undefined {
    return this.#metrics.getMetricProposal(id);
  }

  submitMetricProposal(input: MetricProposalInput): MetricProposalRecord {
    return this.#metrics.submitMetricProposal(input);
  }

  submitAssistantMetricProposal(input: MetricProposalInput, evidenceChecks?: ProposalContext["evidenceChecks"], check?: BindingCheck) {
    return this.#metrics.submitAssistantMetricProposal(input, evidenceChecks, check);
  }

  approveMetricProposal(id: string, review: AssetCreationReviewInput): MetricProposalRecord {
    return this.#metrics.approveMetricProposal(id, review);
  }

  rejectMetricProposal(id: string, review: AssetCreationReviewInput): MetricProposalRecord {
    return this.#metrics.rejectMetricProposal(id, review);
  }

  getAssetCreation(id: string): AssetCreationRecord | undefined {
    return this.#creations.getAssetCreation(id);
  }

  submitAssetCreation(input: AssetCreationInput): AssetCreationRecord {
    return this.#creations.submitAssetCreation(input);
  }

  submitAssistantAssetCreation(input: Omit<AssetCreationInput, "proposer">, evidenceChecks?: ProposalContext["evidenceChecks"], check?: BindingCheck) {
    return this.#creations.submitAssistantAssetCreation(input, evidenceChecks, check);
  }

  approveAssetCreation(id: string, review: AssetCreationReviewInput): AssetCreationRecord {
    return this.#creations.approveAssetCreation(id, review);
  }

  rejectAssetCreation(id: string, review: AssetCreationReviewInput): AssetCreationRecord {
    return this.#creations.rejectAssetCreation(id, review);
  }

  #submitForAutomaticReview<T extends ChangeRecord>(submit: (context: ProposalContext) => T) {
    return this.#core.withCatalogWrite(() => {
      const context = this.#core.proposalContext();
      const record = submit(context);
      const previous = context.changes.byId.get(record.id)?.[0];
      const bindings = context.bindings.length ? { bindings: context.bindings } : {};
      if (previous) return { record: asChange(previous) as T, diagnostics: [], ...bindings };
      const warnings = context.warnings.length ? { warnings: context.warnings } : {};
      try {
        // The tool compares this exact decision with a fresh post-commit catalog.
        return { record: this.#reviewAutomatically(record) as T, diagnostics: [], ...warnings, ...bindings };
      } catch (error) {
        // An interrupted review may already have written the intent or settled it.
        const entry = this.#core.read("change").byId.get(record.id)?.[0];
        if (!entry) throw storageError("change", this.#core.directory("change"), "STORAGE_NOT_FOUND", "无法读取已提交的提案。");
        return { record: asChange(entry) as T, diagnostics: proposalDiagnostics(error), ...warnings, ...bindings };
      }
    });
  }

  #reviewAutomatically(record: ChangeRecord): ChangeRecord {
    if (record.origin !== "agent" || record.status !== "pending") return record;
    const policy = this.#batches.getAutoReviewPolicy();
    if (!policy.enabled || !policy.version || !policy.configuredBy || !policy.configuredAt) return record;
    // The acceptance baseline predates the pending write and cannot authorize approval.
    const approval = this.#core.proposalContext();
    const pending = approval.changes.byId.get(record.id)?.[0];
    if (!pending || !isDeepStrictEqual(pending.document, record)) {
      throw storageError("change", this.#core.directory("change"), "AUTO_REVIEW_CONFLICT", "已提交的提案发生变化，无法自动审批。");
    }
    const entry = { ...pending, approval };
    const review: ChangeReview = {
      ...this.#core.reviewDecision({ by: automaticReviewer }, entry.source, "approved", undefined, approval.changes.entries),
      automatic: true,
      policy: { version: policy.version, configured_by: policy.configuredBy, configured_at: policy.configuredAt },
    };
    if (isAssetUpdateProposal(record)) {
      this.#updates.requirePendingAssetUpdate(entry, record);
      return this.#updates.applyAssetUpdatePlan(entry, record, this.#updates.assetUpdatePlan(entry, record), review);
    }
    if (isDeletionProposal(record)) return this.#maintenance.approveDeletion(entry, record, review);
    if (isAssetCreation(record)) return this.#creations.applyAssetCreation(entry, record, review);
    if (isAssetImport(record)) return this.#imports.approveAssetImport(entry, record, review);
    if (isMetricProposal(record)) return this.#metrics.applyMetricProposal(entry, record, review);
    if (isKnowledgeProposal(record)) return this.#knowledge.applyKnowledgeProposal(entry, record, review);
    return record;
  }
}
