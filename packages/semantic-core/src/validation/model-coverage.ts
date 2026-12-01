import { join } from "node:path";
import { loadModelManifest, loadFieldModelManifest } from "../model-manifest.ts";
import { getSchemaBundle } from "./load-schema.ts";
import type {
  Coverage,
  FieldMetadata,
  FieldModelResponse,
  FieldType,
  ModelGroup,
} from "../api-types.ts";
import { isPlainObject as isObject } from "../document.ts";
import type {
  FieldModelManifest,
  ModelManifest,
} from "../model-manifest.ts";
import type { SchemaBundle } from "./types.ts";

type SchemaObject = Record<string, unknown>;
type BundleSchemas = Pick<
  SchemaBundle,
  "assetSchema" | "fieldSchema" | "commonSchema"
>;

export interface SchemaPathInfo {
  path: string;
  schema: SchemaObject;
  required: boolean;
  dynamic: boolean;
  propertyNamePattern?: string;
  propertyNameEnum?: unknown[];
}

export interface ModelCoverage {
  groups: ModelGroup[];
  coverage: Coverage;
}

function documentForUri(
  uri: string,
  base: SchemaObject,
  schemas: BundleSchemas,
): SchemaObject | undefined {
  if (uri === "") {
    return base;
  }
  if (uri === schemas.assetSchema.$id) {
    return schemas.assetSchema;
  }
  if (uri === schemas.fieldSchema.$id) {
    return schemas.fieldSchema;
  }
  if (uri === schemas.commonSchema.$id) {
    return schemas.commonSchema;
  }
  return undefined;
}

function resolvePointer(
  document: SchemaObject,
  pointer: string,
): SchemaObject | undefined {
  if (!pointer) {
    return document;
  }

  let current: unknown = document;
  for (const rawSegment of pointer.split("/").filter(Boolean)) {
    const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObject(current)) {
      return undefined;
    }
    current = current[segment];
  }
  return isObject(current) ? current : undefined;
}

interface ResolvedSchema {
  schema: SchemaObject;
  /** Document root that local `#/...` refs inside this schema refer to. */
  base: SchemaObject;
}

function resolveSchema(
  input: unknown,
  base: SchemaObject,
  schemas: BundleSchemas,
): ResolvedSchema | undefined {
  let current: unknown = input;
  let currentBase = base;

  for (let depth = 0; depth < 10; depth += 1) {
    if (!isObject(current)) {
      return undefined;
    }
    if (typeof current.$ref !== "string") {
      return { schema: current, base: currentBase };
    }

    const ref = current.$ref;
    const hashIndex = ref.indexOf("#");
    const uri = hashIndex === -1 ? ref : ref.slice(0, hashIndex);
    const pointer = hashIndex === -1 ? "" : ref.slice(hashIndex + 1);
    const nextBase = documentForUri(uri, currentBase, schemas);
    if (!nextBase) {
      return undefined;
    }
    current = resolvePointer(nextBase, pointer);
    currentBase = nextBase;
  }
  return undefined;
}

function readPropertyNamePattern(schema: SchemaObject): string | undefined {
  const propertyNames = schema.propertyNames;
  if (isObject(propertyNames) && typeof propertyNames.pattern === "string") {
    return propertyNames.pattern;
  }
  return undefined;
}

function readPropertyNameEnum(schema: SchemaObject): unknown[] | undefined {
  const propertyNames = schema.propertyNames;
  if (isObject(propertyNames) && Array.isArray(propertyNames.enum)) {
    return [...propertyNames.enum];
  }
  return undefined;
}

function walk(
  input: unknown,
  base: SchemaObject,
  prefix: string,
  out: Map<string, SchemaPathInfo>,
  schemas: BundleSchemas,
  depth: number,
): void {
  if (depth > 24) {
    return;
  }
  const resolved = resolveSchema(input, base, schemas);
  if (!resolved) {
    return;
  }
  const { schema, base: schemaBase } = resolved;

  if (isObject(schema.items)) {
    walk(schema.items, schemaBase, `${prefix}[]`, out, schemas, depth + 1);
  }

  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((value): value is string => typeof value === "string")
      : [],
  );

  if (isObject(schema.properties)) {
    for (const [key, child] of Object.entries(schema.properties)) {
      const path = prefix.length > 0 ? `${prefix}.${key}` : key;
      const childSchema = resolveSchema(child, schemaBase, schemas);
      if (!childSchema) {
        continue;
      }
      out.set(path, {
        path,
        schema: childSchema.schema,
        required: required.has(key),
        dynamic: false,
      });
      walk(child, schemaBase, path, out, schemas, depth + 1);
    }
  }

  if (isObject(schema.additionalProperties)) {
    const path = prefix.length > 0 ? `${prefix}.*` : "*";
    const valueSchema = resolveSchema(
      schema.additionalProperties,
      schemaBase,
      schemas,
    );
    if (!valueSchema) {
      return;
    }
    out.set(path, {
      path,
      schema: valueSchema.schema,
      required: false,
      dynamic: true,
      propertyNamePattern: readPropertyNamePattern(schema),
      propertyNameEnum: readPropertyNameEnum(schema),
    });
    walk(
      schema.additionalProperties,
      schemaBase,
      path,
      out,
      schemas,
      depth + 1,
    );
  }
}

