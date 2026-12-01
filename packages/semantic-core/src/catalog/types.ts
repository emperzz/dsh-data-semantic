
import type { CatalogError } from "../api-types.ts";
import type { CandidateDiagnostic, KnowledgeKind } from "../validation/candidate.ts";

export interface CatalogRuleDiagnostic extends Omit<CatalogError, "path"> {
  kind: KnowledgeKind | "catalog";
  source: string;
  path?: string;
  line?: number;
  column?: number;
}

export type CatalogDiagnostic = CatalogRuleDiagnostic | CandidateDiagnostic;

export interface CatalogReport {
  ok: boolean;
  root: string;
  /** Matching YAML files encountered, including files with read or parse errors. */
  total: number;
  counts: Record<KnowledgeKind, number>;
  diagnostics: CatalogDiagnostic[];
}
