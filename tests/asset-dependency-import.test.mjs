import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { KnowledgeStore, validateCandidate, validateCatalog } from "dsh-semantic-core";
import { parse, stringify } from "yaml";
import { assetProposalTool } from "../packages/semantic-plugin/src/asset-proposal-tool.ts";
import { knowledgeDiscoveryTools } from "../packages/semantic-plugin/src/knowledge-discovery-tools.ts";
import { seedDocument } from "./support/seed-document.mjs";

const field = (suffix, name) => ({
  id: "01K000000000000000000000" + suffix, name, semantic_type: "identifier",
});
const existing = field("01", "existing_order_id");
const fresh = field("02", "order_id");
const another = field("03", "shop_id");
const review = { by: "catalog-owner" };
const cwd = fileURLToPath(new URL("../", import.meta.url));
const metricExample = (name) => parse(readFileSync(new URL(
  `../packages/semantic-core/schema/examples/metric/valid/${name}.yaml`, import.meta.url), "utf8"));

function setup(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "semantic-import-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  seedDocument(root, "field", existing);
  const metric = parse(readFileSync(new URL("../packages/semantic-core/schema/examples/metric/valid/atomic-order-count.yaml", import.meta.url), "utf8"));
  metric.calculation.expression = { function_id: "count", operands: [{ field_id: fresh.id }] };
  const request = (metrics = []) => ({
    dshSessionId: "session-from-host",
    rationale: "Import the order definition and its dependencies",
    asset: {
      id: "analytics.orders", kind: "table", database: "analytics",
      table_name: "orders", source_system: "mysql",
      columns: [
        { name: "id", data_type: "bigint", field_id: fresh.id },
        { name: "legacy", data_type: "bigint", field_id: existing.id },
        { name: "shop", data_type: "bigint", field_id: another.id },
        ...metrics.map((item, i) => ({ name: "measure_" + i, data_type: "bigint", metric_id: item.id })),
      ],
    },
    fields: [fresh, another], metrics,
  });
  return { root, store, metric, request };
}

function diagnostic(code) {
  return (error) => error.diagnostics?.some((item) => item.code === code);
}

function candidateFor(record) {
  return structuredClone({ asset: record.proposal, fields: record.import_fields, metrics: record.import_metrics });
}

function importTools(store) {
  const context = { agent: { session: { id: "import-session" } }, signal: new AbortController().signal };
  const check = knowledgeDiscoveryTools(store).find(tool => tool.name === "validate_knowledge_candidate");
  const submit = assetProposalTool(store);
  return {
    validate: input => check.execute(input.fields ? { kind: "asset", operation: "create", ...input } : input, context),
    submit: input => submit.execute({ ...input, rationale: "Register orders", evidence: [
      { source: "documentation", locator: "orders.md §2" },
    ] }, context),
  };
}

test("joint imports preserve numeric field codes across local IDs, resubmission and approval", async t => {
  const { store, root, request } = setup(t);
  const { validate, submit } = importTools(store);
  const { asset } = request();
  asset.columns[2].field_id = "@shop";
  const shop = { ...another, id: "@shop", name: "shop_type", semantic_type: "enum",
    enum_values: [{ value: "08" }, { value: 31, label: "Local" }] };
  const input = { asset, fields: [fresh, shop], metrics: [] };
  const check = await validate({ ...input, include_candidate: true });
  assert.ok(check.ok, JSON.stringify(check.diagnostics));
  const field = check.candidate.fields[1];
  assert.deepEqual(field.enum_values, [{ value: "08" }, { value: "31", label: "Local" }]);
  const pack = { ...check.candidate, fields: [fresh, { ...shop, id: field.id }] };
  const invalid = structuredClone(pack);
  invalid.fields[1].enum_values[1].value = 1.5;
  const failed = await validate(invalid);
  assert.equal(failed.diagnostics[0].path, "/fields/1/enum_values/1/value");
  await assert.rejects(submit(invalid), /\/fields\/1\/enum_values\/1\/value/u);
  assert.deepEqual(store.list("change"), []);
  const receipt = await submit(pack);
  assert.deepEqual(store.getAssetImport(receipt.id).record.import_fields[1], field);
  const applied = store.reviewAssetImport(receipt.id, "approve", review);
  assert.deepEqual(applied.apply.fields_after[1], field);
  assert.deepEqual(new KnowledgeStore(root).get("field", field.id), field);
  assert.equal(validateCatalog(root).ok, true);
});

test("joint preflight resolves typed local IDs without rewriting literal values or submission inputs", async t => {
  const { root, store, request, metric } = setup(t);
  const { validate, submit } = importTools(store);
  const derived = metricExample("derived-order-count");
  const ratio = metricExample("composite-order-rate");
  const rank = metricExample("window-ranking");
  metric.id = "@count";
  metric.calculation.expression.operands[0].field_id = "@order";
  derived.id = "@paid";
  derived.parent_metric_ids = ["@count"];
  derived.where.conditions[0].field_id = "@shop";
  derived.where.conditions[0].value.literal = "@order";
  ratio.id = "@ratio";
  ratio.formula.left.metric_id = "@paid";
  ratio.formula.right.metric_id = "@count";
  rank.id = "@rank";
  rank.calculation.window.partition_by = ["@shop"];
  rank.calculation.window.order_by.field_id = "@order";
  const { asset } = request([ratio, rank]);
  asset.columns[0].field_id = "@order";
  asset.columns[2].field_id = "@shop";
  const input = { asset, fields: [{ ...fresh, id: "@order", aliases: ["@shop"] },
    { ...another, id: "@shop", description: "@count" }], metrics: [ratio, rank, derived, metric] };
  const original = structuredClone(input);
  const check = await validate({ ...input, include_candidate: true });
  assert.ok(check.ok, JSON.stringify(check.diagnostics));
  const { candidate } = check;
  assert.equal(check.local_ids["@order"], candidate.fields[0].id);
  assert.equal(check.local_ids["@paid"], candidate.metrics[2].id);
  const [order, shop] = candidate.fields;
  const [rate, window, paid, count] = candidate.metrics;
  assert.deepEqual(candidate.asset.columns.map(c => c.field_id ?? c.metric_id), [order.id, existing.id, shop.id, rate.id, window.id]);
  assert.deepEqual(order.aliases, ["@shop"]);
  assert.equal(shop.description, "@count");
  assert.equal(paid.where.conditions[0].value.literal, "@order");
  assert.equal(paid.where.conditions[0].field_id, shop.id);
  assert.deepEqual(paid.parent_metric_ids, [count.id]);
  assert.equal(count.calculation.expression.operands[0].field_id, order.id);
  assert.equal(rate.formula.left.metric_id, paid.id);
  assert.equal(rate.formula.right.metric_id, count.id);
  assert.equal(window.calculation.window.order_by.field_id, order.id);
  assert.deepEqual(window.calculation.window.partition_by, [shop.id]);
  assert.deepEqual(input, original);
  const next = await validate({ ...input, include_candidate: true });
  assert.notEqual(next.candidate.fields[0].id, order.id);
  await assert.rejects(submit(input), /\/fields|\/asset/u);
  assert.deepEqual(store.list("change"), []);
  const receipt = await submit(candidate);
  const { record } = store.getAssetImport(receipt.id);
  assert.deepEqual(candidateFor(record), candidate);
  await assert.rejects(submit(candidate), /ASSET_CREATION_PENDING/u);
  assert.equal(store.list("change").length, 1);
  assert.equal(store.reviewAssetImport(receipt.id, "approve", review).status, "applied");
  assert.equal(validateCatalog(root).ok, true);
});

