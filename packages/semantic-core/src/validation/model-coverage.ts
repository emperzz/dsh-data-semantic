import { join } from "node:path";
import { isPlainObject, type JsonObject } from "../document.ts";
import { loadFieldModelManifest, loadModelManifest, type FieldModelManifest, type ModelManifest } from "../model-manifest.ts";
import { getSchemaBundle } from "./load-schema.ts";
import { resolveSchema } from "./schema-pointer.ts";
import type { SchemaBundle } from "./types.ts";

type BundleSchemas = Pick<SchemaBundle, "assetSchema" | "fieldSchema" | "commonSchema">;

function computeCoverage(bundle: BundleSchemas, root: JsonObject, manifest: ModelManifest) {
  const paths = new Set<string>();
  const ancestors = new Set<JsonObject>();

  // Array items extend the path but only properties and dynamic keys are listed.
  // Conditional branches constrain existing fields and do not add model paths.
  function walk(node: unknown, owner: JsonObject, path: string, field: boolean) {
    const resolved = resolveSchema(node, owner, bundle);
    if (!resolved) return;
    if (field) paths.add(path);
    const { schema, root } = resolved;
    if (ancestors.has(schema) || ancestors.size >= 24) return;
    ancestors.add(schema);
    if (isPlainObject(schema.items)) walk(schema.items, root, path + "[]", false);
    const prefix = path ? path + "." : "";
    if (isPlainObject(schema.properties)) {
      for (const [name, child] of Object.entries(schema.properties)) walk(child, root, prefix + name, true);
    }
    if (isPlainObject(schema.additionalProperties)) walk(schema.additionalProperties, root, prefix + "*", true);
    ancestors.delete(schema);
  }

  walk(root, root, "", false);
  const listed = new Set(manifest.groups.flatMap(group => group.fields.map(field => field.path)));
  const unmapped = [...paths].filter(path => !listed.has(path)).sort();
  const stale = [...listed].filter(path => !paths.has(path)).sort();
  return { coverage: { mapped: paths.size - unmapped.length, total: paths.size, unmapped, stale } };
}

export function computeModelCoverage(bundle: BundleSchemas, manifest: ModelManifest) {
  return computeCoverage(bundle, bundle.assetSchema, manifest);
}

export function computeFieldModelCoverage(bundle: BundleSchemas, manifest: FieldModelManifest) {
  return computeCoverage(bundle, bundle.fieldSchema, manifest);
}

export function loadKnowledgeModels(bundle = getSchemaBundle()) {
  return {
    asset: computeModelCoverage(bundle, loadModelManifest(join(bundle.schemaDir, "model.json"))),
    field: computeFieldModelCoverage(bundle, loadFieldModelManifest(join(bundle.schemaDir, "field-model.json"))),
  };
}
