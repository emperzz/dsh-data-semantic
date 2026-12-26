
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";

const id = (index) => "01K000000000000000000000" + String(index).padStart(2, "0");
const at = (day) => "2026-11-" + String(day).padStart(2, "0") + "T00:00:00Z";
const field = (index, name = "order_id") => ({
  id: id(index), name, semantic_type: "identifier",
});
const card = (index, related = []) => ({
  id: id(index), title: "Order knowledge",
  summary: "Definitions for the orders dataset", status: "active",
  body: "## Definition", related_cards: related.map(id),
});
const asset = (name, overrides = {}) => ({
  id: name, kind: "table", table_name: name,
  source_system: "mysql", columns: [{ name: "id", data_type: "bigint", field_id: id(1) }],
  ...overrides,
});
const atomic = (index, name = "Order count", functionId = "count_rows", operands = []) => ({
  id: id(index), name, type: "atomic",
  calculation: { type: "aggregate", expression: { function_id: functionId, operands } },
});
const derived = (index, parent, literal = "paid") => ({
  id: id(index), name: "Filtered orders " + index, type: "derived",
  parent_metric_ids: [id(parent)],
  where: { conjunction: "AND", conditions: [
    { field_id: id(1), operator: "=", value: { type: "text", literal } },
  ] },
});
const change = (index, overrides = {}) => ({
  id: id(index), document: { type: "asset", id: "orders" },
  operation: "update", status: "pending", origin: "agent", proposer: "sample",
  proposal: { display_name: "Orders" }, rationale: "Document orders", created_at: at(1),
  dsh_session_id: "session",
  ...(overrides.operation === "create" || overrides.document ? {} : { proposal_base: asset("orders") }),
  ...overrides,
});
function settled(index, before, after, day, operation = "update") {
  return {
    id: id(index), document: { type: "asset", id: operation === "delete" ? before.id : after.id },
    operation, status: "applied", origin: "human", proposer: "sample",
    ...(operation === "delete" ? { rationale: "Remove the obsolete asset" } : {}),
    created_at: at(day), apply: { at: at(day), ...(before ? { before } : {}), after },
  };
}

function catalog(t) {
  const root = mkdtempSync(join(tmpdir(), "semantic-catalog-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function put(directory, document, file = document.id + ".yaml") {
    const path = join(root, directory, file);
    mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(path, typeof document === "string" ? document : stringify(document));
    return path;
  }
  return { root, put };
}

function fingerprint(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true }).map((entry) => {
    const path = join(entry.parentPath, entry.name);
    return [path, entry.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : "directory"];
  }).sort();
}

function expectRule(report, { kind, source, code, path }) {
  const found = report.diagnostics.find((diagnostic) =>
    diagnostic.kind === kind && diagnostic.source === source && diagnostic.code === code && diagnostic.path === path);
  assert.ok(found, JSON.stringify({ expected: { kind, source, code, path }, actual: report.diagnostics }, null, 2));
  return found;
}

function seedLinkedCatalog(put) {
  put("fields", field(1), id(1) + ".yml");
  put("metrics", atomic(4));
  put("metrics", derived(5, 4));
  put("domain", card(2, [3]), id(2) + ".yml");
  put("domain", card(3, [2]));
  put("assets", asset("source", { upstream: [{ locator: "external.source" }] }));
  put("assets", asset("orders", {
    upstream: [{ asset_id: "source" }],
    columns: [
      { name: "id", data_type: "bigint", field_id: id(1) },
      { name: "order_count", data_type: "bigint", metric_id: id(5) },
    ],
    grain_columns: [["id"]],
  }));
  put("changes", change(10));
}

test("an empty directory succeeds and inaccessible catalog inputs carry their location", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root } = catalog(t);
  const empty = validateCatalog(root);
  assert.equal(empty.ok, true);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.diagnostics, []);
  const missing = join(root, "absent");
  const wrongType = join(root, "file.txt");
  writeFileSync(wrongType, "");
  for (const path of [missing, wrongType]) {
    const report = validateCatalog(path);
    assert.equal(report.ok, false);
    expectRule(report, { kind: "catalog", source: path, code: "CATALOG_INPUT", path: undefined });
  }
  assert.deepEqual(readdirSync(root), ["file.txt"]);
});