test("local IDs cannot mask duplicate, missing, wrong-type or cyclic references", async t => {
  const { store, request, metric } = setup(t);
  const { validate } = importTools(store);
  metric.id = "@m";
  const { asset, fields, metrics } = request([metric]);
  const pack = { asset, fields, metrics };
  const duplicate = await validate({ ...pack, metrics: [metric, { ...metric, name: "Other" }] });
  assert.equal(duplicate.diagnostics[0].code, "DUPLICATE_LOCAL_ID");
  assert.equal(duplicate.diagnostics[0].path, "/metrics/1/id");
  const sameLabel = await validate({ ...pack, fields: [{ ...fresh, id: "@m" }, another] });
  assert.equal(sameLabel.diagnostics[0].code, "DUPLICATE_LOCAL_ID");
  const invalid = await validate({ ...pack, metrics: [{ ...metric, id: "@bad name" }] });
  assert.equal(invalid.diagnostics[0].code, "INVALID_LOCAL_ID");
  const wrong = structuredClone(pack);
  wrong.asset.columns[0].field_id = "@m";
  const first = { ...metricExample("derived-order-count"), id: "@m", parent_metric_ids: ["@other"] };
  const missing = await validate({ ...wrong, metrics: [first] });
  assert.deepEqual(missing.diagnostics.map(d => [d.code, d.path]), [
    ["INVALID_LOCAL_REFERENCE", "/asset/columns/0/field_id"],
    ["INVALID_LOCAL_REFERENCE", "/metrics/0/parent_metric_ids/0"],
  ]);
  const cycle = await validate({ ...pack, metrics: [first, { ...first, name: "Tier", id: "@other", parent_metric_ids: ["@m"] }] });
  assert.ok(cycle.diagnostics.some(item => item.code === "METRIC_DEPENDENCY_CYCLE"));
  assert.equal((await validate({ kind: "metric", operation: "create", metric })).ok, false);
  const batch = await validate({ entries: [{ key: "outside", kind: "field", operation: "create", field: { ...fresh, id: "@order" } }] });
  assert.equal(batch.items[0].ok, false);
  assert.deepEqual(store.list("change"), []);
});

test("joint preflight resolves a chain in input order and rechecks live dependencies on submission", async t => {
  const { store, root, metric, request } = setup(t);
  const { validate, submit } = importTools(store);
  const derived = metricExample("derived-order-count");
  // A metric with a new input can obtain an ID, but is not independently valid.
  const { id, ...definition } = metric;
  const standalone = await validate({ kind: "metric", operation: "create", metric: definition });
  assert.equal(standalone.ok, false);
  assert.equal(standalone.diagnostics[0].relatedId, fresh.id);
  metric.id = standalone.document.id;
  derived.parent_metric_ids = [metric.id];
  const reused = { ...metric, id: field("06").id, name: "Previous orders",
    calculation: { type: "aggregate", expression: { function_id: "count", operands: [{ field_id: existing.id }] } } };
  seedDocument(root, "metric", reused);
  const { asset, fields } = request([derived, reused]);
  asset.columns.splice(0, 2); // fresh is used only through derived -> metric, existing through reused and derived.
  const input = { asset, fields: [{ ...fresh, aliases: { item: "0012" } }, another], metrics: [derived, metric] };
  const expected = { ...input, fields: [{ ...fresh, aliases: ["0012"] }, another] };
  const lock = join(root, ".write-lock");
  mkdirSync(lock);
  const check = await validate({ ...input, include_candidate: true });
  assert.ok(check.ok, JSON.stringify(check.diagnostics));
  assert.deepEqual(check.document, { type: "asset", id: asset.id });
  assert.deepEqual(check.candidate, expected);
  assert.deepEqual(check.dependencies.map(item => item.id), [existing.id, reused.id]);
  assert.equal((await validate(input)).candidate, undefined);
  const occupied = await validate({ ...input, fields: [...input.fields, existing] });
  assert.ok(occupied.diagnostics.some(item => item.code === "ASSET_IMPORT_TARGET_EXISTS" && item.path === "/fields/2/id"));
  assert.deepEqual(store.list("change"), []);
  assert.deepEqual(store.list("field"), [existing]);
  rmdirSync(lock);

  const source = join(root, "fields", existing.id + ".yaml");
  rmSync(source);
  await assert.rejects(submit(check.candidate), /ASSET_IMPORT_DEPENDENCY_UNAVAILABLE.*\/metrics\/0\/where\/conditions\/0\/field_id/u);
  assert.deepEqual(store.list("change"), []);
  writeFileSync(source, stringify({ ...existing, name: "revised" }));
  const receipt = await submit(check.candidate);
  assert.equal(receipt.status, "pending");
  const { record } = store.getAssetImport(receipt.id);
  assert.deepEqual(candidateFor(record), expected);
  assert.equal(record.import_dependencies[0].name, "revised");
  assert.equal(record.dsh_session_id, "import-session");
  assert.equal(record.evidence[0].locator, "orders.md §2");
  const pending = await validate(input);
  assert.equal(pending.diagnostics[0].path, "/asset/id");
  assert.ok(pending.diagnostics[0].message.includes(receipt.id));
  const applied = store.reviewAssetImport(receipt.id, "approve", review);
  assert.deepEqual(applied.apply.import_dependencies, record.import_dependencies);
  assert.deepEqual(applied.apply.metrics_after, expected.metrics);
  assert.equal(validateCatalog(root).ok, true);
});

test("joint preflight locates invalid members and dependencies without changing independent checks", async t => {
  const { store, metric, request } = setup(t);
  const { validate } = importTools(store);
  const derived = metricExample("derived-order-count");
  const { asset, fields, metrics } = request([derived, metric]);
  const pack = { asset, fields, metrics };
  const cases = [
    ["/fields", "ASSET_IMPORT_INPUT", input => input.fields = []],
    ["/fields/1/semantic_type", "enum", input => input.fields[1].semantic_type = "bogus"],
    ["/metrics/1/id", "ASSET_IMPORT_DUPLICATE_MEMBER", input => input.metrics[1].id = derived.id],
    ["/metrics/2", "ASSET_IMPORT_UNUSED_MEMBER", input => input.metrics.push({ ...metric, id: field("09").id })],
    ["/asset/columns/0/field_id", "ASSET_IMPORT_DEPENDENCY_UNAVAILABLE", input => input.asset.columns[0].field_id = metric.id],
    ["/metrics/1/calculation/expression/operands/0/field_id", "ASSET_IMPORT_DEPENDENCY_UNAVAILABLE",
      input => input.metrics[1].calculation.expression.operands[0].field_id = field("09").id],
    ["/metrics/0/parent_metric_ids/0", "METRIC_DEPENDENCY_CYCLE", input =>
      input.metrics[1] = { ...derived, id: metric.id, name: "Other", parent_metric_ids: [derived.id] }],
    ["/fields/1/id", "DUPLICATE_KNOWLEDGE", input => input.fields[1] = { ...fresh, id: another.id }],
    ["/fields/1/id", "ASSET_IMPORT_TARGET_EXISTS", input => {
      input.fields[1] = existing;
      input.asset.columns[2].field_id = existing.id;
    }],
  ];
  for (const [path, code, mutate] of cases) {
    const input = structuredClone(pack);
    mutate(input);
    const result = await validate({ ...input, include_candidate: true });
    assert.equal(result.ok, false, path);
    assert.equal(result.candidate, undefined);
    assert.ok(result.diagnostics.some(item => item.path === path && item.code === code), JSON.stringify(result.diagnostics));
  }
  await assert.rejects(validate({ ...pack, entries: [] }), /entries/u);
  assert.equal((await validate({ asset, fields })).ok, false, "Missing referenced metrics still fail the joint check");
  await assert.rejects(validate({ ...pack, rationale: "premature" }), /rationale/u);
  await assert.rejects(validate({ ...pack, kind: "asset", operation: "update" }), /asset|fields/u);
  const { items } = await validate({ entries: [
    { key: "first", kind: "field", operation: "create", field: fresh },
    { key: "asset", kind: "asset", operation: "create", asset },
    { key: "package", kind: "asset", operation: "create", ...pack },
  ] });
  assert.deepEqual(items.map(({ ok }) => ok), [true, false, false]);
  assert.ok(items[1].diagnostics.some(item => item.code === "CATALOG_MISSING_FIELD" && item.relatedId === fresh.id));
  assert.deepEqual(store.list("change"), []);
});

