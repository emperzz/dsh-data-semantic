import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KnowledgeStore, validateCatalog } from "dsh-semantic-core";
import { stringify } from "yaml";
import { knowledgeDiscoveryTools } from "../packages/semantic-plugin/src/knowledge-discovery-tools.ts";
import { assetFileName } from "../packages/semantic-core/src/fs/file-names.ts";
import { seedDocument } from "./support/seed-document.mjs";

const upstream = "analytics.orders";
const owner = "catalog-owner";
const fieldId = "01K00000000000000000000001";
const orderLocator = { locator: upstream, note: "来自订单明细" };
const asset = (name, extra = {}) => ({
  id: "analytics." + name, database: "analytics", table_name: name,
  kind: "table", source_system: "mysql", columns: [{ name: "id", data_type: "bigint", field_id: fieldId }], ...extra,
});

function setup(t) {
  // Match the canonical catalog root used by KnowledgeStore, including Windows short paths.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "semantic-lineage-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  seedDocument(root, "field", { id: fieldId, name: "order_id", semantic_type: "identifier" });
  const orders = asset("orders");
  const returns = asset("returns", { upstream: [{ locator: "external.payments" }, orderLocator] });
  const shipments = asset("shipments", { upstream: [orderLocator] });
  const file = (doc, extension) => join(root, "assets", assetFileName(doc.kind, doc.id, extension));
  const write = (doc, extension) => writeFileSync(file(doc, extension), stringify(doc));
  // Import a stale physical reference as would happen when a catalog is synced from disk.
  write(orders);
  write(returns, ".yml");
  write(shipments);
  const request = (pick = () => true) => {
    const candidates = store.getLineageCandidates(upstream);
    return { id: candidates.id, upstreamId: upstream, upstreamRevision: candidates.upstreamRevision,
      selected: candidates.members.filter(pick).map(({ id, path, revision }) => ({ id, path, revision })) };
  };
  return { root, store, orders, returns, shipments, file, write, request };
}

function diagnostic(code, path) {
  return (error) => error.diagnostics?.some((item) => item.code === code && (!path || item.path === path));
}

test("publishes two selected files in place, preserves notes and records both snapshots once", (t) => {
  const { root, store, orders, returns, shipments, file, request } = setup(t);
  const input = request();
  const preview = store.previewLineageAttachment(input);
  assert.deepEqual(preview.diagnostics, []);
  assert.equal(preview.members.length, 2);
  assert.equal(store.list("change").length, 0);
  const upstreamBytes = readFileSync(file(orders));
  const record = store.attachLineage(input, owner);
  assert.equal(record.status, "applied");
  assert.deepEqual(record.lineage_attachment.members.map(({ path }) => path), ["/upstream/1/locator", "/upstream/0/locator"]);
  assert.deepEqual(record.lineage_attachment.members[0].before, returns);
  assert.deepEqual(record.lineage_attachment.members[0].after.upstream[1], { asset_id: upstream, note: orderLocator.note });
  assert.match(readFileSync(file(returns, ".yml"), "utf8"), /asset_id: analytics.orders/);
  assert.deepEqual(readFileSync(file(orders)), upstreamBytes);
  for (const doc of [orders, returns, shipments]) assert.deepEqual(store.listDocumentHistory("asset", doc.id), [record]);
  assert.deepEqual(store.attachLineage(input, owner), record);
  assert.deepEqual(store.resumeLineageAttachment(record.id), record);
  assert.throws(() => store.attachLineage({ ...input, selected: input.selected.slice(0, 1) }, owner),
    diagnostic("LINEAGE_REQUEST_CONFLICT"));
  assert.equal(store.list("change").length, 1);
  assert.equal(validateCatalog(root).ok, true);
});

test("maintains each downstream's history through a later rename and deletion", (t) => {
  const { root, store, returns, request } = setup(t);
  const attachment = store.attachLineage(request(), owner);
  const change = { kind: "asset", documentId: returns.id, target: { database: "analytics", tableName: "archived_returns" } };
  const { id, revision } = store.previewMaintenance(change);
  const renamed = store.applyMaintenance({ ...change, id, revision, by: owner });
  assert.ok(store.listDocumentHistory("asset", renamed.document.id).some((record) => record.id === attachment.id));
  const deletion = { kind: "asset", documentId: renamed.document.id, reason: "Dataset retired" };
  const preview = store.previewMaintenance(deletion);
  store.applyMaintenance({ ...deletion, id: preview.id, revision: preview.revision, by: owner });
  assert.equal(validateCatalog(root).ok, true);
});

