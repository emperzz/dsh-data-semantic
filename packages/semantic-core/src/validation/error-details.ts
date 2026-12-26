import type {
  ValidationError,
  ValidationReceivedType,
} from "../api-types.ts";
import { isPlainObject as isObject, type JsonObject } from "../document.ts";
import { formatJsonPointer } from "../model-path.ts";
import type { KnowledgeKind } from "./candidate.ts";
import type { SchemaBundle } from "./types.ts";
import {
  describeType,
  getByPointer,
  resolveSchema,
  schemaAtPath,
  schemaTypes,
  type ResolvedSchema,
} from "./schema-pointer.ts";

const PATH_EXAMPLES: Record<string, unknown> = {
  "/aliases": ["别名"],
  "/tags": ["tag"],
  "/usage_notes": ["本表使用说明"],
  "/enum_values": [{ value: "value", label: "标签" }],
  "/columns": [
    {
      field_id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      name: "column_name",
      data_type: "string",
    },
  ],
  "/upstream": [
    { asset_id: "database.table_name" },
    { locator: "database.table_name", note: "尚未建档的上游" },
  ],
  "/upstream/0": { asset_id: "database.table_name" },
  "/known_issues": [{ description: "问题描述", severity: "low" }],
  "/related_cards": ["01ARZ3NDEKTSV4RRFFQ69G5FAV"],
  "/body": "## 定义\n\n说明这个主题是什么。",
  "/summary": "一句话说明这个主题的用途与关键边界。",
};

function requiredFromComposition(schema: JsonObject): string[] | undefined {
  const branches = schema.oneOf ?? schema.anyOf;
  if (!Array.isArray(branches)) {
    return undefined;
  }
  for (const branch of branches) {
    if (
      isObject(branch) &&
      Array.isArray(branch.required) &&
      branch.required.length > 0
    ) {
      return branch.required.filter(
        (value): value is string => typeof value === "string",
      );
    }
  }
  return undefined;
}