test("joint preflight separates similar members from pending duplicates and never auto-approves", async t => {
  const { store, root, request } = setup(t);
  const { validate, submit } = importTools(store);
  const { asset, metrics } = request();
  const description = "Order identifier in the legacy daily shipment reconciliation report";
  const fields = [{ ...fresh, description }, another];
  seedDocument(root, "field", { ...field("06", "order_no"), description });
  const pending = store.submitAssistantKnowledgeProposal({ kind: "field", operation: "create",
    document: { ...another, id: field("07").id }, proposer: "dsh-assistant", dshSessionId: "other", rationale: "Shop" }).record;
  store.saveAutoReviewPolicy({ enabled: true }, null, { ...review, owner: true });
  const input = { asset, fields, metrics };
  const conflict = await validate(input);
  assert.ok(conflict.diagnostics.some(item => item.path === "/fields/1/id" && item.relatedId === pending.document.id &&
    item.message.includes(pending.id)));
  assert.equal(conflict.warnings[0].candidateId, fresh.id);
  const local = structuredClone(input);
  local.asset.columns[0].field_id = local.fields[0].id = "@order";
  local.asset.columns[2].field_id = local.fields[1].id = "@shop";
  const failed = await validate({ ...local, include_candidate: true });
  assert.equal(failed.ok, false);
  assert.equal(failed.local_ids["@order"], failed.warnings[0].candidateId);
  assert.deepEqual(Object.keys(failed.local_ids), ["@order"]);
  assert.equal(failed.diagnostics[0].relatedId, pending.document.id);
  store.reviewKnowledgeProposal("field", pending.id, review, "rejected");
  const notice = await validate(local);
  assert.equal(notice.ok, true);
  assert.equal(notice.local_ids["@order"], notice.warnings[0].candidateId);
  const check = await validate(input);
  assert.ok(check.ok);
  assert.equal(check.warnings[0].code, "POSSIBLE_DUPLICATE");
  assert.equal(store.list("change").length, 1);
  assert.equal(store.get("asset", asset.id), undefined);
  const accepted = await submit(input);
  assert.equal(accepted.status, "automatic-applied");
  assert.equal(accepted.verification.verified, true);
  assert.deepEqual(accepted.verification.approved.map(item => item.id), [asset.id, ...input.fields.map(f => f.id), ...input.metrics.map(m => m.id)]);
  assert.deepEqual(accepted.warnings, check.warnings);
  assert.equal(store.listDocumentHistory("asset", asset.id)[0].id, accepted.id);
  assert.equal(validateCatalog(root).ok, true);
});

test("previews and confirms a field-only edit that removes every draft", (t) => {
  const { root, store, request } = setup(t);
  const record = store.submitAssetImport(request());
  const candidate = candidateFor(record);
  for (const column of candidate.asset.columns) column.field_id = existing.id;
  const preview = store.previewAssetImport(record.id, candidate);
  assert.deepEqual(preview.diagnostics, []);
  assert.deepEqual(preview.members.map(({ type }) => type), ["asset"]);
  assert.deepEqual(preview.removed.map(({ id }) => id), [fresh.id, another.id]);
  assert.deepEqual(preview.dependencies.map(({ current }) => current?.id), [existing.id]);
  assert.deepEqual(store.getAssetImport(record.id).record, record);
  assert.deepEqual(store.getAssetImport(record.id).members.map(({ type }) => type), ["field", "field", "asset"]);
  assert.throws(() => store.reviewAssetImport(record.id, "approve", { ...review, candidate }),
    diagnostic("ASSET_IMPORT_CONFIRMATION_CHANGED"));
  assert.throws(() => store.reviewAssetImport(record.id, "approve", {
    ...review, candidate: { ...candidate, asset: { ...candidate.asset, display_name: "Other" } }, confirmation: preview.confirmation,
  }), diagnostic("ASSET_IMPORT_CONFIRMATION_CHANGED"));
  const applied = store.reviewAssetImport(record.id, "approve", { ...review, candidate, confirmation: preview.confirmation });
  assert.equal(applied.review.outcome, "approved_with_edits");
  assert.deepEqual(applied.proposal, record.proposal);
  assert.deepEqual(applied.apply.after, candidate.asset);
  assert.deepEqual(applied.apply.fields_after, []);
  const [checked] = store.verifyKnowledgeChanges([record.id]).items;
  assert.equal(checked.verified, true);
  assert.deepEqual(checked.approved, [{ ...record.document, comparison: "match" }]);
  assert.equal(validateCandidate("change", applied).ok, true);
  assert.equal(validateCandidate("change", { ...applied, review: { ...applied.review, outcome: "approved" } }).ok, false);
  assert.deepEqual(store.listDocumentHistory("field", fresh.id), []);
  assert.deepEqual(store.listDocumentHistory("asset", record.document.id), [applied]);
  assert.deepEqual(store.getAssetImport(record.id).removed, preview.removed);
  assert.equal(validateCatalog(root).ok, true);
  assert.throws(() => store.reviewAssetImport(record.id, "approve", { ...review, candidate: candidateFor(record) }),
    diagnostic("ASSET_IMPORT_REVIEW_CONFLICT"));
  assert.deepEqual(store.reviewAssetImport(record.id, "approve", review), applied);
});

test("reports candidate identity violations and broken typed references at the member path", (t) => {
  const { store, metric, request } = setup(t);
  const record = store.submitAssetImport(request([metric]));
  const cases = [
    ["/candidate/asset/id", (candidate) => Object.assign(candidate.asset, { id: "analytics.other", table_name: "other" })],
    ["/candidate/fields/0/id", (candidate) => candidate.fields[0].id = existing.id],
    ["/columns/0/field_id", (candidate) => candidate.asset.columns[0].field_id = metric.id],
    ["/calculation/expression/operands/0/field_id", (candidate) => candidate.metrics[0].calculation.expression.operands[0].field_id = "01K00000000000000000000099"],
  ];
  for (const [path, mutate] of cases) {
    const candidate = candidateFor(record);
    mutate(candidate);
    assert.ok(store.previewAssetImport(record.id, candidate).diagnostics.some((issue) => issue.path === path), path);
  }
  assert.deepEqual(store.getAssetImport(record.id).record, record);
});

