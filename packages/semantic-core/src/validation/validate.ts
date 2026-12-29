import type { ErrorObject, ValidateFunction } from "ajv";
import type { ValidateResponse, ValidationError } from "../api-types.ts";
import type { ChangeRecord } from "../changes/types.ts";
import { isPlainObject } from "../document.ts";
import { METRIC_TREE_DEPTH } from "../metrics/metric.ts";
import type { SchemaBundle } from "./types.ts";

function normalizeError(error: ErrorObject): ValidationError {
  return {
    keyword: error.keyword,
    instancePath: error.instancePath,
    schemaPath: error.schemaPath,
    message: error.message ?? "",
    params: (error.params ?? {}) as Record<string, unknown>,
  };
}

function run(validate: ValidateFunction, data: unknown): ValidateResponse {
  if (validate(data)) {
    return { ok: true, errors: [] };
  }
  return {
    ok: false,
    errors: (validate.errors ?? []).map(normalizeError),
  };
}

export function validateDocument(
  bundle: SchemaBundle,
  data: unknown,
): ValidateResponse {
  return run(bundle.validate, data);
}

export function validateFieldDocument(
  bundle: SchemaBundle,
  data: unknown,
): ValidateResponse {
  return run(bundle.validateField, data);
}

export function validateDomainDocument(
  bundle: SchemaBundle,
  data: unknown,
): ValidateResponse {
  return run(bundle.validateDomain, data);
}

export function validateChangeDocument(
  bundle: SchemaBundle,
  data: unknown,
): ValidateResponse {
  const result = run(bundle.validateChange, data);
  if (!result.ok) return result;
  // JSON Schema checks cell types, but cannot compare the dimensions with sibling values.
  for (const [index, { query }] of ((data as ChangeRecord).evidence ?? []).entries()) {
    if (!query || !("rows" in query)) continue;
    if (query.rows.length !== query.returned_rows || query.rows.some(row => row.length !== query.columns.length)) {
      return { ok: false, errors: [{
        keyword: "queryDimensions", instancePath: "/evidence/" + index + "/query/rows",
        message: "查询结果行数或列宽与 returned_rows、columns 不一致。", params: {},
      }] };
    }
  }
  return result;
}

export function validateMetricDocument(
  bundle: SchemaBundle,
  data: unknown,
): ValidateResponse {
  return runMetric(bundle.validateMetric, data);
}

function findExcessDepth(root: unknown, rootPath: string, childKey: "operands" | "conditions" | "formula"): string | undefined {
  const pending = [{ node: root, path: rootPath, depth: 1 }];
  const seenDepth = new WeakMap<object, number>();
  while (pending.length > 0) {
    const { node, path, depth } = pending.pop()!;
    if (!isPlainObject(node)) continue;
    if (depth <= (seenDepth.get(node) ?? 0)) continue;
    seenDepth.set(node, depth);
    if (childKey === "formula") {
      if (depth > METRIC_TREE_DEPTH) return path;
      if ("left" in node || "right" in node) {
        pending.push(
          { node: node.right, path: `${path}/right`, depth: depth + 1 },
          { node: node.left, path: `${path}/left`, depth: depth + 1 },
        );
      }
      continue;
    }
    const children = node[childKey];
    if (!Array.isArray(children)) continue;
    if (depth > METRIC_TREE_DEPTH) return path;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      pending.push({ node: children[index], path: `${path}/${childKey}/${index}`, depth: depth + 1 });
    }
  }
}

function runMetric(validate: ValidateFunction, data: unknown): ValidateResponse {
  if (isPlainObject(data)) {
    const expression = isPlainObject(data.calculation) ? data.calculation.expression : undefined;
    const path = findExcessDepth(expression, "/calculation/expression", "operands") ??
      findExcessDepth(data.where, "/where", "conditions") ??
      findExcessDepth(data.formula, "/formula", "formula");
    if (path) {
      return {
        ok: false,
        errors: [{
          keyword: "maxDepth",
          instancePath: path,
          message: `Metric trees support up to ${METRIC_TREE_DEPTH} levels`,
          params: { limit: METRIC_TREE_DEPTH },
        }],
      };
    }
  }
  return run(validate, data);
}
