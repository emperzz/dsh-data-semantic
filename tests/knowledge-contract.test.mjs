
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";

const schemaDir = fileURLToPath(new URL("../packages/semantic-core/schema/", import.meta.url));
const fieldId = "01K00000000000000000000001";
const metricId = "01K00000000000000000000004";
const at = "2026-12-01T00:00:00Z";
const asset = {
  schema_version: "4.1", id: "orders", kind: "table", table_name: "orders", source_system: "mysql",
  columns: [{ name: "id", field_id: fieldId, data_type: "bigint" }],
};
const field = { schema_version: "4.1", id: fieldId, name: "order_id", semantic_type: "identifier" };
const domain = { schema_version: "1.0", id: fieldId, title: "Orders", summary: "Orders reference", status: "active", body: "Order definitions" };
const change = {
  schema_version: "1.0", id: metricId, document: { type: "asset", id: "orders" },
  operation: "create", status: "pending", origin: "agent",
  proposal: asset, rationale: "Document orders", evidence: [{ source: "documentation" }],
  proposer: "example", created_at: at,
};
const calculation = { type: "aggregate", expression: { function_id: "count_rows", operands: [] } };
const metric = { schema_version: "3.0", id: metricId, name: "Order count", type: "atomic", calculation };
const oldMetric = { ...metric, schema_version: "1.0", type: "base" };
const previousMetric = {
  schema_version: "2.0", id: metricId, name: "Filtered orders", type: "derived",
  parent_metric_id: "01K00000000000000000000005",
  where: { conjunction: "AND", conditions: [{ field_id: fieldId, operator: "IS NOT NULL" }] },
};
const cases = { asset, field, domain, change, metric };