test("directory read and YAML errors preserve file locations and allow other files to be checked", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  const blocked = join(root, "metrics");
  writeFileSync(blocked, "not a directory");
  const broken = put("fields", "id: [1, 2\n", "broken.yaml");
  const invalid = put("domain", { ...card(2), body: null });
  const report = validateCatalog(root);
  assert.equal(report.ok, false);
  expectRule(report, { kind: "metric", source: blocked, code: "CATALOG_READ_DIRECTORY", path: undefined });
  const diagnostic = expectRule(report, { kind: "field", source: broken, code: "CATALOG_YAML", path: undefined });
  assert.equal(diagnostic.line, 2);
  assert.equal(diagnostic.column, 1);
  assert.ok(report.diagnostics.some(({ source, keyword, path }) =>
    source === invalid && keyword === "type" && path === "/body"));
});

test("resource directories resolve according to the filesystem's case behavior", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  put("Assets", "id: [1,2", "broken.yaml");
  const canonical = join(root, "assets", "broken.yaml");
  const report = validateCatalog(root);
  if (existsSync(canonical)) {
    expectRule(report, { kind: "asset", source: canonical, code: "CATALOG_YAML", path: undefined });
  } else {
    assert.equal(report.ok, true);
    assert.equal(report.total, 0);
  }
});

test("invalid recursive YAML details do not suppress independent diagnostics", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  const broken = put("fields", "id: [1,2", "broken.yaml");
  const invalid = put("assets", "id: orders\nsource_system: &bad\n  toString: false\n  self: *bad\n", "orders.yaml");
  const report = validateCatalog(root);
  expectRule(report, { kind: "field", source: broken, code: "CATALOG_YAML", path: undefined });
  assert.ok(report.diagnostics.some(({ source, keyword, path }) =>
    source === invalid && keyword === "type" && path === "/source_system"));
});

test("accepts a linked catalog and diagnoses identity, bindings and references at their paths", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  seedLinkedCatalog(put);
  const valid = validateCatalog(root);
  assert.equal(valid.ok, true, JSON.stringify(valid.diagnostics));
  assert.equal(valid.total, 8);

  const duplicateAsset = put("assets", asset("source"), "source-other.yml");
  const duplicateField = put("fields", field(1));
  const duplicateName = put("fields", field(8));
  const unresolvedCard = put("domain", card(3, [3, 7]));
  const badAsset = put("assets", asset("invalid", {
    columns: [
      { name: "id", data_type: "bigint", field_id: id(1) },
      { name: "id", data_type: "bigint", metric_id: id(9) },
    ],
    upstream: [{ asset_id: "absent" }, { locator: "invalid" }],
    grain_columns: [["absent"], ["id"], ["id"]],
    partitioning: { keys: ["id", "ID"] },
  }));
  const brokenEnum = put("fields", {
    ...field(9, "order_state"), semantic_type: "enum",
    enum_values: [{ value: "P", label: "Paid" }, { value: "P", label: "Paid again" }],
  });

  const report = validateCatalog(root);
  for (const [kind, source, code, path] of [
    ["asset", duplicateAsset, "CATALOG_DUPLICATE_ID", "/id"],
    ["field", duplicateField, "FIELD_DUPLICATE_ID", "/id"],
    ["field", duplicateName, "FIELD_DUPLICATE_NAME", "/name"],
    ["field", brokenEnum, "FIELD_ENUM_DUPLICATE_VALUE", "/enum_values/1/value"],
    ["domain", unresolvedCard, "DOMAIN_SELF_REFERENCE", "/related_cards/0"],
    ["domain", unresolvedCard, "DOMAIN_UNKNOWN_RELATED_CARD", "/related_cards/1"],
    ["asset", badAsset, "CATALOG_MISSING_FIELD", "/columns/0/field_id"],
    ["asset", badAsset, "CATALOG_MISSING_METRIC", "/columns/1/metric_id"],
    ["asset", badAsset, "CATALOG_DUPLICATE_COLUMN", "/columns/1/name"],
    ["asset", badAsset, "CATALOG_MISSING_REFERENCE", "/upstream/0/asset_id"],
    ["asset", badAsset, "CATALOG_LOCATOR_RESOLVED", "/upstream/1/locator"],
    ["asset", badAsset, "CATALOG_MISSING_GRAIN_COLUMN", "/grain_columns/0/0"],
    ["asset", badAsset, "CATALOG_DUPLICATE_GRAIN_GROUP", "/grain_columns/2"],
    ["asset", badAsset, "CATALOG_MISSING_PARTITION_COLUMN", "/partitioning/keys/1"],
  ]) expectRule(report, { kind, source, code, path });
});

