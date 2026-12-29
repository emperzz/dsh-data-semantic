import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { ChangeDocumentType } from "../changes/types.ts";
import { isPlainObject, type JsonObject } from "../document.ts";
import { loadFieldModelManifest, loadModelManifest } from "../model-manifest.ts";
import { createModelPathResolver } from "../model-path.ts";
import { describeType, resolveSchema, schemaAtPath, type ResolvedSchema } from "./schema-pointer.ts";
import type { SchemaBundle } from "./types.ts";

export const knowledgeContractExamples = {
  asset: "examples/valid/minimal.table.yaml",
  field: "examples/field/valid/identifier.yaml",
  domain: "examples/domain/valid/minimal.yaml",
  metric: "examples/metric/valid/atomic-order-count.yaml",
} as const satisfies Record<ChangeDocumentType, string>;

export interface ContractQuery {
  view?: "summary" | "example" | "full";
  path?: string;
}

// Inline the modeling shape. Detailed limits and nested patterns remain available by path.
function shape(node: unknown, root: JsonObject, bundle: SchemaBundle): JsonObject {
  const resolved = resolveSchema(node, root, bundle);
  if (!resolved) throw new Error("Cannot resolve knowledge schema");
  const { schema, root: owner } = resolved;
  if (schema.items) {
    const item = resolveSchema(schema.items, owner, bundle);
    return { type: "array", items: item?.schema.items || item?.schema.properties
      ? shape(schema.items, owner, bundle) : describeType(item, bundle) };
  }
  if (!isPlainObject(schema.properties)) {
    const { description, ...constraints } = schema;
    return constraints;
  }
  const properties = Object.fromEntries(Object.entries(schema.properties).map(([key, child]) =>
    [key, describeType(resolveSchema(child, owner, bundle), bundle)]));
  return { type: schema.type, properties, ...(schema.required ? { required: schema.required } : {}),
    ...(schema.oneOf ? { oneOf: schema.oneOf } : {}) };
}

// Return just the definitions reachable from this property, once per reference.
function localDefinitions({ schema, root }: ResolvedSchema, bundle: SchemaBundle) {
  const definitions: JsonObject = {};
  function visit(node: unknown, owner: JsonObject) {
    if (!node || typeof node !== "object") return;
    if (isPlainObject(node) && typeof node.$ref === "string") {
      if (Object.hasOwn(definitions, node.$ref)) return;
      const target = resolveSchema(node, owner, bundle);
      if (!target) throw new Error(`Cannot resolve ${node.$ref}`);
      definitions[node.$ref] = target.schema;
      visit(target.schema, target.root);
    } else {
      for (const child of Object.values(node)) visit(child, owner);
    }
  }
  visit(schema, root);
  return definitions;
}

export function readKnowledgeContract(kind: ChangeDocumentType, bundle: SchemaBundle,
  { view, path }: ContractQuery = { view: "full" }) {
  const { schemaDir, assetSchema, fieldSchema, domainSchema, commonSchema, metricSchema } = bundle;
  const schema = { asset: assetSchema, field: fieldSchema, domain: domainSchema, metric: metricSchema }[kind];
  if (path !== undefined && view !== undefined) throw new RangeError("Use either path or view");
  const examples = () => [parse(readFileSync(join(schemaDir, knowledgeContractExamples[kind]), "utf8")) as unknown];
  if (view === "example") return { kind, view, examples: examples() };
  const model = kind === "asset" ? loadModelManifest(join(schemaDir, "model.json")) :
    kind === "field" ? loadFieldModelManifest(join(schemaDir, "field-model.json")) : undefined;
  if (view === "full") return { kind, schema, references: [commonSchema], ...(model ? { model } : {}), examples: examples() };
  if (path !== undefined) {
    const resolved = path && schemaAtPath(schema, path, bundle);
    if (!resolved) throw new RangeError("Unknown document path. For conditional properties read the parent (e.g. /where or /formula) or use view=full");
    const help = model && createModelPathResolver(model)(path)?.field.description;
    return { kind, path, schema: resolved.schema, definitions: localDefinitions(resolved, bundle), ...(help ? { help } : {}) };
  }
  const { required, additionalProperties, properties, allOf } = schema;
  if (!Array.isArray(required) || !isPlainObject(properties)) throw new Error("Invalid knowledge schema");
  const help = model?.groups.flatMap(group => group.fields).filter(field => required.includes(field.path));
  return {
    kind, view: "summary", id_optional_on_create: kind !== "asset",
    schema: { required, additionalProperties, ...(allOf ? { allOf } : {}),
      properties: Object.fromEntries(Object.entries(properties).map(([key, node]) => {
        const resolved = resolveSchema(node, schema, bundle);
        const detailed = required.includes(key) || key === "summary" || key === "grain_columns" ||
          key === "enum_values" || resolved?.schema.properties || resolved?.schema.enum;
        return [key, detailed ? shape(node, schema, bundle) : describeType(resolved, bundle)];
      })) },
    ...(help ? { help: Object.fromEntries(help.map(field => [field.path, field.description])) } : {}),
  };
}