test("keeps shared calculation, filter and window fields when a result branch switches to reuse", (t) => {
  const { root, store, metric, request } = setup(t);
  const branchField = field("20", "branch_only");
  const filtered = metricExample("derived-order-count");
  filtered.where.conditions[0].field_id = another.id;
  const composite = metricExample("composite-order-rate");
  const window = metricExample("window-ranking");
  window.calculation.window.partition_by = [another.id];
  window.calculation.window.order_by.field_id = fresh.id;
  const branch = { ...metric, id: field("21").id, name: "Branch total",
    calculation: { type: "aggregate", expression: { function_id: "count", operands: [{ field_id: branchField.id }] } } };
  const published = { ...metric, id: field("22").id, name: "Published total",
    calculation: { type: "aggregate", expression: { function_id: "count", operands: [{ field_id: existing.id }] } } };
  const publishedDerived = { ...filtered, id: field("23").id, name: "Published filtered total",
    parent_metric_ids: [published.id], where: metricExample("derived-order-count").where };
  seedDocument(root, "metric", published);
  seedDocument(root, "metric", publishedDerived);
  const input = request([metric, branch, filtered, window, composite]);
  input.fields.push(branchField);
  const record = store.submitAssetImport(input);
  const candidate = candidateFor(record);
  candidate.asset.columns.find(({ name }) => name === "measure_1").metric_id = publishedDerived.id;
  candidate.asset.columns = candidate.asset.columns.filter(({ name }) => !["id", "shop", "measure_0", "measure_2"].includes(name));
  candidate.fields[0].description = "Edited count input";
  candidate.metrics[2].description = "Edited derived definition";
  const preview = store.previewAssetImport(record.id, candidate);
  assert.deepEqual(preview.diagnostics, []);
  assert.deepEqual(preview.removed.map(({ id }) => id), [branchField.id, branch.id]);
  const findMetric = documentId => store.listPendingChanges({ status: "open", kind: "metric", documentId });
  assert.deepEqual(findMetric(branch.id).changes.map(item => item.id), [record.id]);
  assert.deepEqual(preview.members.map(({ id }) => id),
    [fresh.id, another.id, metric.id, filtered.id, window.id, composite.id, record.document.id]);
  assert.deepEqual(preview.dependencies.map(({ current }) => current.id), [existing.id, published.id, publishedDerived.id]);

  const publishedPath = join(root, "metrics", published.id + ".yaml");
  writeFileSync(publishedPath, stringify({ ...published, description: "Changed after preview" }));
  assert.throws(() => store.reviewAssetImport(record.id, "approve", { ...review, candidate, confirmation: preview.confirmation }),
    (error) => error.diagnostics?.some(({ source, path, relatedId }) => source === publishedDerived.id &&
      path === "/parent_metric_ids/0" && relatedId === published.id));
  assert.equal(store.getAssetImport(record.id).record.status, "pending");
  const next = store.previewAssetImport(record.id, candidate);
  assert.notEqual(next.confirmation, preview.confirmation);
  const applied = store.reviewAssetImport(record.id, "approve", { ...review, candidate, confirmation: next.confirmation });
  assert.equal(applied.apply.fields_after[0].description, candidate.fields[0].description);
  assert.equal(applied.apply.metrics_after.find(({ id }) => id === filtered.id).description, candidate.metrics[2].description);
  assert.deepEqual(store.listDocumentHistory("metric", branch.id), []);
  assert.deepEqual(store.listDocumentHistory("metric", filtered.id), [applied]);
  assert.equal(validateCatalog(root).ok, true);
  writeFileSync(join(root, "changes", applied.id + ".yaml"), JSON.stringify({ ...applied, status: "applying" }));
  assert.equal(findMetric(branch.id).total, 0);
  assert.equal(findMetric(publishedDerived.id).total, 0);
  assert.deepEqual(findMetric(filtered.id).changes.map(item => item.id), [record.id]);
});

test("rejects a cycle in the edited metric branch", (t) => {
  const { store, metric, request } = setup(t);
  const first = metricExample("derived-order-count");
  const second = { ...first, id: field("24").id, name: "Another tier", parent_metric_ids: [first.id] };
  second.where = structuredClone(first.where);
  second.where.conditions[0].field_id = another.id;
  const record = store.submitAssetImport(request([metric, first, second]));
  const candidate = candidateFor(record);
  candidate.metrics[1].parent_metric_ids = [second.id];
  assert.ok(store.previewAssetImport(record.id, candidate).diagnostics.some(({ code, path }) =>
    code === "METRIC_DEPENDENCY_CYCLE" && path === "/parent_metric_ids/0"));
});

test("a published definition cannot reuse a draft through a broken live reference", async (t) => {
  const { root, store, metric, request } = setup(t);
  const record = store.submitAssetImport(request());
  const candidate = candidateFor(record);
  candidate.asset.columns.push({ name: "total", data_type: "bigint", metric_id: metric.id });
  const path = join(root, "metrics", metric.id + ".yaml");
  writeFileSync(path, stringify(metric));
  const preview = store.previewAssetImport(record.id, candidate);
  assert.equal(preview.confirmation, undefined);
  const broken = ({ code, source, path, relatedId }) => code === "ASSET_IMPORT_DEPENDENCY_UNAVAILABLE" &&
    source === metric.id && path === "/calculation/expression/operands/0/field_id" && relatedId === fresh.id;
  assert.ok(preview.diagnostics.some(broken));
  assert.equal(store.getAssetImport(record.id).record.status, "pending");
  const empty = setup(t);
  seedDocument(empty.root, "metric", metric);
  const { validate, submit } = importTools(empty.store);
  assert.ok((await validate(candidate)).diagnostics.some(broken));
  await assert.rejects(submit(candidate), /ASSET_IMPORT_DEPENDENCY_UNAVAILABLE/u);
  assert.deepEqual(empty.store.list("change"), []);
});

test("validates recorded import outcomes, member identities and paths", (t) => {
  const { root, store, request } = setup(t);
  const record = store.submitAssetImport(request());
  const candidate = candidateFor(record);
  candidate.asset.columns[0].field_id = existing.id;
  const { confirmation } = store.previewAssetImport(record.id, candidate);
  const applied = store.reviewAssetImport(record.id, "approve", { ...review, candidate, confirmation });
  assert.equal(validateCandidate("change", applied).ok, true);
  const invalid = [
    (record) => record.review.outcome = "approved",
    (record) => record.apply.fields_after.push(fresh),
    (record) => record.apply.fields_after[0].id = existing.id,
    (record) => record.apply.import_targets[0].file = "different.yaml",
    (record) => record.apply.after.columns[0].field_id = fresh.id,
    (record) => record.apply.import_dependencies.push({ ...record.apply.import_dependencies[0], id: field("29").id }),
  ];
  const path = join(root, "changes", applied.id + ".yaml");
  const unmarked = { ...record, workflow: undefined };
  assert.equal(validateCandidate("change", unmarked).ok, false);
  const unsupported = { ...applied, workflow: undefined, apply: { ...applied.apply, import_targets: undefined } };
  assert.equal(validateCandidate("change", unsupported).ok, false);
  writeFileSync(path, stringify(unsupported));
  assert.equal(validateCatalog(root).ok, false);
  assert.throws(() => new KnowledgeStore(root).getAssetImport(applied.id));
  for (const mutate of invalid) {
    const forged = structuredClone(applied);
    mutate(forged);
    writeFileSync(path, stringify(forged));
    assert.ok(validateCatalog(root).diagnostics.some(({ code }) => code === "ASSET_IMPORT_RECOVERY_CONFLICT"));
  }
  assert.equal(validateCandidate("change", { ...applied,
    apply: { ...applied.apply, import_targets: [] } }).ok, false);
  assert.equal(validateCandidate("change", { ...applied,
    apply: { ...applied.apply, fields_after: undefined } }).ok, false);
  writeFileSync(path, stringify(applied));
  assert.equal(validateCatalog(root).ok, true);
});

test("auto-approves a verified asset import as one audited change", (t) => {
  const { root, store, metric, request } = setup(t);
  const policy = store.saveAutoReviewPolicy({ enabled: true }, null, { ...review, owner: true });
  const { record, diagnostics } = store.submitAssistantAssetImport(request([metric]));
  assert.deepEqual(diagnostics, []);
  assert.equal(record.status, "applied");
  assert.equal(record.review.policy.version, policy.version);
  assert.equal(record.review.automatic, true);
  assert.deepEqual(record.apply.import_dependencies, record.import_dependencies);
  assert.deepEqual(store.get("field", fresh.id), fresh);
  assert.deepEqual(store.get("metric", metric.id), metric);
  assert.equal(store.listWorkbenchChanges().length, 1);
  assert.equal(validateCatalog(root).ok, true);
});

