import { isPlainObject } from "../document.ts";
import type { SchemaBundle } from "./types.ts";

export type JsonObject = Record<string, unknown>;

const COMMON_PREFIX = "https://myceloom.local/schema/common.schema.json#";
const ASSET_PREFIX = "https://myceloom.local/schema/data-asset.schema.json#";
const FIELD_PREFIX = "https://myceloom.local/schema/field.schema.json#";

export interface ResolvedSchema {
  schema: JsonObject;
  /** Owning schema root; relative `#/...` refs inside resolve against it. */
  root: JsonObject;
}

/** Alias of the shared document predicate; kept for existing imports. */
export const isObject = isPlainObject;

function decodePointerSegment(segment: string): string {
  return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

export function getByPointer(root: unknown, pointer: string): unknown {
  if (!pointer) {
    return root;
  }
  let current: unknown = root;
  for (const raw of pointer.split("/")) {
    if (!raw) {
      continue;
    }
    const key = decodePointerSegment(raw);
    if (Array.isArray(current)) {
      const index = Number(key);
      if (!Number.isInteger(index)) {
        return undefined;
      }
      current = current[index];
    } else if (isObject(current)) {
      current = current[key];
    } else {
      return undefined;
    }
    if (current === undefined) {
      return undefined;
    }
  }
  return current;
}

function resolveRef(
  ref: string,
  root: JsonObject,
  bundle: SchemaBundle,
): { target: unknown; root: JsonObject } | undefined {
  if (ref.startsWith("#/")) {
    return { target: getByPointer(root, ref.slice(2)), root };
  }
  if (ref.startsWith(COMMON_PREFIX)) {
    return {
      target: getByPointer(
        bundle.commonSchema,
        ref.slice(COMMON_PREFIX.length),
      ),
      root: bundle.commonSchema,
    };
  }
  if (ref.startsWith(ASSET_PREFIX)) {
    return {
      target: getByPointer(bundle.assetSchema, ref.slice(ASSET_PREFIX.length)),
      root: bundle.assetSchema,
    };
  }
  if (ref.startsWith(FIELD_PREFIX)) {
    return {
      target: getByPointer(bundle.fieldSchema, ref.slice(FIELD_PREFIX.length)),
      root: bundle.fieldSchema,
    };
  }
  return undefined;
}

export function resolveSchema(
  node: unknown,
  root: JsonObject,
  bundle: SchemaBundle,
  depth = 0,
): ResolvedSchema | undefined {
  if (depth > 20) {
    return isObject(node) ? { schema: node, root } : undefined;
  }
  if (isObject(node) && typeof node.$ref === "string") {
    const resolved = resolveRef(node.$ref, root, bundle);
    if (!resolved) {
      return undefined;
    }
    return resolveSchema(resolved.target, resolved.root, bundle, depth + 1);
  }
  return isObject(node) ? { schema: node, root } : undefined;
}

export function schemaTypes(schema: JsonObject): string[] {
  if (typeof schema.type === "string") {
    return [schema.type];
  }
  if (Array.isArray(schema.type)) {
    return schema.type.filter(
      (value): value is string => typeof value === "string",
    );
  }
  if (isObject(schema.properties)) {
    return ["object"];
  }
  if (schema.items !== undefined) {
    return ["array"];
  }
  return [];
}

export function schemaAtPath(
  root: JsonObject,
  pointer: string,
  bundle: SchemaBundle,
): ResolvedSchema | undefined {
  let current = resolveSchema(root, root, bundle);
  for (const segment of pointer.split("/").filter(Boolean)) {
    const raw = decodePointerSegment(segment);
    if (!current) {
      return undefined;
    }
    const { schema, root: owningRoot } = current;
    const properties = isObject(schema.properties)
      ? schema.properties
      : undefined;
    if (properties && raw in properties) {
      current = resolveSchema(properties[raw], owningRoot, bundle);
      continue;
    }
    if (schemaTypes(schema).includes("array") && /^\d+$/.test(raw)) {
      current = resolveSchema(schema.items, owningRoot, bundle);
      continue;
    }
    if (isObject(schema.additionalProperties)) {
      current = resolveSchema(schema.additionalProperties, owningRoot, bundle);
      continue;
    }
    return undefined;
  }
  return current;
}

export function describeType(
  resolved: ResolvedSchema | undefined,
  bundle: SchemaBundle,
): string | undefined {
  if (!resolved) {
    return undefined;
  }
  const { schema, root } = resolved;
  if (schema.const !== undefined) {
    return `const ${JSON.stringify(schema.const)}`;
  }
  if (Array.isArray(schema.enum)) {
    return `enum<${schema.enum.map(String).join("|")}>`;
  }
  const types = schemaTypes(schema);
  if (types.length === 0) {
    return undefined;
  }
  return types
    .map((type) => {
      if (type === "array") {
        const items = resolveSchema(schema.items, root, bundle);
        const itemType = items ? describeType(items, bundle) : undefined;
        return `array<${itemType ?? "unknown"}>`;
      }
      return type;
    })
    .join(" | ");
}