test("project change records allow optional DSH provenance and reject old host keys", async (t) => {
  const { KnowledgeStore, validateCandidate, validateCatalog } = await import("dsh-semantic-core");
  const root = mkdtempSync(join(tmpdir(), "semantic-change-source-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  const path = join(root, "changes", change.id + ".yaml");
  for (const record of [change, { ...change, dsh_session_id: "real-dsh-session" }]) {
    writeFileSync(path, stringify(record));
    assert.equal(validateCandidate("change", record).ok, true);
    assert.equal(validateCatalog(root).ok, true);
    assert.deepEqual(store.get("change", change.id), record);
  }
  rmSync(path);
  for (const [key, value] of Object.entries({ thread: change.id, tool_call_id: "call", tool_item_index: 0 })) {
    const record = { ...change, import_fields: [], [key]: value };
    assert.equal(validateCandidate("change", record).ok, false, key);
    assert.throws(() => store.create("change", record), (error) =>
      error.diagnostics?.some(({ path }) => path === "/" + key));
    assert.equal(store.get("change", change.id), undefined);
    writeFileSync(path, stringify(record));
    assert.equal(validateCatalog(root).ok, false, key);
    rmSync(path);
  }
});

test("compiles five offline root contracts and enforces their versions", async () => {
  const { loadSchemaBundle } = await import("dsh-semantic-core");
  const bundle = loadSchemaBundle();
  assert.equal(bundle.schemaVersion, "4.1");
  assert.equal(bundle.metricSchemaVersion, "3.0");
  const roots = {
    asset: bundle.validate, field: bundle.validateField, domain: bundle.validateDomain,
    change: bundle.validateChange, metric: bundle.validateMetric,
  };
  for (const [kind, validate] of Object.entries(roots)) {
    assert.equal(validate(cases[kind]), true, JSON.stringify(validate.errors));
    assert.equal(validate({ ...cases[kind], schema_version: "9.9" }), false, kind);
  }
  assert.equal(bundle.validateMetric({ ...previousMetric, schema_version: "3.0" }), false);
  assert.equal(bundle.validateChange({ ...change, evidence: [{ source: "other", attachment: {} }] }), false);
});

test("candidate validation rejects older metric versions at schema_version", async () => {
  const { validateCandidate } = await import("dsh-semantic-core");
  for (const document of [oldMetric, previousMetric]) {
    const result = validateCandidate("metric", document);
    assert.equal(result.ok, false, document.schema_version);
    assert.ok(result.diagnostics.some(({ path }) => path === "/schema_version"), JSON.stringify(result));
  }
});

test("metric IN requires a nonempty typed list and validates each nested member", async (t) => {
  const { KnowledgeStore, validateCandidate, validateCatalog } = await import("dsh-semantic-core");
  const root = mkdtempSync(join(tmpdir(), "semantic-metric-in-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  store.create("field", field);
  store.create("metric", metric);

  const nested = (operator, value) => ({
    schema_version: "3.0", id: "01K00000000000000000000005", name: "Selected orders", type: "derived",
    parent_metric_ids: [metric.id],
    where: { conjunction: "AND", conditions: [{ conjunction: "OR", conditions: [{ field_id: field.id, operator, value }] }] },
  });
  const valuePath = "/where/conditions/0/conditions/0/value";
  for (const [operator, value] of [
    ["IN", undefined], ["IN", { type: "text", literals: [] }], ["IN", { type: "text", literal: "A" }],
    ["IN", { type: "number", literals: [1] }], ["=", { type: "text", literals: ["A"] }],
  ]) {
    const result = validateCandidate("metric", nested(operator, value));
    assert.ok(result.diagnostics.some(({ path }) => path.startsWith(valuePath)), JSON.stringify(result));
  }

  for (const [type, invalid, code] of [
    ["text", " ", "METRIC_VALUE_REQUIRED"], ["number", "1e309", "METRIC_INVALID_NUMBER"],
  ]) {
    assert.throws(() => store.create("metric", nested("IN", { type, literals: ["1", invalid] })), (error) =>
      error.diagnostics.some((item) => item.code === code && item.path === valuePath + "/literals/1"));
  }
  assert.equal(store.list("metric").length, 1);

  for (const [index, value] of [
    { type: "text", literals: ["Pending, review", "O'Brien"] },
    { type: "number", literals: ["1", "-2.5e1"] },
  ].entries()) {
    const doc = { ...nested("IN", value), id: `01K0000000000000000000000${index + 5}`, name: `Selected orders ${index}` };
    assert.deepEqual(validateCandidate("metric", doc).diagnostics, []);
    store.create("metric", doc);
    assert.deepEqual(store.get("metric", doc.id), doc);
  }
  assert.equal(validateCatalog(root).ok, true);
});

test("a broken cross-file reference names the resource and reference", async (t) => {
  const { loadSchemaBundle, SchemaLoadError } = await import("dsh-semantic-core");
  const copy = mkdtempSync(join(tmpdir(), "semantic-schema-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(schemaDir, copy, { recursive: true });
  const path = join(copy, "data-asset.schema.json");
  const schema = JSON.parse(readFileSync(path, "utf8"));
  schema.properties.id.$ref = "https://myceloom.local/schema/common.schema.json#/$defs/UnknownDefinition";
  writeFileSync(path, JSON.stringify(schema));
  assert.throws(() => loadSchemaBundle(copy), {
    name: SchemaLoadError.name,
    message: /data-asset\.schema\.json.*UnknownDefinition/,
  });
});

test("candidate diagnostics identify the kind, input and failing property", async () => {
  const { validateCandidate } = await import("dsh-semantic-core");
  for (const [kind, document] of Object.entries(cases)) {
    assert.equal(validateCandidate(kind, document).ok, true, kind);
    const { id, ...withoutId } = document;
    const result = validateCandidate(kind, withoutId, { source: "candidate.yml" });
    assert.equal(result.ok, false, kind);
    assert.ok(result.diagnostics.some((error) =>
      error.kind === kind && error.source === "candidate.yml" && error.path === "/id" &&
      error.keyword === "required" && error.message.length > 0), JSON.stringify(result));
  }
  for (const column of [
    { ...asset.columns[0], metric_id: metricId },
    { name: "id", data_type: "bigint" },
  ]) {
    const result = validateCandidate("asset", { ...asset, columns: [column] });
    assert.ok(result.diagnostics.some(({ keyword, path }) => keyword === "oneOf" && path === "/columns/0"));
  }
  const result = validateCandidate("change", { ...change, review: { by: "example", at, outcome: "approved" } });
  assert.ok(result.diagnostics.some(({ path }) => path === "/review"), JSON.stringify(result));
});

test("candidate repair hints show the current metric types", async () => {
  const { validateCandidate } = await import("dsh-semantic-core");
  const result = validateCandidate("metric", { ...metric, type: "base" });
  const issue = result.diagnostics.find(({ keyword, path }) => keyword === "enum" && path === "/type");
  assert.equal(issue.expected, "enum<atomic|derived|composite>");
  assert.equal(issue.example, "atomic");
});

test("both model manifests cover their schema including nested array fields", async () => {
  const { loadKnowledgeModels } = await import("dsh-semantic-core");
  const { asset: assetModel, field: fieldModel } = loadKnowledgeModels();
  for (const model of [assetModel, fieldModel]) {
    assert.deepEqual(model.coverage.unmapped, []);
    assert.deepEqual(model.coverage.stale, []);
    assert.equal(model.coverage.mapped, model.coverage.total);
  }
  assert.deepEqual(assetModel.groups.map(({ id }) => id), ["identity", "semantic", "structure", "lifecycle", "lineage", "quality"]);
  const columns = assetModel.groups.flatMap(({ fields }) => fields);
  assert.equal(columns.find(({ path }) => path === "columns[].name").required, true);
  assert.match(columns.find(({ path }) => path === "columns[].name").pattern, /A-Za-z/);
  assert.deepEqual(columns.find(({ path }) => path === "kind").enum, ["table", "view"]);
  assert.equal(columns.find(({ path }) => path === "deprecated_at").format, "date");
  const fields = fieldModel.groups.flatMap((group) => group.fields);
  assert.equal(fields.find(({ path }) => path === "enum_values[].value").required, true);
  assert.equal(fields.find(({ path }) => path === "enum_values[].label").required, false);
  assert.equal(fieldModel.semanticTypes.length, 7);
});

test("model coverage reports removed and stale paths in each copied manifest", async () => {
  const {
    loadSchemaBundle, parseModelManifest, parseFieldModelManifest, computeModelCoverage, computeFieldModelCoverage,
  } = await import("dsh-semantic-core");
  const bundle = loadSchemaBundle();
  for (const [file, missing, stale, parse, compute] of [
    ["model.json", "columns[].name", "columns[].obsolete", parseModelManifest, computeModelCoverage],
    ["field-model.json", "enum_values[].value", "enum_values[].obsolete", parseFieldModelManifest, computeFieldModelCoverage],
  ]) {
    const manifest = JSON.parse(readFileSync(join(schemaDir, file), "utf8"));
    const group = manifest.groups.find(({ fields }) => fields.some(({ path }) => path === missing));
    group.fields = group.fields.filter(({ path }) => path !== missing);
    group.fields.push({ path: stale, label: "Obsolete", description: "A removed property." });
    const { coverage } = compute(bundle, parse(manifest));
    assert.deepEqual(coverage.unmapped, [missing]);
    assert.deepEqual(coverage.stale, [stale]);
  }
});