test("detects lineage cycles and references to targets with invalid structure", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  put("fields", field(1));
  const left = put("assets", asset("left", { upstream: [{ asset_id: "right" }] }));
  const right = put("assets", asset("right", { status: "deprecated", replaced_by: "left" }));
  const first = put("domain", card(2, [3]));
  put("domain", { ...card(3), status: "draft" });
  const cyclic = validateCatalog(root);
  expectRule(cyclic, { kind: "asset", source: left, code: "CATALOG_LINEAGE_CYCLE", path: "/upstream/0/asset_id" });
  expectRule(cyclic, { kind: "asset", source: right, code: "CATALOG_LINEAGE_CYCLE", path: "/replaced_by" });
  expectRule(cyclic, { kind: "domain", source: first, code: "DOMAIN_UNKNOWN_RELATED_CARD", path: "/related_cards/0" });
  put("assets", asset("right", { source_system: null }));
  expectRule(validateCatalog(root), { kind: "asset", source: left, code: "CATALOG_MISSING_REFERENCE", path: "/upstream/0/asset_id" });
});

test("metric assessment propagates invalid dependencies to metrics and asset columns", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  seedLinkedCatalog(put);
  const latest = put("metrics", atomic(4, "Order count", "add"));
  const orderAsset = join(root, "assets", "orders.yaml");
  const filtered = join(root, "metrics", id(5) + ".yaml");
  const missingParent = put("metrics", derived(6, 9));
  const repeatedOperand = put("metrics", atomic(7, "Distinct orders", "count_distinct", [{ field_id: id(1) }, { field_id: id(1) }]));
  const cyclicLeft = put("metrics", derived(8, 9));
  const first = validateCatalog(root);
  expectRule(first, { kind: "metric", source: missingParent, code: "METRIC_UNKNOWN_METRIC", path: "/parent_metric_ids/0" });

  put("metrics", derived(9, 8));
  const report = validateCatalog(root);
  for (const [kind, source, code, path] of [
    ["metric", latest, "METRIC_INVALID_FUNCTION", "/calculation/expression/function_id"],
    ["metric", filtered, "METRIC_DEPENDENCY_INVALID", "/parent_metric_ids/0"],
    ["metric", repeatedOperand, "METRIC_DUPLICATE_OPERAND", "/calculation/expression/operands/1/field_id"],
    ["metric", cyclicLeft, "METRIC_DEPENDENCY_CYCLE", "/parent_metric_ids/0"],
    ["asset", orderAsset, "CATALOG_MISSING_METRIC", "/columns/1/metric_id"],
  ]) expectRule(report, { kind, source, code, path });
});

