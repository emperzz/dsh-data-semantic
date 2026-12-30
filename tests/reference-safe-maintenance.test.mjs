import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { generateUlid, KnowledgeStore, validateCandidate, validateCatalog } from "dsh-semantic-core";
import { seedDocument } from "./support/seed-document.mjs";
import { CatalogCore } from "../packages/semantic-core/src/catalog/store-core.ts";
import { inspectCatalog } from "../packages/semantic-core/src/catalog/validate-catalog.ts";
import { getSchemaBundle } from "../packages/semantic-core/src/validation/load-schema.ts";

const field = { id: "01K00000000000000000000001", name: "order_id", semantic_type: "identifier" };
const asset = { id: "analytics.orders", table_name: "orders", database: "analytics",
  kind: "table", source_system: "mysql", columns: [{ name: "order_id", data_type: "bigint", field_id: field.id }] };

function catalog(t) {
  const root = mkdtempSync(join(tmpdir(), "semantic-maintenance-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, store: new KnowledgeStore(root) };
}

test("delete rechecks live bindings and reports the exact referring column", (t) => {
  const { root, store } = catalog(t);
  seedDocument(root, "field", field);
  const preview = store.previewMaintenance({ kind: "field", documentId: field.id });
  assert.deepEqual(preview.blockers, []);
  seedDocument(root, "asset", asset);
  const blocked = store.previewMaintenance({ kind: "field", documentId: field.id });
  assert.deepEqual(blocked.blockers.map(({ id, path }) => [id, path]), [["analytics.orders", "/columns/0/field_id"]]);
  assert.throws(() => store.applyMaintenance({ kind: "field", documentId: field.id, id: preview.id,
    revision: preview.revision, reason: "Unused", by: "owner" }), (error) =>
    error.diagnostics?.some(({ relatedId, path }) => relatedId === asset.id && path === "/columns/0/field_id"));
  assert.deepEqual(store.get("field", field.id), field);
  assert.deepEqual(store.list("change"), []);
});

test("approval baseline projects the same missing field as removing it in a fresh catalog scan", t => {
  const { root } = catalog(t);
  seedDocument(root, "field", field);
  seedDocument(root, "asset", asset);
  const core = new CatalogCore(root, getSchemaBundle());
  const removal = { kind: "field", fileName: field.id + ".yaml" };
  const projected = inspectCatalog(root, core.bundle, { removal, baseline: core.proposalBaseline() });
  assert.deepEqual(projected, inspectCatalog(root, core.bundle, { removal }));
  assert.equal(projected.counts.field, 0);
  assert.ok(projected.diagnostics.some(d => d.code === "CATALOG_MISSING_FIELD"));
});

test("manual delete keeps the first audit and full snapshot after a repeated request", (t) => {
  const { root, store } = catalog(t);
  seedDocument(root, "field", field);
  const { id, revision } = store.previewMaintenance({ kind: "field", documentId: field.id });
  const input = { id, revision, kind: "field", documentId: field.id, reason: "Unused", by: "owner" };
  const deletion = store.applyMaintenance(input);
  assert.equal(deletion.status, "applied");
  assert.deepEqual(deletion.apply.before, field);
  assert.equal(deletion.rationale, "Unused");
  assert.equal(deletion.proposer, "owner");
  assert.deepEqual(store.applyMaintenance(input), deletion);
  assert.equal(store.get("field", field.id), undefined);
  assert.equal(store.list("change").length, 1);
  assert.equal(validateCatalog(root).ok, true);
});

test("asset rename settles two consecutive moves and resolves older workbench history", (t) => {
  const { root, store } = catalog(t);
  t.mock.method(Date, "now", () => Date.parse("2026-12-04T01:00:00.000Z"));
  seedDocument(root, "field", field);
  const created = store.createAsset({ id: generateUlid(Date.now()), after: asset, by: "owner" });
  const rename = (documentId, tableName) => {
    const target = { database: "analytics", tableName };
    const { id, revision, blockers } = store.previewMaintenance({ kind: "asset", documentId, target });
    assert.deepEqual(blockers, []);
    return store.applyMaintenance({ id, revision, kind: "asset", documentId, target, by: "owner" });
  };
  const first = rename(asset.id, "new_orders");
  const second = rename("analytics.new_orders", "processed_orders");
  assert.deepEqual(first.apply.before, asset);
  assert.equal(validateCandidate("change", { ...first, apply: { ...first.apply, before: { id: asset.id } } }).ok, false);
  assert.equal(validateCandidate("change", { ...first, workflow: undefined, maintenance: undefined }).ok, false);
  assert.equal(second.apply.after.id, "analytics.processed_orders");
  assert.equal(store.get("asset", asset.id), undefined);
  assert.deepEqual(new KnowledgeStore(root).listDocumentHistory("asset", "analytics.processed_orders").map(({ id }) => id),
    [created.id, first.id, second.id].sort());
  assert.equal(validateCatalog(root).ok, true);
});

test("renaming a recreated asset keeps the deleted lifecycle under its original ID", (t) => {
  const { root, store } = catalog(t);
  t.mock.method(Date, "now", () => Date.parse("2026-12-04T01:00:00.000Z"));
  seedDocument(root, "field", field);
  const write = (request, reason) => {
    const { id, revision } = store.previewMaintenance(request);
    return store.applyMaintenance({ ...request, id, revision, by: "owner", reason });
  };
  const original = store.createAsset({ id: generateUlid(Date.now()), after: asset, by: "owner" });
  const removed = write({ kind: "asset", documentId: asset.id }, "Retired");
  const second = store.createAsset({ id: generateUlid(Date.now()), after: asset, by: "owner" });
  const [old, current] = store.verifyKnowledgeChanges([original.id, second.id]).items;
  assert.equal(old.verified, false);
  assert.deepEqual(old.approved[0].later, [removed.id]);
  assert.equal(current.verified, true);
  const moved = write({ kind: "asset", documentId: asset.id, target: { tableName: "orders_new", database: "analytics" } });
  assert.deepEqual(store.verifyKnowledgeChanges([second.id]).items[0].approved[0].later, [moved.id]);
  assert.deepEqual(new Set(store.listDocumentHistory("asset", "analytics.orders_new").map(({ id }) => id)),
    new Set([second.id, moved.id]));
  assert.deepEqual(new Set(store.listDocumentHistory("asset", asset.id).map(({ id }) => id)),
    new Set([original.id, removed.id]));
});

test("deletion rejects a same-size source edit that preserves modification time", (t) => {
  const { root, store } = catalog(t);
  seedDocument(root, "field", field);
  const file = join(root, "fields", field.id + ".yaml");
  const timestamp = new Date("2026-12-04T01:00:00.000Z");
  utimesSync(file, timestamp, timestamp);
  const request = { kind: "field", documentId: field.id };
  const { id, revision } = store.previewMaintenance(request);
  writeFileSync(file, readFileSync(file, "utf8").replace("order_id", "other_id"));
  utimesSync(file, timestamp, timestamp);
  assert.throws(() => store.applyMaintenance({ ...request, id, revision, by: "owner", reason: "Unused" }),
    (error) => error.diagnostics?.some(({ code }) => code === "MAINTENANCE_STALE"));
  assert.equal(store.get("field", field.id).name, "other_id");
  assert.deepEqual(store.list("change"), []);
});

test("rename rechecks target occupation and pending locator paths at settlement", (t) => {
  const { root, store } = catalog(t);
  seedDocument(root, "field", field);
  seedDocument(root, "asset", asset);
  const request = { kind: "asset", documentId: asset.id, target: { tableName: "next_orders", database: "analytics" } };
  const { id, revision } = store.previewMaintenance(request);
  const target = { ...asset, id: "analytics.next_orders", table_name: "next_orders" };
  seedDocument(root, "asset", target);
  assert.throws(() => store.applyMaintenance({ ...request, id, revision, by: "owner" }), (error) =>
    error.diagnostics?.some(({ code, relatedId }) => code === "MAINTENANCE_TARGET_OCCUPIED" && relatedId === target.id));
  const next = { ...request, target: { ...request.target, tableName: "archived_orders" } };
  const pending = store.submitAssetUpdate({ assetId: target.id, proposer: "assistant", rationale: "Declare upstream",
    dshSessionId: "session", before: { upstream: target.upstream ?? null }, proposal: { upstream: [{ locator: "analytics.archived_orders" }] } });
  assert.deepEqual(store.previewMaintenance(next).blockers.map(({ id, path }) => [id, path]),
    [[pending.id, "/proposal/upstream/0/locator"]]);
});

function interrupt(root, input, boundary) {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { basename, dirname } from "node:path";
    import { KnowledgeStore } from "dsh-semantic-core";
    const [root, payload, boundary] = process.argv.slice(1);
    const link = fs.linkSync;
    const unlink = fs.unlinkSync;
    const rename = fs.renameSync;
    fs.linkSync = (source, target) => {
      if (boundary === "before-target" && basename(source).startsWith(".maintenance-")) process.exit(42);
      link(source, target);
      if (boundary === "after-target" && basename(source).startsWith(".maintenance-")) process.exit(42);
    };
    fs.unlinkSync = (file) => {
      if (boundary === "before-remove" && !basename(file).startsWith(".")) process.exit(42);
      unlink(file);
      if (boundary === "after-remove" && !basename(file).startsWith(".")) process.exit(42);
    };
    fs.renameSync = (source, target) => {
      if (boundary === "before-settlement" && basename(dirname(target)) === "changes") process.exit(42);
      rename(source, target);
    };
    syncBuiltinESMExports();
    new KnowledgeStore(root).applyMaintenance(JSON.parse(payload));
  `, root, JSON.stringify(input), boundary], { encoding: "utf8" });
  assert.equal(child.status, 42, child.stderr);
  rmSync(join(root, ".write-lock"), { recursive: true });
}

for (const boundary of ["before-remove", "after-remove"]) {
  test(`delete resumes ${boundary} with the first reason and actor`, (t) => {
    const { root, store } = catalog(t);
    store.editKnowledgeObject({ id: generateUlid(Date.now()), kind: "field", documentId: field.id, after: field, by: "owner" });
    const subject = { kind: "field", documentId: field.id };
    const { id, revision } = store.previewMaintenance(subject);
    interrupt(root, { ...subject, id, revision, reason: "Duplicate entry", by: "first-owner" }, boundary);
    assert.equal(store.getMaintenance(id).status, "applying");
    const { changes } = store.listPendingChanges({ ...subject, status: "open" });
    assert.deepEqual(changes.map(({ id, operation }) => [id, operation]), [[id, "delete"]]);
    assert.deepEqual(store.getKnowledgeChange(id).change.apply.before, field);
    if (boundary === "before-remove") assert.equal(store.getPublishedKnowledge("field", field.id).applying_changes[0].id, id);
    assert.throws(() => store.applyMaintenance({ ...subject, id, revision, reason: "Different decision", by: "owner" }),
      /MAINTENANCE_ID_CONFLICT|请求 ID/u);
    const applied = store.resumeMaintenance(id);
    assert.deepEqual(applied.apply.before, field);
    assert.equal(applied.proposer, "first-owner");
    assert.equal(applied.rationale, "Duplicate entry");
    assert.equal(store.get("field", field.id), undefined);
    assert.equal(validateCatalog(root).ok, true);
  });
}

for (const boundary of ["before-target", "after-target", "before-settlement"]) {
  test(`rename resumes ${boundary} and preserves the .yml extension`, (t) => {
    const { root, store } = catalog(t);
    seedDocument(root, "field", field);
    store.createAsset({ id: generateUlid(Date.now()), after: asset, by: "owner" });
    const folder = join(root, "assets");
    const original = readdirSync(folder)[0];
    renameSync(join(folder, original), join(folder, original.replace(/\.yaml$/u, ".yml")));
    const request = { kind: "asset", documentId: asset.id, target: { database: "analytics", tableName: "archived_orders" } };
    const { id, revision } = store.previewMaintenance(request);
    interrupt(root, { ...request, id, revision, by: "owner" }, boundary);
    assert.equal(store.getMaintenance(id).status, "applying");
    for (const documentId of [asset.id, "analytics.archived_orders"]) {
      const { changes: [change], total } = store.listPendingChanges({ kind: "asset", documentId, status: "open" });
      assert.equal(total, 1);
      assert.equal(change.id, id);
      assert.deepEqual(change.matched_documents, [{ type: "asset", id: documentId }]);
      if (store.get("asset", documentId)) assert.equal(store.getPublishedKnowledge("asset", documentId).applying_changes[0].id, id);
    }
    assert.deepEqual(store.getKnowledgeChange(id).diagnostics.map(({ code }) => code), ["CHANGE_NOT_SETTLED"]);
    assert.equal(store.resumeMaintenance(id).document.id, "analytics.archived_orders");
    assert.deepEqual(store.list("asset").map(({ id: assetId }) => assetId), ["analytics.archived_orders"]);
    assert.deepEqual(readdirSync(folder).map((name) => name.slice(-4)), [".yml"]);
    assert.equal(validateCatalog(root).ok, true);
  });
}

test("an interrupted rename never masks unrelated broken history or changes strict validation", (t) => {
  const { root, store } = catalog(t);
  seedDocument(root, "field", field);
  seedDocument(root, "asset", asset);
  const other = { ...field, id: "01K00000000000000000000002", name: "unrelated" };
  store.editKnowledgeObject({ id: generateUlid(Date.now()), kind: "field", documentId: other.id, after: other, by: "owner" });
  const request = { kind: "asset", documentId: asset.id, target: { database: "analytics", tableName: "archive" } };
  const { id, revision } = store.previewMaintenance(request);
  interrupt(root, { ...request, id, revision, by: "owner" }, "before-target");
  assert.equal(store.listPendingChanges({ status: "open" }).total, 1);
  assert.ok(validateCatalog(root).diagnostics.some(issue => issue.code === "CHANGE_UNKNOWN_DOCUMENT"));
  unlinkSync(join(root, "fields", other.id + ".yaml"));
  assert.throws(() => store.listPendingChanges({ status: "open" }), error =>
    error.diagnostics.some(issue => issue.code === "CHANGE_UNKNOWN_DOCUMENT" && issue.relatedId === other.id));
});

test("unsettled removal does not excuse an approval dated after the deletion", (t) => {
  const { root, store } = catalog(t);
  const proposal = store.submitKnowledgeProposal({ kind: "field", operation: "create", document: field,
    proposer: "assistant", rationale: "Order key", dshSessionId: "original" });
  const approval = store.reviewKnowledgeProposal("field", proposal.id, { by: "owner" }, "approved");
  const request = { kind: "field", documentId: field.id };
  const { id, revision } = store.previewMaintenance(request);
  interrupt(root, { ...request, id, revision, reason: "Retire field", by: "owner" }, "after-remove");
  const at = new Date(Date.parse(store.getMaintenance(id).created_at) + 1000).toISOString();
  writeFileSync(join(root, "changes", approval.id + ".yaml"), JSON.stringify({
    ...approval, apply: { ...approval.apply, at }, review: { ...approval.review, at },
  }));
  assert.throws(() => store.listPendingChanges({ status: "open" }), error =>
    error.diagnostics.some(issue => issue.code === "CHANGE_UNKNOWN_DOCUMENT" && issue.relatedId === field.id));
});

test("resume refuses a byte-identical replacement target with different file identity", (t) => {
  const { root, store } = catalog(t);
  seedDocument(root, "field", field);
  seedDocument(root, "asset", asset);
  const request = { kind: "asset", documentId: asset.id, target: { database: "analytics", tableName: "archived_orders" } };
  const { id, revision } = store.previewMaintenance(request);
  interrupt(root, { ...request, id, revision, by: "owner" }, "after-target");
  const folder = join(root, "assets");
  const target = join(folder, store.getMaintenance(id).maintenance.target_file);
  const bytes = readFileSync(target);
  rmSync(target);
  copyFileSync(join(folder, ".maintenance-" + id), target);
  assert.throws(() => store.resumeMaintenance(id), (error) =>
    error.diagnostics?.some(({ code, source }) => code === "MAINTENANCE_RECOVERY_CONFLICT" && basename(source) === basename(target)));
  assert.deepEqual(readFileSync(target), bytes);
  assert.deepEqual(store.get("asset", asset.id), asset);
  assert.equal(store.getMaintenance(id).status, "applying");
});

test("preview identifies lineage, domain-card links, metric dependencies and references in open proposals", (t) => {
  const { root, store } = catalog(t);
  seedDocument(root, "field", field);
  seedDocument(root, "asset", asset);
  const downstream = { ...asset, id: "analytics.daily_orders", table_name: "daily_orders", upstream: [{ asset_id: asset.id }] };
  seedDocument(root, "asset", downstream);
  const metric = { id: "01K00000000000000000000002", name: "Order count", type: "atomic",
    calculation: { type: "aggregate", expression: { function_id: "count_rows", operands: [] } } };
  const derived = { id: "01K00000000000000000000003", name: "Paid orders", type: "derived",
    parent_metric_ids: [metric.id], where: { conjunction: "AND", conditions: [{ field_id: field.id, operator: "IS NOT NULL" }] } };
  seedDocument(root, "metric", metric);
  seedDocument(root, "metric", derived);
  const domain = { id: "01K00000000000000000000004", title: "Orders", summary: "Order terms",
    status: "active", body: "Orders" };
  seedDocument(root, "domain", domain);
  const pending = store.submitKnowledgeProposal({ kind: "domain", operation: "create", proposer: "assistant",
    rationale: "Document billing", dshSessionId: "session", document: { ...domain, id: "01K00000000000000000000005",
      title: "Billing", related_cards: [domain.id] } });
  const locations = (kind, documentId) => {
    const { blockers } = store.previewMaintenance({ kind, documentId });
    const page = store.expandKnowledge(kind, [documentId], "referenced_by", { sessionId: "review" });
    assert.equal(page.unresolved, 0);
    assert.equal(page.truncated, false);
    assert.deepEqual(page.items.flatMap(item => item.via.map(({ path, to }) => {
      assert.deepEqual(to, { kind, id: documentId });
      return [item.kind, item.id, path];
    })).sort(), blockers.filter(b => b.code === "MAINTENANCE_REFERENCE").map(b => [b.kind, b.id, b.path]).sort());
    return blockers.map(({ id, path }) => [id, path]);
  };
  assert.deepEqual(locations("asset", asset.id), [[downstream.id, "/upstream/0/asset_id"]]);
  assert.deepEqual(locations("metric", metric.id), [[derived.id, "/parent_metric_ids/0"]]);
  assert.ok(locations("field", field.id).some(([id, path]) => id === derived.id && path === "/where/conditions/0/field_id"));
  assert.deepEqual(locations("domain", domain.id), [[pending.id, "/proposal/related_cards/0"]]);
  store.reviewKnowledgeProposal("domain", pending.id, { by: "owner" }, "approved");
  assert.deepEqual(locations("domain", domain.id), [[pending.document.id, "/related_cards/0"]]);
});
