import type { ValidateFunction } from "ajv";
import type {
  ExampleKind,
  ValidationError,
  YamlError,
} from "../api-types.ts";

export interface SchemaBundle {
  schemaDir: string;
  schemaVersion: string;
  metricSchemaVersion: string;
  assetSchema: Record<string, unknown>;
  fieldSchema: Record<string, unknown>;
  domainSchema: Record<string, unknown>;
  changeSchema: Record<string, unknown>;
  metricSchema: Record<string, unknown>;
  commonSchema: Record<string, unknown>;
  validate: ValidateFunction;
  validateField: ValidateFunction;
  validateDomain: ValidateFunction;
  validateChange: ValidateFunction;
  validateMetric: ValidateFunction;
}

export type ConformanceFailure =
  | "expected-pass"
  | "expected-fail"
  | "keyword-mismatch"
  | "yaml-error"
  | "missing-expectation";

export interface ConformanceFileResult {
  file: string;
  kind: ExampleKind;
  ok: boolean;
  expectedKeyword?: string;
  keywords: string[];
  errors: ValidationError[];
  yamlError?: YamlError;
  failure?: ConformanceFailure;
}

export interface ConformanceSuiteResult {
  valid: {
    total: number;
    passed: number;
  };
  invalid: {
    total: number;
    passed: number;
  };
  files: ConformanceFileResult[];
  /** Problems with the expectations.json <-> file mapping. */
  issues: string[];
}
