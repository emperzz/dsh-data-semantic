import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { KnowledgeStore, validateCatalog } from "dsh-semantic-core";
import { parse, stringify } from "yaml";

const field = (suffix, name) => ({
  schema_version: "4.1", id: "01K000000000000000000000" + suffix, name, semantic_type: "identifier",
});
const existing = field("01", "existing_order_id");
const fresh = field("02", "order_id");
const another = field("03", "shop_id");
const review = { by: "catalog-owner" };
const cwd = fileURLToPath(new URL("../", import.meta.url));

function setup(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "semantic-import-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  store.create("field", existing);
  const metric = parse(readFileSync(new URL("../packages/semantic-core/schema/examples/metric/valid/atomic-order-count.yaml", import.meta.url), "utf8"));
  metric.calculation.expression = { function_id: "count", operands: [{ field_id: fresh.id }] };
  const request = (metrics = []) => ({
    dshSessionId: "session-from-host",
    rationale: "Import the order definition and its dependencies",
    asset: {
      schema_version: "4.1", id: "analytics.orders", kind: "table", database: "analytics",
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

test("rejects invalid input and prevents generic creation or replacement of import records", (t) => {
  const { store, request } = setup(t);
  assert.throws(() => store.submitAssetImport({ ...request(), dshSessionId: "" }), diagnostic("ASSET_IMPORT_INPUT"));
  assert.throws(() => store.submitAssetImport({ ...request(), fields: [] }), diagnostic("ASSET_IMPORT_INPUT"));
  assert.throws(() => store.submitAssetImport({ ...request(), fields: [fresh, fresh, another] }), diagnostic("ASSET_IMPORT_DUPLICATE_MEMBER"));
  assert.throws(() => store.submitAssetImport({ ...request(), fields: [fresh, another, field("04", "unused")] }),
    diagnostic("ASSET_IMPORT_UNUSED_MEMBER"));
  const record = store.submitAssetImport(request());
  assert.throws(() => store.create("change", { ...record, id: "01K00000000000000000000006" }), diagnostic("ASSET_IMPORT_WORKFLOW_REQUIRED"));
  assert.throws(() => store.replace("change", record.id, { ...record, rationale: "Other" }), diagnostic("ASSET_IMPORT_WORKFLOW_REQUIRED"));
  assert.throws(() => store.approveAssetCreation(record.id, review), diagnostic("ASSET_CREATION_NOT_FOUND"));
  const rejected = store.reviewAssetImport(record.id, "reject", review);
  assert.equal(rejected.status, "rejected");
  assert.equal(store.get("asset", record.document.id), undefined);
});

function interrupt(root, submission, stage) {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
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
    else store.submitAssistantAssetImport(submission);
  `, root, JSON.stringify(submission), stage], { cwd, encoding: "utf8" });
  assert.equal(result.status, 42, result.stderr);
  rmdirSync(join(root, ".write-lock"));
}

test("resumes a partially published automatic import after disabling the global policy", (t) => {
  const { root, store, metric, request } = setup(t);
  const actor = { ...review, owner: true };
  const policy = store.saveAutoReviewPolicy({ enabled: true }, null, actor);
  interrupt(root, request([metric]), "2");
  const [original] = store.listWorkbenchChanges();
  assert.equal(original.status, "applying");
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

test("recovers at each publication boundary and keeps the original decision and published bytes", async (t) => {
  for (const stage of ["1", "2", "3", "4", "audit"]) await t.test(stage, (t) => {
    const { root, store, metric, request } = setup(t);
    const record = store.submitAssetImport(request([metric]));
    interrupt(root, record.id, stage);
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
    assert.throws(() => restarted.create("field", field("04", "blocked")), diagnostic("CHANGE_NOT_SETTLED"));
    const result = restarted.reviewAssetImport(record.id, "approve", { by: "resuming-owner" });
    assert.equal(result.review.by, "original-owner");
    published.forEach(({ path }, i) => assert.deepEqual(readFileSync(path), bytes[i]));
    assert.deepEqual(restarted.getAssetImport(record.id).members.map(({ status }) => status), Array(4).fill("applied"));
    assert.equal(restarted.list("change").length, 1);
  });
});

test("diverged published content is reported and never overwritten by recovery", (t) => {
  const { root, store, request } = setup(t);
  const record = store.submitAssetImport(request());
  interrupt(root, record.id, "2");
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

test("validates several metrics in the same projection and publishes parents ahead of their dependents", (t) => {
  const { root, store, metric, request } = setup(t);
  const derived = parse(readFileSync(new URL("../packages/semantic-core/schema/examples/metric/valid/derived-order-count.yaml", import.meta.url), "utf8"));
  const input = request([derived, metric]);
  input.asset.columns.pop(); // Only the derived metric is bound to an asset column.
  const record = store.submitAssetImport(input);
  assert.deepEqual(store.getAssetImport(record.id).members.filter(({ type }) => type === "metric").map(({ id }) => id),
    [metric.id, derived.id]);
  interrupt(root, record.id, "4");
  assert.deepEqual(store.get("metric", metric.id), metric);
  assert.equal(store.get("metric", derived.id), undefined);
  store.reviewAssetImport(record.id, "approve", review);
  assert.deepEqual(store.get("metric", derived.id), derived);
  assert.equal(validateCatalog(root).ok, true);
});

test("uses current dependency definitions before starting and the approved definitions when resuming", (t) => {
  const { root, store, request } = setup(t);
  const record = store.submitAssetImport(request());
  const dependency = join(root, "fields", existing.id + ".yaml");
  rmSync(dependency);
  assert.throws(() => store.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_DEPENDENCY_UNAVAILABLE"));
  assert.equal(store.getAssetImport(record.id).dependencies[0].current, undefined);
  writeFileSync(dependency, stringify(existing));
  interrupt(root, record.id, "2");
  writeFileSync(dependency, stringify({ ...existing, name: "modified_during_recovery" }));
  assert.throws(() => store.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_RECOVERY_CONFLICT"));
  assert.equal(store.get("field", another.id), undefined);
  writeFileSync(dependency, stringify(existing));
  assert.equal(store.reviewAssetImport(record.id, "approve", review).status, "applied");
});

test("binds confirmation and recovery to the transitive definitions of reused metrics", (t) => {
  const { root, store, metric, request } = setup(t);
  metric.calculation.expression.operands[0].field_id = existing.id;
  const derived = parse(readFileSync(new URL("../packages/semantic-core/schema/examples/metric/valid/derived-order-count.yaml", import.meta.url), "utf8"));
  store.create("metric", metric);
  store.create("metric", derived);
  const input = request();
  input.asset.columns.push({ name: "total", data_type: "bigint", metric_id: derived.id });
  const record = store.submitAssetImport(input);
  assert.deepEqual(record.import_dependencies.map(({ id }) => id), [existing.id, metric.id, derived.id]);
  const revised = { ...metric, description: "Revised underlying total" };
  const metricFile = join(root, "metrics", metric.id + ".yaml");
  writeFileSync(metricFile, stringify(revised));
  const preview = store.getAssetImport(record.id);
  const parent = preview.dependencies.find(({ before }) => before.id === metric.id);
  assert.notEqual(parent.current.hash, parent.before.hash);
  assert.deepEqual(parent.definition, revised);
  assert.throws(() => store.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_DEPENDENCY_CHANGED"));
  writeFileSync(metricFile, stringify(metric));
  interrupt(root, record.id, "2");
  writeFileSync(metricFile, stringify(revised));
  assert.throws(() => store.reviewAssetImport(record.id, "approve", review), diagnostic("ASSET_IMPORT_RECOVERY_CONFLICT"));
  assert.equal(store.get("asset", record.document.id), undefined);
});