test("submits, previews and approves field-only and metric bundles as one change each", async (t) => {
  for (const withMetric of [false, true]) await t.test(String(withMetric), (t) => {
    const { root, store, metric, request } = setup(t);
    const record = store.submitAssetImport(request(withMetric ? [metric] : []));
    assert.equal(record.dsh_session_id, "session-from-host");
    assert.equal(record.import_metrics.length, Number(withMetric));
    assert.equal(record.import_dependencies[0].id, existing.id);
    assert.equal(store.getAssetCreation(record.id), undefined);
    assert.equal(store.get("field", fresh.id), undefined);
    const preview = store.getAssetImport(record.id);
    assert.deepEqual(preview.dependencies[0].before, preview.dependencies[0].current);
    assert.equal(preview.members.length, 3 + Number(withMetric));
    assert.deepEqual(preview.diagnostics, []);
    const applied = store.reviewAssetImport(record.id, "approve", review);
    assert.deepEqual(applied.apply.fields_after, [fresh, another]);
    assert.deepEqual(applied.apply.import_dependencies, record.import_dependencies);
    assert.equal(applied.apply.metrics_after.length, Number(withMetric));
    assert.deepEqual(store.listDocumentHistory("field", fresh.id), [applied]);
    assert.deepEqual(store.reviewAssetImport(record.id, "approve", { by: "another-owner" }), applied);
    assert.equal(store.list("change").length, 1);
    assert.equal(validateCatalog(root).ok, true, JSON.stringify(validateCatalog(root).diagnostics));
  });
});