test("rejects invalid metric structures and applied snapshots", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  put("fields", field(1));
  const current = atomic(4);
  put("metrics", current);
  const old = { ...current, type: "base", id: id(5), name: "Old order count" };
  const { parent_metric_ids, ...filtered } = derived(6, 4);
  const previous = { ...filtered, parent_metric_id: parent_metric_ids[0] };
  const sources = [put("metrics", old), put("metrics", previous)];
  const snapshot = settled(10, undefined, { ...old, id: current.id }, 1, "create");
  const changeSource = put("changes", { ...snapshot, document: { type: "metric", id: current.id } });
  const report = validateCatalog(root);
  for (const [source, path] of [[sources[0], "/type"], [sources[1], "/parent_metric_id"]]) {
    assert.ok(report.diagnostics.some((issue) =>
      issue.kind === "metric" && issue.source === source && issue.path === path),
    JSON.stringify({ source, diagnostics: report.diagnostics }));
  }
  expectRule(report, { kind: "change", source: changeSource, code: "CHANGE_AFTER_INVALID", path: "/apply/after" });
});

test("the current metric examples form a catalog with usable asset bindings", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  put("fields", field(1));
  put("fields", field(2, "region"));
  put("fields", field(3, "site"));
  put("fields", { id: id(13), name: "net_amount", semantic_type: "measure" });
  const examples = fileURLToPath(new URL("../packages/semantic-core/schema/examples/metric/valid/", import.meta.url));
  for (const file of readdirSync(examples)) {
    put("metrics", parse(readFileSync(join(examples, file), "utf8")));
  }
  put("assets", asset("orders", { columns: [
    { name: "order_rate", data_type: "decimal", metric_id: id(6) },
    { name: "tesla_orders", data_type: "bigint", metric_id: id(8) },
    { name: "order_delta", data_type: "decimal", metric_id: id(9) },
    { name: "site_orders", data_type: "bigint", metric_id: id(10) },
    { name: "site_rank", data_type: "bigint", metric_id: id(11) },
    { name: "gross_thousands", data_type: "decimal", metric_id: id(12) },
  ] }));

  const report = validateCatalog(root);
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
});

test("row constants keep nested field paths and cannot replace aggregate or window fields", async (t) => {
  const { validateCandidate, validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  const number = (value) => ({ kind: "number", value });
  const calculation = (type, function_id, ...operands) => ({ type, expression: { function_id, operands } });
  const row = (operand) => ({ ...atomic(4), calculation: calculation("row", "subtract", number("+2.00"),
    { function_id: "add", operands: [operand, { field_id: id(1) }] }) });
  const path = "/calculation/expression/operands/1/operands";
  for (const invalid of [number(" "), number("0x10"), { kind: "number" }, { value: "2" },
    { ...number("2"), field_id: id(1) }, { ...number("2"), function_id: "abs", operands: [] }]) {
    const result = validateCandidate("metric", row(invalid));
    assert.ok(result.diagnostics.some(d => d.path.startsWith(path + "/0")), JSON.stringify(invalid));
  }

  const source = put("metrics", row(number("-2.3e-4")));
  expectRule(validateCatalog(root), { kind: "metric", source, code: "METRIC_UNKNOWN_FIELD", path: path + "/1/field_id" });
  put("fields", { id: id(1), name: "amount", semantic_type: "measure" });
  assert.deepEqual(validateCatalog(root).diagnostics, []);
  put("metrics", row(number("1e309")));
  expectRule(validateCatalog(root), { kind: "metric", source, code: "METRIC_INVALID_NUMBER", path: path + "/0/value" });
  for (const type of ["aggregate", "window"]) {
    put("metrics", { ...atomic(4), calculation: calculation(type, "sum", number("2")) });
    expectRule(validateCatalog(root), { kind: "metric", source, code: "METRIC_INVALID_OPERAND", path: "/calculation/expression/operands/0" });
  }
});

test("current metric formulas reference derived definitions and window errors use field paths", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  put("fields", field(1));
  put("metrics", atomic(4));
  put("metrics", derived(5, 4));
  put("metrics", {
    id: id(6), name: "Order share", type: "composite",
    formula: {
      kind: "binary", operator: "/",
      left: { kind: "metric", metric_id: id(5) }, right: { kind: "metric", metric_id: id(4) },
    },
  });
  put("assets", asset("orders", {
    columns: [{ name: "share", data_type: "decimal", metric_id: id(6) }],
  }));
  const valid = validateCatalog(root);
  assert.equal(valid.ok, true, JSON.stringify(valid.diagnostics));

  const invalidWindow = put("metrics", {
    ...atomic(7, "Previous order"),
    calculation: {
      type: "window", expression: { function_id: "lag", operands: [{ field_id: id(1) }] },
      window: { partition_by: [id(1), id(1)] },
    },
  });
  const report = validateCatalog(root);
  expectRule(report, { kind: "metric", source: invalidWindow, code: "METRIC_DUPLICATE_PARTITION", path: "/calculation/window/partition_by/1" });
  expectRule(report, { kind: "metric", source: invalidWindow, code: "METRIC_ORDER_REQUIRED", path: "/calculation/window/order_by" });
});

