import type { MetricCalculation, MetricFilterGroup } from "./metrics/metric.ts";

export type ExampleKind = "valid" | "invalid";

export type ValidationReceivedType =
  | "missing"
  | "null"
  | "array"
  | "string"
  | "number"
  | "boolean"
  | "object"
  | "function"
  | "symbol"
  | "bigint";

export interface ValidationError {
  keyword: string;
  instancePath: string;
  schemaPath?: string;
  message: string;
  params: Record<string, unknown>;
  /** JSON Pointer of the offending value (same as instancePath for most errors). */
  path?: string;
  /** Human-readable expected type or constraint. */
  expected?: string;
  /** Bounded representation of the value actually received. */
  received?: string;
  /** JavaScript type of the received value (`missing` when required). */
  receivedType?: ValidationReceivedType;
  /** Minimal valid example for this path. */
  example?: unknown;
}

export interface YamlError {
  line: number;
  column: number;
  message: string;
}

export interface ValidateResponse {
  ok: boolean;
  errors: ValidationError[];
}

export type FieldType = string | string[];

export interface FieldMetadata {
  path: string;
  label: string;
  description: string;
  required: boolean;
  type: FieldType;
  enum?: unknown[];
  pattern?: string;
  format?: string;
  const?: unknown;
  /** True for wildcard paths such as `a.*`. */
  dynamic?: boolean;
  /** `propertyNames.pattern` from the JSON Schema, when present. */
  propertyNamePattern?: string;
  /** `propertyNames.enum` from the JSON Schema, when present. */
  propertyNameEnum?: unknown[];
  /** True when the manifest lists a path the schema no longer defines. */
  stale?: boolean;
}

export interface ModelGroup {
  id: string;
  label: string;
  label_en: string;
  description: string;
  fields: FieldMetadata[];
}

export interface Coverage {
  mapped: number;
  total: number;
  unmapped: string[];
  stale: string[];
}

export interface FieldModelResponse {
  schemaVersion: string;
  groups: ModelGroup[];
  semanticTypes: SemanticTypeMetadata[];
  coverage: Coverage;
}

export interface SemanticTypeMetadata {
  id: string;
  label: string;
  description: string;
  examples: string[];
  data_type_hints: string[];
}

export type AssetDocument = Record<string, unknown>;

export interface CatalogError {
  code: string;
  path: string;
  message: string;
  relatedId?: string;
  relatedName?: string;
}

export type FieldDocument = Record<string, unknown>;

export type MetricStatus = "ready" | "needs_definition" | "invalid";

export interface MetricDependencyEdge {
  from_metric_id: string;
  to_metric_id: string;
  kind: "parent" | "formula_input";
  paths: string[];
}

export interface MetricEffectiveFilter {
  metric_id: string;
  where: MetricFilterGroup;
}

export interface MetricEffectiveDefinition {
  atomic_metric_id: string;
  effective_calculation: MetricCalculation;
  effective_where: MetricEffectiveFilter[];
}

export type DomainDocument = Record<string, unknown>;