test("requires a fresh confirmation of changed evidence and rejects occupied targets without writes", (t) => {
  const { root, store, request } = setup(t);
  const record = store.submitAssetImport(request());
  const path = join(root, "fields", existing.id + ".yaml");
  writeFileSync(path, stringify({ ...existing, name: "renamed" }));
  assert.throws(() => store.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_DEPENDENCY_CHANGED"));
  const { confirmation, dependencies } = store.getAssetImport(record.id);
  assert.equal(dependencies[0].current.name, "renamed");
  writeFileSync(path, stringify(existing));
  assert.throws(() => store.reviewAssetImport(record.id, "approve", { ...review, confirmation }),
    diagnostic("ASSET_IMPORT_DEPENDENCY_CHANGED"));
  writeFileSync(path, stringify({ ...existing, name: "renamed_again" }));
  assert.throws(() => store.reviewAssetImport(record.id, "approve", { ...review, confirmation }), diagnostic("ASSET_IMPORT_DEPENDENCY_CHANGED"));
  const next = store.getAssetImport(record.id);
  assert.notEqual(confirmation, next.confirmation);
  const target = join(root, "fields", another.id + ".yaml");
  mkdirSync(target);
  assert.throws(() => store.reviewAssetImport(record.id, "approve", { ...review, confirmation: next.confirmation }),
    diagnostic("STORAGE_PATH_OCCUPIED"));
  assert.equal(store.getAssetImport(record.id).record.status, "pending");
  assert.equal(store.get("field", fresh.id), undefined);
  rmdirSync(target);
  const applied = store.reviewAssetImport(record.id, "approve", { ...review, confirmation: next.confirmation });
  assert.deepEqual(applied.apply.import_dependencies, next.dependencies.map(({ current }) => current));
});

test("rejects invalid imports and requires the correct review workflow", (t) => {
  const { store, request } = setup(t);
  assert.throws(() => store.submitAssetImport({ ...request(), dshSessionId: "" }), diagnostic("ASSET_IMPORT_INPUT"));
  assert.throws(() => store.submitAssetImport({ ...request(), fields: [] }), diagnostic("ASSET_IMPORT_INPUT"));
  assert.throws(() => store.submitAssetImport({ ...request(), fields: [fresh, fresh, another] }), diagnostic("ASSET_IMPORT_DUPLICATE_MEMBER"));
  assert.throws(() => store.submitAssetImport({ ...request(), fields: [fresh, another, field("04", "unused")] }),
    diagnostic("ASSET_IMPORT_UNUSED_MEMBER"));
  const record = store.submitAssetImport(request());
  assert.throws(() => store.approveAssetCreation(record.id, review), diagnostic("ASSET_CREATION_NOT_FOUND"));
  const rejected = store.reviewAssetImport(record.id, "reject", review);
  assert.equal(rejected.status, "rejected");
  assert.equal(store.get("asset", record.document.id), undefined);
});

test("joint creation reports damaged and conflicting member files instead of recommending reuse", t => {
  const { store, request, root } = setup(t);
  const path = join(root, "fields", fresh.id + ".yaml");
  const check = code => {
    assert.throws(() => store.submitAssetImport(request()), error =>
      error.diagnostics.some(item => item.code === code || item.keyword === code) && !error.message.includes("published"));
    assert.equal(readdirSync(join(root, "changes")).length, 0);
  };
  writeFileSync(path, "{broken");
  check("CATALOG_YAML");
  writeFileSync(path, stringify({ ...fresh, unexpected: "bogus" }));
  check("additionalProperties");
  writeFileSync(path, stringify(fresh));
  writeFileSync(join(root, "fields", fresh.id + ".yml"), stringify(fresh));
  check("STORAGE_DUPLICATE_ID");
});

const run = promisify(execFile);

async function interrupt(root, submission, stage) {
  await assert.rejects(run(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { basename, dirname } from "node:path";
    import { KnowledgeStore } from "dsh-semantic-core";
    const [root, input, stage] = process.argv.slice(1);
    const link = fs.linkSync;
    let publishes = 0;
    fs.linkSync = (from, to) => {
      if (basename(dirname(to)) !== "changes" && ++publishes === Number(stage)) process.exit(42);
      return link(from, to);
    };
    const rename = fs.renameSync;
    let replacements = 0;
    fs.renameSync = (from, to) => {
      if (stage === "audit" && ++replacements === 2) process.exit(42);
      return rename(from, to);
    };
    syncBuiltinESMExports();
    const store = new KnowledgeStore(root);
    const submission = JSON.parse(input);
    if (typeof submission === "string") store.reviewAssetImport(submission, "approve", { by: "original-owner" });
    else if (submission.candidate) store.reviewAssetImport(submission.id, "approve", { ...submission, by: "original-owner" });
    else store.submitAssistantAssetImport(submission);
  `, root, JSON.stringify(submission), stage], { cwd }), { code: 42 });
  rmdirSync(join(root, ".write-lock"));
}

test("publication checks isolate damaged files, compare every approved member and never settle on read", async t => {
  const { root, store, metric, request } = setup(t);
  const tool = knowledgeDiscoveryTools(store).find(tool => tool.name === "get_knowledge_change");
  const ctx = { agent: { session: { id: "another-session" } }, signal: new AbortController().signal };
  const verify = ids => tool.execute({ view: "verify", ids }, ctx);
  const pending = store.submitAssetImport(request([metric]));
  const { id } = pending;
  const missing = "missing";
  const corrupt = "01K00000000000000000000009";
  const bad = join(root, "changes", corrupt + ".yaml");
  writeFileSync(bad, "bad: [");
  const mixed = (await verify([corrupt, missing, id])).items;
  assert.deepEqual(mixed.map(item => [item.id, item.read]), [[corrupt, "error"], [missing, "not_found"], [id, "ok"]]);
  assert.equal(mixed[2].status, "pending");
  assert.equal(mixed[2].dsh_session_id, pending.dsh_session_id);
  assert.equal(mixed[2].comparison, "not_applied");
  assert.equal(mixed[2].rationale, undefined);
  assert.equal(mixed[2].verified, false);
  await assert.rejects(verify([id, id]), /distinct/);
  await assert.rejects(verify(Array.from({ length: 51 }, (_, i) => String(i))), /50/);
  await assert.rejects(tool.execute({ id, ids: [id] }, ctx), /id alone/);
  rmSync(bad);
  const applied = store.reviewAssetImport(id, "approve", review);
  const recordFile = join(root, "changes", id + ".yaml");
  const check = async () => (await verify([id])).items[0];
  const initial = await check();
  assert.equal(initial.verified, true);
  assert.equal(initial.compared, 4);
  assert.equal(initial.comparison, "match");
  assert.equal(initial.exceptions, undefined);
  writeFileSync(recordFile, stringify({ ...applied, status: "applying" }));
  const unsettled = await check();
  assert.equal(unsettled.status, "applying");
  assert.equal(unsettled.verified, false);
  assert.equal(unsettled.comparison, "unsettled");
  assert.deepEqual(unsettled.exceptions.map(item => item.id), [applied.document.id, fresh.id, another.id, metric.id]);
  assert.ok(unsettled.exceptions.every(item => item.comparison === "match" && item.applying.includes(id)));
  assert.equal(store.getKnowledgeChange(id).change.status, "applying");
  writeFileSync(recordFile, stringify(applied));
  const revision = store.submitKnowledgeProposal({ kind: "field", operation: "update", documentId: another.id,
    before: { description: null }, proposal: { description: "updated" },
    proposer: "dsh-assistant", dshSessionId: "correction", rationale: "correct definition" });
  store.reviewKnowledgeProposal("field", revision.id, review, "approved");
  const revised = await check();
  assert.equal(revised.status, "applied");
  assert.equal(revised.verified, false);
  assert.equal(revised.comparison, "revised");
  assert.deepEqual(revised.exceptions, [{ type: "field", id: another.id, comparison: "different", later: [revision.id] }]);
  const path = join(root, "fields", fresh.id + ".yaml");
  writeFileSync(path, stringify({ ...fresh, description: "unrecorded" }));
  const different = await check();
  assert.equal(different.status, "applied");
  assert.equal(different.verified, false);
  assert.equal(different.comparison, "unverified");
  assert.equal(different.detail_required, true);
  assert.equal(different.exceptions[0].comparison, "different");
  assert.equal(different.exceptions[0].later, undefined);
  assert.deepEqual(different.exceptions[1].later, [revision.id]);
  writeFileSync(path, "id: [");
  assert.equal((await check()).exceptions.find(item => item.id === fresh.id).comparison, "error");
  rmSync(path);
  assert.equal((await check()).exceptions.find(item => item.id === fresh.id).comparison, "not_found");
  const [assetFile] = readdirSync(join(root, "assets"));
  rmSync(join(root, "assets", assetFile));
  const absent = await check();
  assert.equal(absent.status, "applied");
  assert.equal(absent.exceptions[0].comparison, "not_found");
  const historical = (await tool.execute({ view: "review", ids: [id] }, ctx)).items[0];
  assert.equal(historical.basis, "apply");
  assert.deepEqual(historical.diff[0].after, applied.apply.after);
  assert.deepEqual(historical.members.fields, applied.apply.fields_after);
  mkdirSync(join(root, ".write-lock"));
  assert.equal((await check()).diagnostics[0].code, "CATALOG_BUSY");
});

test("batch review keeps final import members and identifies approval edits by member ID", async t => {
  const { store, request, metric } = setup(t);
  const record = store.submitAssetImport(request([metric]));
  const tool = knowledgeDiscoveryTools(store).find(tool => tool.name === "get_knowledge_change");
  const ctx = { agent: { session: { id: "reviewer" } }, signal: new AbortController().signal };
  const read = async () => (await tool.execute({ view: "review", ids: [record.id] }, ctx)).items[0];
  const pending = await read();
  assert.equal(pending.basis, "proposal");
  assert.deepEqual(pending.members.fields, [fresh, another]);
  const candidate = candidateFor(record);
  candidate.asset.columns[2].field_id = existing.id;
  candidate.fields[0].description = "Published ID";
  const { confirmation } = store.previewAssetImport(record.id, candidate);
  const approved = store.reviewAssetImport(record.id, "approve", { ...review, candidate, confirmation });
  const result = await read();
  assert.equal(result.review.outcome, "approved_with_edits");
  assert.deepEqual(result.diff, [{ path: "", after: approved.apply.after }]);
  assert.deepEqual(result.members, { fields: [candidate.fields[0]], metrics: [metric] });
  assert.deepEqual(result.approval_edits.diff, [
    { path: "/columns/2/field_id", columnName: "shop", before: another.id, after: existing.id },
  ]);
  assert.deepEqual(result.approval_edits.members, [
    { type: "field", id: fresh.id, diff: [{ path: "/description", after: "Published ID" }] },
    { type: "field", id: another.id, removed: true },
  ]);
  assert.equal(result.rationale, record.rationale);
  assert.equal(result.basis, "apply");
});

test("long evidence stays in the audit without displacing verification or later IDs", async t => {
  const { store, request } = setup(t);
  const detail = "长".repeat(26000);
  const { id } = store.submitAssetImport({ ...request(), evidence: [{ source: "documentation", detail }] });
  const tool = knowledgeDiscoveryTools(store).find(tool => tool.name === "get_knowledge_change");
  const ctx = { agent: { session: { id: "history" } }, signal: new AbortController().signal };
  const args = { ids: [id, "absent"], view: "verify" };
  const receipt = await tool.execute(args, ctx);
  assert.deepEqual(receipt.items.map(item => item.read), ["ok", "not_found"]);
  assert.equal(receipt.items[0].status, "pending");
  assert.equal(receipt.items[0].evidence, undefined);
  assert.ok(Buffer.byteLength(tool.output.render(args, receipt)[0].text) < 1024);
  const batch = { ids: [id, ...Array.from({ length: 49 }, (_, i) => "absent-" + i)], view: "review" };
  const limited = await tool.execute(batch, ctx);
  assert.deepEqual(limited.items.map(row => row.id), batch.ids);
  assert.equal(limited.items[0].detail_required, true);
  assert.deepEqual(limited.items[0].omitted, ["evidence"]);
  assert.equal(limited.items[0].rationale, request().rationale);
  assert.deepEqual(limited.items[0].diff[0].after, request().asset);
  assert.equal(limited.items.at(-1).read, "not_found");
  const text = tool.output.render(batch, limited)[0].text;
  assert.ok(text.length < 49984 && Buffer.byteLength(text) <= 64 * 1024);
  assert.match(text, /省略.*id 单查/u);
  assert.equal((await tool.execute({ id }, ctx)).change.evidence[0].detail, detail);
});

test("verification keeps every decision and flags oversized exceptions before DSH can spill the text", async () => {
  const ids = Array.from({ length: 50 }, (_, i) => field(String(i).padStart(2, "0")).id);
  const document = { type: "asset", id: "shipping.loads" };
  const items = ids.map((id, i) => ({
    id, document, read: "ok", status: "applied", operation: "create", verified: i > 1,
    approved: [{ ...document, comparison: i > 1 ? "match" : "different",
      ...(i === 0 && { later: Array.from({ length: 2000 }, (_, j) => String(j).padStart(26, "0")) }) }],
  }));
  const tool = knowledgeDiscoveryTools({ verifyKnowledgeChanges: () => ({ items }) })
    .find(tool => tool.name === "get_knowledge_change");
  const args = { ids, view: "verify" };
  const receipt = await tool.execute(args, { agent: { session: { id: "test" } }, signal: new AbortController().signal });
  const text = tool.output.render(args, receipt)[0].text;
  assert.ok(text.length < 49984 && Buffer.byteLength(text) <= 64 * 1024);
  assert.match(text, /已应用 50 条.*现状匹配 48.*后续修订 1.*无法核实 1.*1 条省略明细/u);
  const visible = JSON.parse(text.slice(text.indexOf("{"))).items;
  assert.deepEqual(visible.map(row => row.id), ids);
  assert.equal(visible[0].status, "applied");
  assert.equal(visible[0].comparison, "revised");
  assert.equal(visible[0].verified, false);
  assert.equal(visible[0].detail_required, true);
  assert.ok(visible[0].omitted);
  assert.equal(visible[1].comparison, "unverified");
  assert.deepEqual(visible[1].exceptions, items[1].approved);
  assert.equal(visible.at(-1).verified, true);
});

test("resumes a partially published automatic import after disabling the global policy", async (t) => {
  const { root, store, metric, request } = setup(t);
  const actor = { ...review, owner: true };
  const policy = store.saveAutoReviewPolicy({ enabled: true }, null, actor);
  await interrupt(root, request([metric]), "2");
  const [original] = store.listWorkbenchChanges();
  assert.equal(original.status, "applying");
  const detail = store.getKnowledgeChange(original.id);
  assert.deepEqual(detail.change, original);
  assert.deepEqual(detail.candidate, original.apply.after);
  assert.ok(detail.diagnostics.some(({ code }) => code === "CHANGE_NOT_SETTLED"));
  assert.equal(original.review.policy.version, policy.version);
  assert.deepEqual(store.get("field", fresh.id), fresh);
  assert.equal(store.get("asset", original.document.id), undefined);
  store.saveAutoReviewPolicy({ enabled: false }, policy.version, actor);
  const applied = store.reviewAssetImport(original.id, "approve", { by: "resuming-owner" });
  assert.deepEqual(applied, { ...original, status: "applied" });
  assert.deepEqual(store.reviewAssetImport(original.id, "approve", review), applied);
  assert.equal(store.listWorkbenchChanges().length, 1);
  assert.equal(validateCatalog(root).ok, true);
});

test("recovers only edited members at intent, field, metric and asset publication boundaries", { concurrency: 2 }, async (t) => {
  const stages = ["1", "2", "3", "audit"];
  await Promise.all(stages.map(stage => t.test(stage, async (t) => {
    const { root, store, metric, request } = setup(t);
    const record = store.submitAssetImport(request([metric]));
    const drafts = store.listPendingChanges({ kind: "field" });
    assert.equal(drafts.total, 1);
    assert.deepEqual(drafts.changes[0].matched_documents, [fresh, another].map(({ id }) => ({ type: "field", id })));
    const candidate = candidateFor(record);
    candidate.asset.columns.find(({ name }) => name === "shop").field_id = existing.id;
    candidate.fields[0].description = "Reviewed definition";
    const preview = store.previewAssetImport(record.id, candidate);
    assert.deepEqual(preview.diagnostics, []);
    await interrupt(root, { id: record.id, candidate, confirmation: preview.confirmation }, stage);
    const restarted = new KnowledgeStore(root);
    const pending = restarted.getAssetImport(record.id);
    assert.equal(pending.record.review.outcome, "approved_with_edits");
    assert.deepEqual(pending.members.map(({ id }) => id), [fresh.id, metric.id, record.document.id]);
    assert.deepEqual(pending.removed.map(({ id }) => id), [another.id]);
    const lookup = (kind, documentId) => restarted.listPendingChanges({ status: "open", kind, documentId });
    for (const { type, id } of pending.members) {
      const { changes: [found], total } = lookup(type, id);
      assert.equal(total, 1);
      assert.equal(found.id, record.id);
      assert.equal(found.dsh_session_id, "session-from-host");
      assert.deepEqual(found.document, record.document);
      assert.deepEqual(found.matched_documents, [{ type, id }]);
    }
    for (const id of [another.id, existing.id, metric.id]) assert.equal(lookup("field", id).total, 0);
    assert.equal(lookup("asset", fresh.id).total, 0);
    assert.equal(restarted.getPublishedKnowledge("field", existing.id).applying_changes, undefined);
    const fields = () => restarted.getPublishedKnowledgeBatch("field", [existing.id, fresh.id, another.id]);
    const batch = fields();
    assert.deepEqual(batch.items.map(item => item.status), ["ok", stage === "1" ? "not_found" : "ok", "not_found"]);
    assert.deepEqual(batch.applying_changes, [{ id: record.id, status: "applying", matched_documents: [{ type: "field", id: fresh.id }] }]);
    if (stage !== "1") {
      const { applying_changes } = restarted.resolveKnowledgeFields([{ key: "a", query: fresh.name }, { key: "b", query: fresh.id }]);
      const matched_documents = [{ type: "field", id: fresh.id }];
      if (stage === "audit") matched_documents.push(record.document); // The binding now cites the asset too.
      assert.deepEqual(applying_changes, [{ id: record.id, status: "applying", matched_documents }]);
    }
    const checkField = document => restarted.validateKnowledgeProposalCandidate({
      kind: "field", operation: "create", field: { ...document, id: field("45").id },
    }).diagnostics;
    assert.ok(checkField(candidate.fields[0]).some(item =>
      item.code === "DUPLICATE_KNOWLEDGE" && item.message.includes(record.id) && item.message.includes("applying")));
    for (const draft of [fresh, another]) {
      const issues = checkField(draft);
      assert.ok(issues.some(item => item.code === "CHANGE_NOT_SETTLED"));
      assert.ok(!issues.some(item => item.code === "DUPLICATE_KNOWLEDGE"));
    }
    assert.equal(pending.members.filter(({ status }) => status === "published").length, stage === "audit" ? 3 : Number(stage) - 1);
    assert.throws(() => restarted.reviewAssetImport(record.id, "approve", { ...review, candidate: candidateFor(record) }),
      diagnostic("ASSET_IMPORT_REVIEW_CONFLICT"));
    const fieldPath = join(root, "fields", fresh.id + ".yaml");
    const edited = stringify(candidate.fields[0]);
    if (stage !== "1") {
      writeFileSync(fieldPath, stringify(fresh));
      assert.ok(restarted.getKnowledgeChange(lookup("field", fresh.id).changes[0].id).diagnostics.some(
        item => item.code === "ASSET_IMPORT_RECOVERY_CONFLICT"));
      assert.throws(() => restarted.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_RECOVERY_CONFLICT"));
      assert.equal(readFileSync(fieldPath, "utf8"), stringify(fresh));
      writeFileSync(fieldPath, "# recorded bytes\n" + edited);
    }
    const applied = restarted.reviewAssetImport(record.id, "approve", review);
    assert.deepEqual(applied, { ...pending.record, status: "applied" });
    assert.equal(lookup("field", fresh.id).total, 0);
    assert.equal(restarted.getPublishedKnowledge("field", fresh.id).applying_changes, undefined);
    assert.equal(fields().applying_changes, undefined);
    assert.deepEqual(restarted.reviewAssetImport(record.id, "approve", review), applied);
    assert.equal(restarted.get("field", another.id), undefined);
    if (stage !== "1") assert.equal(readFileSync(fieldPath, "utf8"), "# recorded bytes\n" + edited);
    assert.equal(validateCatalog(root).ok, true);
  })));
});

test("recovers at each publication boundary and keeps the original decision and published bytes", { concurrency: 2 }, async (t) => {
  const stages = ["1", "2", "3", "4", "audit"];
  await Promise.all(stages.map(stage => t.test(stage, async (t) => {
    const { root, store, metric, request } = setup(t);
    const record = store.submitAssetImport(request([metric]));
    await interrupt(root, record.id, stage);
    const restarted = new KnowledgeStore(root);
    const preview = restarted.getAssetImport(record.id);
    assert.equal(preview.record.status, "applying");
    const published = preview.members.filter(({ status }) => status === "published");
    assert.equal(published.length, stage === "audit" ? 4 : Number(stage) - 1);
    const bytes = published.map(({ path }) => {
      const original = Buffer.concat([Buffer.from("# published bytes\n"), readFileSync(path)]);
      writeFileSync(path, original);
      return original;
    });
    const blocked = field("04", "blocked");
    assert.throws(() => restarted.editKnowledgeObject({ kind: "field", documentId: blocked.id, after: blocked,
      id: field("29").id, by: "owner" }), diagnostic("CHANGE_NOT_SETTLED"));
    const result = restarted.reviewAssetImport(record.id, "approve", { by: "resuming-owner" });
    assert.equal(result.review.by, "original-owner");
    published.forEach(({ path }, i) => assert.deepEqual(readFileSync(path), bytes[i]));
    assert.deepEqual(restarted.getAssetImport(record.id).members.map(({ status }) => status), Array(4).fill("applied"));
    assert.equal(restarted.list("change").length, 1);
  })));
});

test("diverged published content is reported and never overwritten by recovery", async (t) => {
  const { root, store, request } = setup(t);
  const record = store.submitAssetImport(request());
  await interrupt(root, record.id, "2");
  const path = join(root, "fields", fresh.id + ".yaml");
  const bytes = stringify({ ...fresh, name: "external_edit" });
  writeFileSync(path, bytes);
  const preview = store.getAssetImport(record.id);
  assert.equal(preview.members[0].status, "conflict");
  assert.equal(preview.members[0].path, path);
  assert.throws(() => store.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_RECOVERY_CONFLICT"));
  assert.equal(readFileSync(path, "utf8"), bytes);
  assert.equal(store.getAssetImport(record.id).record.review.by, "original-owner");
});

test("validates several metrics in the same projection and publishes parents ahead of their dependents", async (t) => {
  const { root, store, metric, request } = setup(t);
  const derived = parse(readFileSync(new URL("../packages/semantic-core/schema/examples/metric/valid/derived-order-count.yaml", import.meta.url), "utf8"));
  const input = request([derived, metric]);
  input.asset.columns.pop(); // Only the derived metric is bound to an asset column.
  const record = store.submitAssetImport(input);
  assert.deepEqual(store.getAssetImport(record.id).members.filter(({ type }) => type === "metric").map(({ id }) => id),
    [metric.id, derived.id]);
  await interrupt(root, record.id, "4");
  assert.deepEqual(store.get("metric", metric.id), metric);
  assert.equal(store.get("metric", derived.id), undefined);
  store.reviewAssetImport(record.id, "approve", review);
  assert.deepEqual(store.get("metric", derived.id), derived);
  assert.equal(validateCatalog(root).ok, true);
});

test("uses current dependency definitions before starting and the approved definitions when resuming", async (t) => {
  const { root, store, request } = setup(t);
  const record = store.submitAssetImport(request());
  const dependency = join(root, "fields", existing.id + ".yaml");
  rmSync(dependency);
  assert.throws(() => store.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_DEPENDENCY_UNAVAILABLE"));
  assert.equal(store.getAssetImport(record.id).dependencies[0].current, undefined);
  writeFileSync(dependency, stringify(existing));
  await interrupt(root, record.id, "2");
  writeFileSync(dependency, stringify({ ...existing, name: "modified_during_recovery" }));
  assert.throws(() => store.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_RECOVERY_CONFLICT"));
  assert.equal(store.get("field", another.id), undefined);
  writeFileSync(dependency, stringify(existing));
  assert.equal(store.reviewAssetImport(record.id, "approve", review).status, "applied");
});

test("binds confirmation and recovery to the transitive definitions of reused metrics", async (t) => {
  const { root, store, metric, request } = setup(t);
  metric.calculation.expression.operands[0].field_id = existing.id;
  const derived = parse(readFileSync(new URL("../packages/semantic-core/schema/examples/metric/valid/derived-order-count.yaml", import.meta.url), "utf8"));
  seedDocument(root, "metric", metric);
  seedDocument(root, "metric", derived);
  const input = request();
  input.asset.columns.push({ name: "total", data_type: "bigint", metric_id: derived.id });
  const record = store.submitAssetImport(input);
  assert.deepEqual(record.import_dependencies.map(({ id }) => id), [existing.id, metric.id, derived.id]);
  const revised = { ...metric, description: "Revised underlying total" };
  const metricFile = join(root, "metrics", metric.id + ".yaml");
  const broken = structuredClone(revised);
  broken.calculation.expression.operands[0].field_id = fresh.id;
  writeFileSync(metricFile, stringify(broken));
  const blocked = store.getAssetImport(record.id);
  assert.equal(blocked.confirmation, undefined);
  assert.throws(() => store.reviewAssetImport(record.id, "approve", { ...review, confirmation: blocked.confirmation }),
    diagnostic("ASSET_IMPORT_DEPENDENCY_UNAVAILABLE"));
  assert.equal(store.get("field", fresh.id), undefined);
  writeFileSync(metricFile, stringify(revised));
  const preview = store.getAssetImport(record.id);
  const parent = preview.dependencies.find(({ before }) => before.id === metric.id);
  assert.notEqual(parent.current.hash, parent.before.hash);
  assert.deepEqual(parent.definition, revised);
  assert.throws(() => store.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_DEPENDENCY_CHANGED"));
  writeFileSync(metricFile, stringify(metric));
  await interrupt(root, record.id, "2");
  writeFileSync(metricFile, stringify(revised));
  assert.throws(() => store.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_RECOVERY_CONFLICT"));
  assert.equal(store.get("asset", record.document.id), undefined);
});

test("joint creation checks independent, same-package and other package members in both directions", t => {
  const { store, request, metric } = setup(t);
  const input = request([metric]);
  const submit = document => store.submitAssistantKnowledgeProposal({ kind: "field", operation: "create",
    document, proposer: "dsh-assistant", dshSessionId: "other", rationale: "Add field" }).record;
  const first = submit({ ...fresh, id: field("05").id });
  assert.throws(() => store.submitAssetImport(input), diagnostic("DUPLICATE_KNOWLEDGE"));
  store.reviewKnowledgeProposal("field", first.id, review, "rejected");
  assert.throws(() => store.submitAssetImport({ ...input, fields: [fresh, { ...fresh, id: another.id }] }),
    diagnostic("DUPLICATE_KNOWLEDGE"));
  const pack = store.submitAssetImport(input);
  assert.throws(() => submit({ ...another, id: field("07").id }), diagnostic("DUPLICATE_KNOWLEDGE"));
  const preview = store.validateKnowledgeProposalCandidate({ kind: "metric", operation: "create",
    metric: { ...metric, id: field("08").id } });
  assert.ok(preview.diagnostics.some(item => item.code === "DUPLICATE_KNOWLEDGE" && item.message.includes(pack.id)));
  const copy = request();
  copy.asset.table_name = "other";
  copy.asset.id = "analytics.other";
  assert.throws(() => store.submitAssetImport(copy), diagnostic("DUPLICATE_KNOWLEDGE"));
  assert.equal(store.list("change").length, 2);
  assert.equal(store.reviewAssetImport(pack.id, "approve", review).status, "applied");
});

test("edited joint approval checks reachable definitions and releases removed drafts", t => {
  const { store, request } = setup(t);
  const pack = store.submitAssetImport(request());
  const other = { ...fresh, id: field("05").id, name: "edited_order_id" };
  const candidate = candidateFor(pack);
  candidate.fields[0].name = other.name;
  const { confirmation } = store.previewAssetImport(pack.id, candidate);
  assert.ok(confirmation);
  store.submitAssistantKnowledgeProposal({ kind: "field", operation: "create", document: other, proposer: "dsh-assistant",
    dshSessionId: "other", rationale: "Add edited field" });
  const preview = store.previewAssetImport(pack.id, candidate);
  assert.ok(preview.diagnostics.some(item => item.code === "DUPLICATE_KNOWLEDGE"));
  assert.throws(() => store.reviewAssetImport(pack.id, "approve", { ...review, candidate, confirmation }),
    diagnostic("DUPLICATE_KNOWLEDGE"));
  candidate.asset.columns[0].field_id = existing.id;
  const corrected = store.previewAssetImport(pack.id, candidate);
  assert.deepEqual(corrected.diagnostics, []);
  const result = store.reviewAssetImport(pack.id, "approve", { ...review, candidate, confirmation: corrected.confirmation });
  assert.deepEqual(result.apply.fields_after, [another]);
  assert.equal(result.review.outcome, "approved_with_edits");
});