test("allows a subset and preserves pending locator diagnostics until the last selection", (t) => {
  const { root, store, returns, shipments, file, request } = setup(t);
  const original = readFileSync(file(shipments));
  store.attachLineage(request(({ id }) => id === returns.id), owner);
  assert.deepEqual(readFileSync(file(shipments)), original);
  assert.deepEqual(validateCatalog(root).diagnostics.map(({ code }) => code), ["CATALOG_LOCATOR_RESOLVED"]);
  store.attachLineage(request(), owner);
  assert.equal(validateCatalog(root).ok, true);
});

test("leaves other existing locator paths addressable, including in a selected file", (t) => {
  const { root, store, returns, write, request } = setup(t);
  const payments = asset("payments");
  write(payments);
  write({ ...returns, upstream: [orderLocator, { locator: payments.id }] }, ".yml");
  store.attachLineage(request(), owner);
  assert.deepEqual(validateCatalog(root).diagnostics.map(({ code, path }) => [code, path]), [
    ["CATALOG_LOCATOR_RESOLVED", "/upstream/1/locator"],
  ]);
  const { id, upstreamRevision, members } = store.getLineageCandidates(payments.id);
  store.attachLineage({ id, upstreamRevision, upstreamId: payments.id, selected: members }, owner);
  assert.equal(validateCatalog(root).ok, true);
});

