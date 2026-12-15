import { isPlainObject, type JsonObject } from "../document.ts";
import { parseJsonPointer } from "../model-path.ts";
import type { SchemaBundle } from "./types.ts";

const maxDepth = 20;
const arrayIndex = /^(0|[1-9][0-9]*)$/u;

export interface ResolvedSchema {
  schema: JsonObject;
  /** Owning schema root; relative `#/...` refs inside resolve against it. */
  root: JsonObject;
}

export function getByPointer(root: unknown, pointer: string): unknown {
  const segments = parseJsonPointer(pointer);
  if (!segments) return undefined;
  let current = root;
  for (const key of segments) {
    if (Array.isArray(current)) {
      if (!arrayIndex.test(key)) return undefined;
      current = current[Number(key)];
    } else if (isPlainObject(current) && Object.hasOwn(current, key)) {
      current = current[key];
    } else {
      return undefined;
    }
  }
  return current;
}

export function resolveSchema(
  node: unknown,
  root: JsonObject,
  bundle: Partial<SchemaBundle>,
): ResolvedSchema | undefined {
  for (let depth = 0; isPlainObject(node); depth++) {
    if (typeof node.$ref !== "string") return { schema: node, root };
    if (depth >= maxDepth) return undefined;
    const [uri, fragment = "", extra] = node.$ref.split("#");
    if (extra !== undefined) return undefined;
    if (uri) {
      const target = [bundle.commonSchema, bundle.assetSchema, bundle.fieldSchema, bundle.domainSchema,
        bundle.metricSchema, bundle.changeSchema].find(doc => doc?.$id === uri);
      if (!target) return undefined;
      root = target;
    }
    let pointer: string;
    try { pointer = decodeURIComponent(fragment); }
    catch { return undefined; }
    node = getByPointer(root, pointer);
  }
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
  if (isPlainObject(schema.properties)) {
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
  const segments = parseJsonPointer(pointer);
  if (!segments) return undefined;
  let current = resolveSchema(root, root, bundle);
  for (const raw of segments) {
    if (!current) {
      return undefined;
    }
    const { schema, root: owningRoot } = current;
    const properties = isPlainObject(schema.properties)
      ? schema.properties
      : undefined;
    if (properties && Object.hasOwn(properties, raw)) {
      current = resolveSchema(properties[raw], owningRoot, bundle);
      continue;
    }
    if (schemaTypes(schema).includes("array") && arrayIndex.test(raw)) {
      current = resolveSchema(schema.items, owningRoot, bundle);
      continue;
    }
    if (isPlainObject(schema.additionalProperties)) {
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
  depth = 0,
): string | undefined {
  if (!resolved || depth >= maxDepth) {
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
        const itemType = items ? describeType(items, bundle, depth + 1) : undefined;
        return `array<${itemType ?? "unknown"}>`;
      }
      return type;
    })
    .join(" | ");
}