test("normalized names and equivalent derived definitions invalidate the right metrics", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  seedLinkedCatalog(put);
  const unicode = put("metrics", atomic(6, " Café "));
  const decomposed = put("metrics", atomic(7, "cafe\u0301"));
  const equivalent = put("metrics", derived(8, 4));
  const report = validateCatalog(root);
  expectRule(report, { kind: "metric", source: unicode, code: "METRIC_DUPLICATE_NAME", path: "/name" });
  expectRule(report, { kind: "metric", source: decomposed, code: "METRIC_DUPLICATE_NAME", path: "/name" });
  expectRule(report, { kind: "metric", source: equivalent, code: "METRIC_DUPLICATE_DERIVATION", path: "/parent_metric_ids" });
  expectRule(report, { kind: "asset", source: join(root, "assets", "orders.yaml"), code: "CATALOG_MISSING_METRIC", path: "/columns/1/metric_id" });
});

test("change history rejects ID-only renames and checks statuses, snapshots and deletion without writing", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  put("fields", field(1));
  const before = asset("orders");
  const current = asset("orders_v3");
  put("assets", current);
  const deleted = asset("obsolete");
  put("changes", settled(13, undefined, deleted, 4, "create"));
  const deletion = put("changes", settled(14, deleted, {}, 5, "delete"));
  const absent = { type: "asset", id: "future_orders" };
  put("changes", change(15, { operation: "create", document: absent, proposal: asset(absent.id) }));
  put("changes", change(16, {
    operation: "create", status: "rejected", document: absent, proposal: asset(absent.id),
    review: { by: "sample", at: at(2), outcome: "rejected" },
  }));
  const valid = validateCatalog(root);
  assert.equal(valid.ok, true, JSON.stringify(valid.diagnostics));

  const conflicting = put("changes", change(15, {
    operation: "create", document: { type: "asset", id: current.id }, proposal: current,
  }));
  const badDelete = put("changes", settled(14, { ...deleted, source_system: null }, {}, 5, "delete"));
  assert.equal(badDelete, deletion);
  const original = put("changes", settled(10, undefined, before, 1, "create"));
  put("changes", settled(11, { id: before.id }, current, 2));
  const invalidAfter = put("changes", settled(17, undefined, { ...current, columns: [] }, 6, "create"));
  const recovery = put("changes", { ...settled(18, current, { ...current, description: "Order history" }, 7),
    workflow: "asset-edit", status: "applying" });
  const brokenYaml = put("assets", "id: [1, 2\n", "bad.yaml");
  const beforeValidation = fingerprint(root);
  const report = validateCatalog(root);
  for (const [kind, source, code, path] of [
    ["change", original, "CHANGE_UNKNOWN_DOCUMENT", "/document/id"],
    ["change", conflicting, "CHANGE_TARGET_EXISTS", "/document/id"],
    ["change", join(root, "changes", id(13) + ".yaml"), "CHANGE_UNKNOWN_DOCUMENT", "/document/id"],
    ["change", badDelete, "CHANGE_BEFORE_INVALID", "/apply/before"],
    ["change", invalidAfter, "CHANGE_AFTER_INVALID", "/apply/after"],
    ["change", recovery, "CHANGE_NOT_SETTLED", "/status"],
    ["asset", brokenYaml, "CATALOG_YAML", undefined],
  ]) expectRule(report, { kind, source, code, path });
  assert.deepEqual(fingerprint(root), beforeValidation);
});