test("rechecks the graph and confirmed file identity after saving the intent", async (t) => {
  for (const failure of ["graph", "identity"]) await t.test(failure, (t) => {
    const { root, store, orders, returns, file, write, request } = setup(t);
    const bridge = asset("bridge");
    write(bridge);
    write({ ...orders, upstream: [{ asset_id: bridge.id }] });
    const input = request();
    const changed = failure === "graph" ? file(bridge) : file(returns, ".yml");
    const replacement = failure === "graph"
      ? stringify({ ...bridge, upstream: [{ asset_id: returns.id }] }) : readFileSync(changed, "utf8");
    const code = failure === "graph" ? "CATALOG_LINEAGE_CYCLE" : "LINEAGE_RECOVERY_CONFLICT";
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import fs from "node:fs";
      import { basename } from "node:path";
      import { syncBuiltinESMExports } from "node:module";
      import { KnowledgeStore } from "dsh-semantic-core";
      const [root, input, changed, replacement, code] = process.argv.slice(1);
      const request = JSON.parse(input);
      const link = fs.linkSync;
      fs.linkSync = (from, to) => {
        const result = link(from, to);
        if (basename(to) === request.id + ".yaml") {
          fs.writeFileSync(changed + ".outside", replacement);
          fs.renameSync(changed + ".outside", changed);
        }
        return result;
      };
      syncBuiltinESMExports();
      try { new KnowledgeStore(root).attachLineage(request, "catalog-owner"); }
      catch (error) { if (error.diagnostics?.some((item) => item.code === code)) process.exit(17); throw error; }
    `, root, JSON.stringify(input), changed, replacement, code], { encoding: "utf8" });
    assert.equal(child.status, 17, child.stderr);
    assert.deepEqual(store.get("asset", returns.id), returns);
    assert.equal(store.get("change", input.id).status, "applying");
  });
});

test("rejects stale identity and association, ambiguity, repeated selections and cycles before writing", (t) => {
  const { store, orders, returns, shipments, file, write, request } = setup(t);
  const input = request();
  write({ ...orders, description: "changed upstream" });
  assert.throws(() => store.attachLineage(input, owner), diagnostic("LINEAGE_STALE_CONFLICT", "/id"));
  const next = request();
  const path = file(returns, ".yml");
  renameSync(path, file(returns));
  assert.throws(() => store.attachLineage(next, owner), diagnostic("LINEAGE_STALE_CONFLICT", "/upstream/1/locator"));
  const fresh = request();
  assert.throws(() => store.attachLineage({ ...fresh, selected: [...fresh.selected, fresh.selected[0]] }, owner),
    diagnostic("LINEAGE_INPUT"));
  write({ ...returns, upstream: [orderLocator, orderLocator] });
  assert.equal(store.getLineageCandidates(upstream).members.find(({ id }) => id === returns.id).revision, undefined);
  assert.throws(() => store.attachLineage(fresh, owner), diagnostic("LINEAGE_AMBIGUOUS"));
  write(returns);
  write({ ...orders, upstream: [{ asset_id: shipments.id }] });
  const cycle = request();
  assert.ok(store.previewLineageAttachment(cycle).diagnostics.some(({ code }) => code === "CATALOG_LINEAGE_CYCLE"));
  assert.throws(() => store.attachLineage(cycle, owner), diagnostic("CATALOG_LINEAGE_CYCLE"));
  assert.equal(store.list("change").length, 0);
  assert.deepEqual(store.get("asset", returns.id), returns);
});

test("reports each member of an interrupted intent, preserves divergence and resumes the original decision", async (t) => {
  const { root, store, shipments, returns, file, write, request } = setup(t);
  const input = request();
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { KnowledgeStore } from "dsh-semantic-core";
    const [root, input, target] = process.argv.slice(1);
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to.toLowerCase() === target.toLowerCase()) throw new Error("interrupt after first member");
      return rename(from, to);
    };
    syncBuiltinESMExports();
    try { new KnowledgeStore(root).attachLineage(JSON.parse(input), "catalog-owner"); }
    catch (error) { if (error.diagnostics?.[0]?.code === "STORAGE_PUBLISH") process.exit(17); throw error; }
  `, root, JSON.stringify(input), file(shipments)], { encoding: "utf8" });
  assert.equal(child.status, 17, child.stderr);
  const publishedPath = file(returns, ".yml");
  const published = readFileSync(publishedPath);
  const original = readFileSync(file(shipments));
  const live = new KnowledgeStore(root);
  const first = live.getLineageAttachment(input.id);
  const tool = knowledgeDiscoveryTools(live).find(({ name }) => name === "get_knowledge_change");
  const read = () => tool.execute({ id: input.id }, { agent: { session: { id: "check" } }, signal: AbortSignal.timeout(5000) });
  const detail = await read();
  assert.equal(detail.change.status, "applying");
  assert.deepEqual(detail.change, first.record);
  assert.ok(detail.diagnostics.some(({ code }) => code === "CHANGE_NOT_SETTLED"));
  const { items: [preview] } = await tool.execute({ ids: [input.id], view: "review" },
    { agent: { session: { id: "check" } }, signal: AbortSignal.timeout(5000) });
  assert.equal(preview.basis, "lineage_attachment");
  assert.equal(preview.status, "applying");
  assert.deepEqual(preview.members.map(member => member.id), [returns.id, shipments.id]);
  assert.ok(preview.members.every(member => member.diff.some(change => change.after === upstream)));
  assert.deepEqual(first.members.map(({ status }) => status), ["published", "pending"]);
  for (const documentId of [input.upstreamId, returns.id, shipments.id]) {
    const { changes: [change], total } = live.listPendingChanges({ status: "open", kind: "asset", documentId });
    assert.equal(total, 1);
    assert.equal(change.id, input.id);
    assert.deepEqual(change.matched_documents, [{ type: "asset", id: documentId }]);
    const lookup = () => live.getPublishedKnowledge("asset", documentId);
    if (documentId === shipments.id) assert.throws(lookup, diagnostic("CATALOG_LOCATOR_RESOLVED"));
    else assert.equal(lookup().applying_changes[0].id, input.id);
  }
  assert.deepEqual(live.listDocumentHistory("asset", shipments.id), [first.record]);
  assert.ok(live.previewMaintenance({ kind: "asset", documentId: shipments.id }).blockers.some(({ id, path }) =>
    id === input.id && path === "/lineage_attachment/members/1/id"));
  write({ ...shipments, description: "outside write" });
  const conflict = live.getLineageAttachment(input.id);
  assert.deepEqual(conflict.members.map(({ status }) => status), ["published", "conflict"]);
  assert.ok((await read()).diagnostics.some(({ code, relatedId }) =>
    code === "LINEAGE_RECOVERY_CONFLICT" && relatedId === shipments.id));
  assert.equal(conflict.diagnostics[0].relatedId, shipments.id);
  assert.equal(conflict.diagnostics[0].path, "/description");
  assert.throws(() => live.resumeLineageAttachment(input.id), diagnostic("LINEAGE_RECOVERY_CONFLICT", "/description"));
  assert.deepEqual(live.get("change", input.id), first.record);
  assert.equal(live.get("asset", shipments.id).description, "outside write");
  writeFileSync(file(shipments), original);
  const applied = live.attachLineage(input, owner);
  assert.equal(applied.status, "applied");
  assert.deepEqual(applied.lineage_attachment, first.record.lineage_attachment);
  assert.deepEqual(readFileSync(publishedPath), published);
  assert.deepEqual(live.resumeLineageAttachment(input.id), applied);
  assert.equal(live.list("change").length, 1);
  assert.equal(validateCatalog(root).ok, true);
});