/**
 * Collect every addressable property path from the asset schema.
 *
 * Array element fields use `path[].field`; dynamic key maps use `path.*`.
 * Conditional (`allOf`/`if`/`then`) and composition keywords are ignored on
 * purpose: they constrain existing properties rather than adding new paths.
 */
function collectPathsForSchema(
  rootSchema: SchemaObject,
  schemas: BundleSchemas,
): Map<string, SchemaPathInfo> {
  const paths = new Map<string, SchemaPathInfo>();
  walk(rootSchema, rootSchema, "", paths, schemas, 0);
  return paths;
}

function collectSchemaPaths(
  schemas: BundleSchemas,
): Map<string, SchemaPathInfo> {
  return collectPathsForSchema(schemas.assetSchema, schemas);
}

function deriveType(schema: SchemaObject): FieldType {
  if (typeof schema.type === "string") {
    return schema.type;
  }
  if (
    Array.isArray(schema.type) &&
    schema.type.every((entry) => typeof entry === "string")
  ) {
    return schema.type as string[];
  }
  if (Object.hasOwn(schema, "const")) {
    return typeof schema.const;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return typeof schema.enum[0];
  }
  return "unknown";
}

function buildField(
  field: ModelManifest["groups"][number]["fields"][number],
  pathInfo: SchemaPathInfo | undefined,
): FieldMetadata {
  if (!pathInfo) {
    return {
      path: field.path,
      label: field.label,
      description: field.description,
      required: false,
      type: "unknown",
      stale: true,
    };
  }

  const metadata: FieldMetadata = {
    path: field.path,
    label: field.label,
    description: field.description,
    required: pathInfo.required,
    type: deriveType(pathInfo.schema),
  };

  const schema = pathInfo.schema;
  if (Array.isArray(schema.enum)) {
    metadata.enum = [...schema.enum];
  }
  if (typeof schema.pattern === "string") {
    metadata.pattern = schema.pattern;
  }
  if (typeof schema.format === "string") {
    metadata.format = schema.format;
  }
  if (Object.hasOwn(schema, "const")) {
    metadata.const = schema.const;
  }
  if (pathInfo.dynamic) {
    metadata.dynamic = true;
  }
  const propertyNamePattern =
    pathInfo.propertyNamePattern ?? readPropertyNamePattern(schema);
  if (propertyNamePattern) {
    metadata.propertyNamePattern = propertyNamePattern;
  }
  const propertyNameEnum =
    pathInfo.propertyNameEnum ?? readPropertyNameEnum(schema);
  if (propertyNameEnum) {
    metadata.propertyNameEnum = propertyNameEnum;
  }

  return metadata;
}

function computeCoverage(
  schemaPaths: Map<string, SchemaPathInfo>,
  manifest: ModelManifest,
): ModelCoverage {
  const manifestPaths = new Set<string>();
  const groups: ModelGroup[] = manifest.groups.map((group) => ({
    id: group.id,
    label: group.label,
    label_en: group.label_en,
    description: group.description,
    fields: group.fields.map((field) => {
      manifestPaths.add(field.path);
      return buildField(field, schemaPaths.get(field.path));
    }),
  }));

  const unmapped: string[] = [];
  let mapped = 0;
  for (const path of schemaPaths.keys()) {
    if (manifestPaths.has(path)) {
      mapped += 1;
    } else {
      unmapped.push(path);
    }
  }

  const stale = [...manifestPaths].filter((path) => !schemaPaths.has(path));

  return {
    groups,
    coverage: {
      mapped,
      total: schemaPaths.size,
      unmapped: unmapped.sort(),
      stale: stale.sort(),
    },
  };
}

export function computeModelCoverage(
  bundle: BundleSchemas,
  manifest: ModelManifest,
): ModelCoverage {
  return computeCoverage(collectSchemaPaths(bundle), manifest);
}

export function computeFieldModelCoverage(
  bundle: BundleSchemas,
  manifest: FieldModelManifest,
): ModelCoverage {
  return computeCoverage(
    collectPathsForSchema(bundle.fieldSchema, bundle),
    manifest,
  );
}

export function buildFieldModelResponse(
  bundle: SchemaBundle,
  manifest: FieldModelManifest,
): FieldModelResponse {
  const { groups, coverage } = computeFieldModelCoverage(bundle, manifest);
  return {
    schemaVersion: bundle.schemaVersion,
    groups,
    coverage,
    semanticTypes: manifest.semantic_types.map((entry) => ({
      id: entry.id,
      label: entry.label,
      description: entry.description,
      examples: entry.examples,
      data_type_hints: entry.data_type_hints,
    })),
  };
}

export function loadKnowledgeModels(bundle = getSchemaBundle()) {
  const assetManifest = loadModelManifest(join(bundle.schemaDir, "model.json"));
  const fieldManifest = loadFieldModelManifest(join(bundle.schemaDir, "field-model.json"));
  return {
    asset: {
      schemaVersion: bundle.schemaVersion,
      ...computeModelCoverage(bundle, assetManifest),
    },
    field: buildFieldModelResponse(bundle, fieldManifest),
  };
}