test("rejects malformed applied asset and field snapshots and ignores invalid deletions in history", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  const live = asset("orders");
  const removed = asset("obsolete");
  const logicalField = field(1);
  put("assets", live);
  put("fields", logicalField);
  const assetAfter = put("changes", settled(10, undefined, { ...live, kind: "invalid" }, 1, "create"));
  const earlier = put("changes", settled(11, undefined, removed, 1, "create"));
  const assetBefore = put("changes", settled(12, { ...removed, kind: "invalid" }, {}, 2, "delete"));
  const fieldAfter = put("changes", {
    ...settled(13, logicalField, { ...logicalField, semantic_type: "invalid" }, 1),
    document: { type: "field", id: logicalField.id },
  });
  const fieldBefore = put("changes", {
    ...settled(14, { ...logicalField, semantic_type: "invalid" }, {}, 2, "delete"),
    document: { type: "field", id: logicalField.id },
  });

  const report = validateCatalog(root);
  for (const source of [assetAfter, fieldAfter]) {
    expectRule(report, { kind: "change", source, code: "CHANGE_AFTER_INVALID", path: "/apply/after" });
  }
  for (const source of [assetBefore, fieldBefore]) {
    expectRule(report, { kind: "change", source, code: "CHANGE_BEFORE_INVALID", path: "/apply/before" });
  }
  expectRule(report, { kind: "change", source: earlier, code: "CHANGE_UNKNOWN_DOCUMENT", path: "/document/id" });
});

test("unknown update keys are rejected in pending, approved and rejected records", async (t) => {
  const { validateCatalog } = await import("dsh-semantic-core");
  const { root, put } = catalog(t);
  const current = asset("orders");
  put("fields", field(1));
  put("assets", current);
  const proposal = { former_dimension: null, display_name: "Orders" };
  const sources = [
    put("changes", change(10, { proposal })),
    put("changes", change(11, {
      proposal, status: "applied", review: { by: "sample", at: at(2), outcome: "approved" },
      apply: { at: at(2), before: current, after: { ...asset("orders"), display_name: "Orders" } },
    })),
    put("changes", change(12, {
      workflow: "knowledge-proposal", document: { type: "field", id: id(1) },
      proposal: { former_dimension: null }, proposal_base: field(1), dsh_session_id: "session",
      status: "rejected", review: { by: "sample", at: at(2), outcome: "rejected" },
    })),
  ];
  const report = validateCatalog(root);
  for (const source of sources) expectRule(report, {
    kind: "change", source, code: "CHANGE_PROPOSAL_UNKNOWN_FIELD", path: "/proposal/former_dimension",
  });
});

test("catalog command accepts an explicit path and reports independent errors with exit 1", async (t) => {
  const { root, put } = catalog(t);
  const cli = fileURLToPath(new URL("../scripts/validate-catalog.mjs", import.meta.url));
  const run = promisify(execFile);
  const empty = await run(process.execPath, [cli, root]);
  assert.match(empty.stdout, /0 documents/);
  seedLinkedCatalog(put);
  const linked = await run(process.execPath, [cli, basename(root)], { cwd: dirname(root) });
  assert.match(linked.stdout, /8 documents/);
  const invalid = put("fields", "id: [1, 2\n", "broken.yaml");
  put("changes", change(12, { document: { type: "domain", id: id(2) }, proposal: { id: "different" } }));
  await Promise.all([
    assert.rejects(run(process.execPath, [cli, root]), error => {
      assert.equal(error.code, 1);
      assert.ok(error.stderr.includes(invalid));
      assert.match(error.stderr, /CATALOG_YAML/);
      assert.match(error.stderr, /PROPOSAL_IDENTITY_FIELD/);
      return true;
    }),
    assert.rejects(run(process.execPath, [cli, join(root, "missing")]), { code: 1, stderr: /CATALOG_INPUT/ }),
    assert.rejects(run(process.execPath, [cli]), { code: 1, stderr: /<catalog-root>/ }),
  ]);
});
