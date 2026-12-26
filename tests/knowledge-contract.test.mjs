
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { seedDocument } from "./support/seed-document.mjs";

const schemaDir = fileURLToPath(new URL("../packages/semantic-core/schema/", import.meta.url));
const fieldId = "01K00000000000000000000001";
const metricId = "01K00000000000000000000004";
const at = "2026-12-01T00:00:00Z";
const asset = {
  id: "orders", kind: "table", table_name: "orders", source_system: "mysql",
  columns: [{ name: "id", field_id: fieldId, data_type: "bigint" }],
};
const field = { id: fieldId, name: "order_id", semantic_type: "identifier" };
const domain = { id: fieldId, title: "Orders", summary: "Orders reference", status: "active", body: "Order definitions" };
const change = {
  id: metricId, document: { type: "asset", id: "orders" },
  operation: "create", status: "pending", origin: "agent", dsh_session_id: "real-dsh-session",
  proposal: asset, rationale: "Document orders", evidence: [{ source: "documentation" }],
  proposer: "example", created_at: at,
};
const calculation = { type: "aggregate", expression: { function_id: "count_rows", operands: [] } };
const metric = { id: metricId, name: "Order count", type: "atomic", calculation };
const oldMetric = { ...metric, type: "base" };
const previousMetric = {
  id: metricId, name: "Filtered orders", type: "derived",
  parent_metric_id: "01K00000000000000000000005",
  where: { conjunction: "AND", conditions: [{ field_id: fieldId, operator: "IS NOT NULL" }] },
};
const cases = { asset, field, domain, change, metric };

