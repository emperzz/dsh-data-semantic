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
export type { ChangeRecord } from "./changes/types.ts";