function exampleFor(
  resolved: ResolvedSchema | undefined,
  pointer: string,
  bundle: SchemaBundle,
  depth = 0,
): unknown {
  if (!resolved || depth > 4) {
    return undefined;
  }
  const { schema, root } = resolved;
  const hint = PATH_EXAMPLES[pointer];
  if (hint !== undefined) {
    return hint;
  }
  if (schema.const !== undefined) {
    return schema.const;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum[0];
  }
  const types = schemaTypes(schema);
  if (types.includes("array")) {
    const items = resolveSchema(schema.items, root, bundle);
    const item = exampleFor(items, `${pointer}/0`, bundle, depth + 1);
    return item === undefined ? [] : [item];
  }
  if (types.includes("object")) {
    const properties = isObject(schema.properties)
      ? schema.properties
      : undefined;
    if (!properties) {
      return {};
    }
    // Schemas whose presence rules live in composition keywords (e.g. the
    // UpstreamRef asset_id/locator oneOf) have no top-level required; derive
    // the example from the first branch so the example itself satisfies the
    // composition instead of emitting a self-contradictory all-properties mix.
    // Merge the first composition branch's required keys into the example so
    // the example itself satisfies oneOf/anyOf (e.g. a Column needs a binding,
    // not just name/data_type which would itself fail the exactly-one rule).
    const baseRequired = Array.isArray(schema.required)
      ? schema.required.filter(
          (value): value is string => typeof value === "string",
        )
      : [];
    const compositionRequired = requiredFromComposition(schema) ?? [];
    const required = baseRequired.length > 0
      ? [...new Set([...baseRequired, ...compositionRequired])]
      : compositionRequired.length > 0
        ? compositionRequired
        : Object.keys(properties).slice(0, 3);
    const out: JsonObject = {};
    for (const key of required) {
      const property = resolveSchema(properties[key], root, bundle);
      const value = exampleFor(property, `${pointer}/${key}`, bundle, depth + 1);
      if (value !== undefined) {
        out[key] = value;
      }
    }
    return out;
  }
  if (types.includes("string")) {
    if (schema.format === "date") {
      return "2026-01-01";
    }
    if (typeof schema.pattern === "string" && schema.pattern.includes("{26}")) {
      return "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    }
    return "text";
  }
  if (types.includes("integer") || types.includes("number")) {
    return 1;
  }
  if (types.includes("boolean")) {
    return true;
  }
  if (types.includes("null")) {
    return null;
  }
  return undefined;
}

function typeOfValue(value: unknown): ValidationReceivedType {
  if (value === undefined) {
    return "missing";
  }
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  switch (typeof value) {
    case "string":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "bigint":
      return "bigint";
    case "symbol":
      return "symbol";
    case "function":
      return "function";
    default:
      return "object";
  }
}

function summarizeValue(value: unknown): string {
  if (value === undefined) {
    return "missing";
  }
  try {
    const serialized = JSON.stringify(value, (_key, entry) => {
      if (Array.isArray(entry)) {
        return entry.length > 3 ? [...entry.slice(0, 3), "..."] : entry;
      }
      if (isObject(entry)) {
        const keys = Object.keys(entry);
        if (keys.length <= 6) {
          return entry;
        }
        const limited: JsonObject = {};
        for (const key of keys.slice(0, 6)) {
          limited[key] = entry[key];
        }
        limited["..."] = "...";
        return limited;
      }
      return entry;
    });
    const text = serialized ?? String(value);
    return text.length > 200 ? `${text.slice(0, 197)}...` : text;
  } catch {
    return typeOfValue(value);
  }
}

function propertyPath(base: string, property: string): string {
  return base + formatJsonPointer([property]);
}

function forbiddenProperties(constraint: unknown, value: unknown): string[] {
  if (!isObject(constraint) || !isObject(value)) return [];
  const branches = Array.isArray(constraint.anyOf) ? constraint.anyOf : [constraint];
  // These negative constraints forbid the presence of the named properties.
  return branches.flatMap((branch) => {
    if (!isObject(branch) || !Object.keys(branch).every((key) => key === "type" || key === "required")) return [];
    const required = branch.required;
    if (!Array.isArray(required) || !required.every((key): key is string => typeof key === "string" && Object.hasOwn(value, key))) return [];
    return required;
  });
}

/**
 * Add model-facing repair hints to AJV errors: where the value sits, what the
 * schema expected, what was actually received, and a minimal valid example.
 * Only additive fields are set; existing AJV fields are preserved.
 */
export function enrichValidationErrors(
  errors: ValidationError[],
  document: unknown,
  type: KnowledgeKind,
  bundle: SchemaBundle,
): ValidationError[] {
  const root = {
    asset: bundle.assetSchema,
    field: bundle.fieldSchema,
    domain: bundle.domainSchema,
    change: bundle.changeSchema,
    metric: bundle.metricSchema,
  }[type];
  return errors.flatMap((error) => {
    if (error.keyword === "not" && error.schemaPath?.startsWith("#/")) {
      const properties = forbiddenProperties(
        getByPointer(root, error.schemaPath.slice(1)),
        getByPointer(document, error.instancePath),
      );
      if (properties.length > 0) {
        return properties.map((property) => ({
          ...error,
          path: propertyPath(error.instancePath, property),
          message: "Property " + property + " is forbidden by the schema in this context",
        }));
      }
    }
    const missingProperty =
      error.keyword === "required" &&
      typeof error.params.missingProperty === "string"
        ? error.params.missingProperty
        : undefined;
    const additionalProperty =
      error.keyword === "additionalProperties" &&
      typeof error.params.additionalProperty === "string"
        ? error.params.additionalProperty
        : undefined;
    const base = error.instancePath || "";
    const property = missingProperty ?? additionalProperty;
    const path = property === undefined ? base : propertyPath(base, property);
    const resolved = schemaAtPath(root, path, bundle);
    let expected =
      error.keyword === "additionalProperties"
        ? "additional property is not allowed"
        : error.keyword === "oneOf" && /^\/columns\/\d+$/.test(path)
          ? "恰好绑定一种：field_id 或 metric_id（二者互斥）"
          : describeType(resolved, bundle);
    const actual =
      error.keyword === "required"
        ? undefined
        : getByPointer(document, path);
    const received =
      error.keyword === "required" ? "missing" : summarizeValue(actual);
    const receivedType = typeOfValue(actual);
    if (error.schemaPath?.endsWith("#/$defs/ColumnName/pattern") && typeof resolved?.schema.description === "string") {
      return [{ ...error, path, received, receivedType, expected, message: `${received} 不符合列名约束。${resolved.schema.description}` }];
    }
    let example =
      error.keyword === "additionalProperties"
        ? undefined
        : exampleFor(resolved, path, bundle);

    if (error.keyword === "enum" && Array.isArray(error.params.allowedValues)) {
      const allowed = error.params.allowedValues;
      expected = "enum<" + allowed.map(String).join("|") + ">";
      example = allowed[0];
    } else if (error.keyword === "const" && Object.hasOwn(error.params, "allowedValue")) {
      expected = "const " + JSON.stringify(error.params.allowedValue);
      example = error.params.allowedValue;
    }

    return {
      ...error,
      path,
      ...(expected ? { expected } : {}),
      ...(received !== undefined ? { received } : {}),
      receivedType,
      ...(example !== undefined ? { example } : {}),
    };
  });
}