test("agent changes require a session and query references and reject old host keys", async (t) => {
  const { KnowledgeStore, validateCandidate, validateCatalog } = await import("dsh-semantic-core");
  const root = mkdtempSync(join(tmpdir(), "semantic-change-source-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  const path = join(root, "changes", change.id + ".yaml");
  writeFileSync(path, stringify(change));
  assert.equal(validateCandidate("change", change).ok, true);
  assert.equal(validateCatalog(root).ok, true);
  assert.deepEqual(store.get("change", change.id), change);
  const { dsh_session_id, ...withoutSession } = change;
  for (const [record, expected] of [
    [withoutSession, "/dsh_session_id"],
    [{ ...change, dsh_session_id: "  " }, "/dsh_session_id"],
    [{ ...change, evidence: [{ source: "query_log", locator: "handwritten" }] }, "/evidence/0/query_ref"],
    [{ ...change, thread: change.id }, "/thread"],
    [{ ...change, tool_call_id: "call" }, "/tool_call_id"],
    [{ ...change, tool_item_index: 0 }, "/tool_item_index"],
  ]) {
    const located = ({ path }) => path === expected;
    const original = stringify(record);
    writeFileSync(path, original);
    assert.ok(validateCandidate("change", record).diagnostics.some(located), expected);
    assert.ok(validateCatalog(root).diagnostics.some(located), expected);
    assert.throws(() => store.get("change", change.id), (error) => error.diagnostics?.some(located));
    assert.equal(readFileSync(path, "utf8"), original);
  }
});

test("user evidence is valid and removed sources fail without rewriting the audit", async (t) => {
  const { KnowledgeStore, validateCandidate, validateCatalog } = await import("dsh-semantic-core");
  const root = mkdtempSync(join(tmpdir(), "semantic-evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  const path = join(root, "changes", change.id + ".yaml");
  const record = (source) => ({ ...change, evidence: [{ source, detail: "Confirmed in chat" }] });
  assert.equal(validateCandidate("change", record("user")).ok, true);
  for (const source of ["data_owner", "ticket", "unlisted"]) {
    const input = stringify(record(source));
    writeFileSync(path, input);
    const invalidSource = ({ path, keyword }) => path === "/evidence/0/source" && keyword === "enum";
    assert.ok(validateCandidate("change", record(source)).diagnostics.some(invalidSource), source);
    assert.ok(validateCatalog(root).diagnostics.some(invalidSource), source);
    assert.throws(() => store.get("change", change.id), (error) => error.diagnostics?.some(invalidSource));
    assert.equal(readFileSync(path, "utf8"), input);
  }
});

test("compiles five offline root contracts and rejects unknown properties", async () => {
  const { loadSchemaBundle } = await import("dsh-semantic-core");
  const bundle = loadSchemaBundle();
  const roots = {
    asset: bundle.validate, field: bundle.validateField, domain: bundle.validateDomain,
    change: bundle.validateChange, metric: bundle.validateMetric,
  };
  for (const [kind, validate] of Object.entries(roots)) {
    assert.equal(validate(cases[kind]), true, JSON.stringify(validate.errors));
    assert.equal(validate({ ...cases[kind], unexpected: "value" }), false, kind);
  }
  assert.equal(bundle.validateMetric(previousMetric), false);
  assert.equal(bundle.validateChange({ ...change, evidence: [{ source: "other", attachment: {} }] }), false);
});

test("candidate validation identifies invalid metric types and singular parent references", async () => {
  const { validateCandidate } = await import("dsh-semantic-core");
  for (const [document, expected] of [[oldMetric, "/type"], [previousMetric, "/parent_metric_id"]]) {
    const result = validateCandidate("metric", document);
    assert.equal(result.ok, false, expected);
    assert.ok(result.diagnostics.some(({ path }) => path === expected), JSON.stringify(result));
  }
});

test("metric IN requires a nonempty typed list and validates each nested member", async (t) => {
  const { KnowledgeStore, validateCandidate, validateCatalog } = await import("dsh-semantic-core");
  const root = mkdtempSync(join(tmpdir(), "semantic-metric-in-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  seedDocument(root, "field", field);
  seedDocument(root, "metric", metric);

  const nested = (operator, value) => ({
    id: "01K00000000000000000000005", name: "Selected orders", type: "derived",
    parent_metric_ids: [metric.id],
    where: { conjunction: "AND", conditions: [{ conjunction: "OR", conditions: [{ field_id: field.id, operator, value }] }] },
  });
  const valuePath = "/where/conditions/0/conditions/0/value";
  for (const [operator, value] of [
    ["IN", undefined], ["IN", { type: "text", literals: [] }], ["IN", { type: "text", literal: "A" }],
    ["IN", { type: "number", literals: [1] }], ["=", { type: "text", literals: ["A"] }],
    ["=", { type: "text" }], ["=", { type: "text", literal: null }],
  ]) {
    const result = validateCandidate("metric", nested(operator, value));
    assert.ok(result.diagnostics.some(({ path }) => path.startsWith(valuePath)), JSON.stringify(result));
  }

  for (const [type, invalid, code] of [
    ["text", " ", "METRIC_VALUE_REQUIRED"], ["number", "1e309", "METRIC_INVALID_NUMBER"],
    ["number", "", "METRIC_VALUE_REQUIRED"],
  ]) {
    const after = nested("IN", { type, literals: ["1", invalid] });
    assert.throws(() => store.editKnowledgeObject({ kind: "metric", id: fieldId, documentId: after.id, after, by: "owner" }), (error) =>
      error.diagnostics.some((item) => item.code === code && item.path === valuePath + "/literals/1"));
  }
  assert.equal(store.list("metric").length, 1);

  for (const [index, value] of [
    { type: "text", literals: ["Pending, review", "", "O'Brien"] },
    { type: "number", literals: ["1", "-2.5e1"] },
  ].entries()) {
    const doc = { ...nested("IN", value), id: `01K0000000000000000000000${index + 5}`, name: `Selected orders ${index}` };
    assert.deepEqual(validateCandidate("metric", doc).diagnostics, []);
    store.editKnowledgeObject({ kind: "metric", id: doc.id, documentId: doc.id, after: doc, by: "owner" });
    assert.deepEqual(store.get("metric", doc.id), doc);
  }
  assert.equal(validateCatalog(root).ok, true);
});

test("an empty document schema cannot silently accept arbitrary definitions", async (t) => {
  const { loadSchemaBundle, SchemaLoadError } = await import("dsh-semantic-core");
  const copy = mkdtempSync(join(tmpdir(), "semantic-empty-schema-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(schemaDir, copy, { recursive: true });
  const path = join(copy, "domain.schema.json");
  const { $id } = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ $id, type: "object" }));
  assert.throws(() => loadSchemaBundle(copy), { name: SchemaLoadError.name, message: /domain\.schema\.json/u });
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

test("physical names preserve symbols without relaxing logical fields or table identity", async () => {
  const { validateCandidate } = await import("dsh-semantic-core");
  const name = " [单价] $/件 + tax: 5% 🚚 ";
  const columns = [{ ...asset.columns[0], name }];
  assert.ok(validateCandidate("asset", { ...asset, columns, display_name: "Orders.v2" }).ok);
  assert.equal(validateCandidate("field", { ...field, name }).ok, false);
  assert.equal(validateCandidate("asset", { ...asset, table_name: name }).ok, false);
  for (const invalid of ["", "　 ", "orders.id", "a\0b", "x\n", "x\u0085", "x\u2028y", "\uD800"]) {
    const { diagnostics } = validateCandidate("asset", {
      ...asset, columns: [{ ...columns[0], name: invalid }], grain_columns: [[invalid]], partitioning: { keys: [invalid] },
    });
    assert.deepEqual(diagnostics.map(d => d.path).sort(), ["/columns/0/name", "/grain_columns/0/0", "/partitioning/keys/0"]);
  }
});

test("candidate repair hints show the current metric types", async () => {
  const { validateCandidate } = await import("dsh-semantic-core");
  const result = validateCandidate("metric", { ...metric, type: "base" });
  const issue = result.diagnostics.find(({ keyword, path }) => keyword === "enum" && path === "/type");
  assert.equal(issue.expected, "enum<atomic|derived|composite>");
  assert.equal(issue.example, "atomic");
});

test("coverage does not duplicate the original model help or accept invalid semantic types", async (t) => {
  const { loadKnowledgeModels, KnowledgeStore, parseFieldModelManifest } = await import("dsh-semantic-core");
  const models = loadKnowledgeModels();
  const root = mkdtempSync(join(tmpdir(), "semantic-model-help-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  for (const [kind, file] of [["asset", "model.json"], ["field", "field-model.json"]]) {
    const manifest = JSON.parse(readFileSync(join(schemaDir, file), "utf8"));
    const total = manifest.groups.flatMap(group => group.fields).length;
    assert.deepEqual(models[kind], { coverage: { mapped: total, total, unmapped: [], stale: [] } });
    assert.deepEqual(store.getKnowledgeSchema(kind).model, manifest);
  }
  const invalid = store.getKnowledgeSchema("field").model;
  invalid.semantic_types.pop();
  assert.throws(() => parseFieldModelManifest(invalid), /semantic_types/);
});

test("coverage and diagnostics follow the owning root across local references and escaped pointers", async () => {
  const { computeModelCoverage, validateCandidate } = await import("dsh-semantic-core");
  const { schemaAtPath } = await import("../packages/semantic-core/src/validation/schema-pointer.ts");
  const commonSchema = { $id: "urn:common", $defs: { "a/b~c": { properties: { code: { $ref: "#/$defs/type" } } },
    type: { type: "integer" } } };
  const fieldSchema = { $id: "urn:field", properties: { "x/y": { items: { $ref: "urn:common#/$defs/a~1b~0c" } } } };
  const assetSchema = { properties: { byName: { additionalProperties: { $ref: "urn:field" } } } };
  const bundle = { assetSchema, fieldSchema, commonSchema };
  const paths = ["byName", "byName.*", "byName.*.x/y", "byName.*.x/y[].code"];
  const manifest = { groups: [{ fields: paths.map(path => ({ path })) }] };
  assert.deepEqual(computeModelCoverage(bundle, manifest).coverage, { mapped: 4, total: 4, unmapped: [], stale: [] });
  assert.deepEqual(schemaAtPath(assetSchema, "/byName//x~1y/0/code", bundle), { schema: commonSchema.$defs.type, root: commonSchema });

  const { diagnostics } = validateCandidate("change", { ...change, import_fields: [{ ...field, name: 7 }], "odd/key~": 42 });
  const issue = diagnostics.find(item => item.path === "/import_fields/0/name");
  assert.deepEqual([issue.expected, issue.received, issue.example], ["string", "7", "text"]);
  assert.equal(diagnostics.find(item => item.path === "/odd~1key~0").received, "42");
});

test("unresolved, cyclic and excessive schema references never produce a resolved type", async () => {
  const { resolveSchema, getByPointer, describeType } = await import("../packages/semantic-core/src/validation/schema-pointer.ts");
  const defs = Array.from({ length: 21 }, (_, i) => ({ $ref: "#/$defs/" + (i + 1) }));
  defs.push({ type: "integer" });
  const root = { $defs: defs, loop: { $ref: "#/loop" }, array: { type: "array", items: { $ref: "#/array" } } };
  const resolve = ref => resolveSchema({ $ref: ref }, root, {});
  assert.equal(resolve("#/$defs/2").schema.type, "integer");
  for (const ref of ["#/$defs/1", "#/loop", "urn:unknown", "#/not~2valid", "#/%xx"]) assert.equal(resolve(ref), undefined);
  assert.equal(resolve("#").root, root);
  assert.equal(getByPointer(root, "/$defs/01"), undefined);
  assert.match(describeType(resolve("#/array"), {}), /unknown/);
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
