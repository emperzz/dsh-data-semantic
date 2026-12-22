export { loadSchemaBundle, SchemaLoadError } from "./validation/load-schema.ts";
export type { SchemaBundle } from "./validation/types.ts";
export { validateCandidate } from "./validation/candidate.ts";
export type { CandidateDiagnostic, CandidateValidation, KnowledgeKind } from "./validation/candidate.ts";
export {
  loadKnowledgeModels,
  computeModelCoverage,
  computeFieldModelCoverage,
} from "./validation/model-coverage.ts";
export { parseModelManifest, parseFieldModelManifest } from "./model-manifest.ts";
export type {
  AssetDocument,
  DomainDocument,
  FieldDocument,
  ValidationError,
} from "./api-types.ts";
export type { MetricDocument } from "./metrics/metric.ts";
export { validateCatalog } from "./catalog/validate-catalog.ts";
export { KnowledgeStore, KnowledgeStorageError } from "./catalog/knowledge-store.ts";
export type { CatalogDiagnostic, CatalogReport, CatalogRuleDiagnostic } from "./catalog/types.ts";
export { CHANGE_DOCUMENT_TYPES } from "./changes/types.ts";
export type { ChangeDocumentType, ChangeEvidence, ChangeRecord, ImportDependency } from "./changes/types.ts";
export { isAssetImport } from "./changes/asset-import.ts";
export type { AssetImportCandidate, AssetImportInput, AssetImportPreview, AssetImportRecord } from "./changes/asset-import.ts";
export type { LineageCandidates, LineageDetail, LineagePreview, LineageRecord, LineageRequest } from "./changes/lineage-attachment.ts";
export type { MaintenanceInput, MaintenancePreview, MaintenanceRecord, MaintenanceRequest } from "./changes/document-maintenance.ts";
export type { AssetCreationInput, AssetCreationRecord, AssetCreationReviewInput } from "./changes/asset-creation.ts";
export { assetUpdateCandidate } from "./changes/asset-update.ts";
export type {
  AssetEditInput, AssetEditRecord, AssetUpdateActor, AssetUpdateApproval, AssetUpdateDiagnostic,
  AssetUpdateInput, AssetUpdatePreflight, AssetUpdateRecord,
} from "./changes/asset-update.ts";
export { generateUlid } from "./changes/ulid.ts";
export { metricProposalCandidate } from "./changes/metric-proposal.ts";
export type { MetricProposalInput, MetricProposalRecord } from "./changes/metric-proposal.ts";
export { KNOWLEDGE_OBJECT_KINDS, knowledgeProposalCandidate } from "./changes/knowledge-object.ts";
export type { KnowledgeEditRecord, KnowledgeObjectKind, KnowledgeProposalKind, KnowledgeProposalRecord } from "./changes/knowledge-object.ts";
export { PROPOSAL_KEYS } from "./changes/keys.ts";
export type {
  AutoReviewPolicy, AutoReviewPolicyInput, ProposalBatchItem, ProposalBatchResult, ProposalBatchStatus, ProposalDiagnostic, ProposalWarning,
} from "./changes/proposal-batch.ts";
export { SQLiteSources, sqliteDiscoveryId, sqliteDiscoveryPath, type ValidatedPrediction } from './sqlite/sources.ts';
export { snapshotIdentity } from './sqlite/snapshot.ts';
export { publishText } from './fs/atomic-write.ts';
export { sqliteLimits, sqliteComparisonLimits, largeComparisonLimits, SQLiteSourceError } from './sqlite/types.ts';
export type {
  SQLiteSource, SQLiteDiscovery, SQLiteMetadata, SQLiteRelation, SQLiteResult, SQLiteValue, SQLiteComparisonStage,
} from './sqlite/types.ts';
