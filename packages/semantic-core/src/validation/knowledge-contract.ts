import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { ChangeDocumentType } from "../changes/types.ts";
import { loadFieldModelManifest, loadModelManifest } from "../model-manifest.ts";
import type { SchemaBundle } from "./types.ts";

export const knowledgeContractExamples = {
  asset: "examples/valid/minimal.table.yaml",
  field: "examples/field/valid/identifier.yaml",
  domain: "examples/domain/valid/minimal.yaml",
  metric: "examples/metric/valid/atomic-order-count.yaml",
} as const satisfies Record<ChangeDocumentType, string>;

export function readKnowledgeContract(kind: ChangeDocumentType, bundle: SchemaBundle) {
  const { schemaDir, assetSchema, fieldSchema, domainSchema, commonSchema, metricSchema } = bundle;
  const schema = { asset: assetSchema, field: fieldSchema, domain: domainSchema, metric: metricSchema }[kind];
  const model = kind === "asset" ? loadModelManifest(join(schemaDir, "model.json")) :
    kind === "field" ? loadFieldModelManifest(join(schemaDir, "field-model.json")) : undefined;
  const example: unknown = parse(readFileSync(join(schemaDir, knowledgeContractExamples[kind]), "utf8"));
  // These four contracts use local definitions and the common schema.
  return { kind, schema, references: [commonSchema], ...(model ? { model } : {}), examples: [example] };
}
