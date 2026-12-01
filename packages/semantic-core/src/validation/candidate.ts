import { enrichValidationErrors } from "./error-details.ts";
import { getSchemaBundle } from "./load-schema.ts";
import type { SchemaBundle } from "./types.ts";
import {
  validateChangeDocument,
  validateDocument,
  validateDomainDocument,
  validateFieldDocument,
  validateMetricDocument,
} from "./validate.ts";
import type { ValidationError } from "../api-types.ts";

const validators = {
  asset: validateDocument,
  field: validateFieldDocument,
  domain: validateDomainDocument,
  metric: validateMetricDocument,
  change: validateChangeDocument,
};

export type KnowledgeKind = keyof typeof validators;

export interface CandidateDiagnostic extends ValidationError {
  kind: KnowledgeKind;
  source: string;
  path: string;
}

export interface CandidateValidation {
  ok: boolean;
  diagnostics: CandidateDiagnostic[];
}

export function validateCandidate(
  kind: KnowledgeKind,
  document: unknown,
  { bundle = getSchemaBundle(), source = "candidate" }: { bundle?: SchemaBundle; source?: string } = {},
): CandidateValidation {
  const result = validators[kind](bundle, document);
  return {
    ok: result.ok,
    diagnostics: enrichValidationErrors(result.errors, document, kind, bundle).map((error) => ({
      ...error,
      kind,
      source,
      path: error.path || "/",
    })),
  };
}
