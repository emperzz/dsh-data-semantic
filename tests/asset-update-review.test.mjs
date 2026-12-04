import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { KnowledgeStore, validateCandidate, validateCatalog } from "dsh-semantic-core";
import { stringify } from "yaml";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const field = { schema_version: "4.1", id: "01K00000000000000000000003", name: "order_id", semantic_type: "identifier" };
const asset = {
  schema_version: "4.1", id: "analytics.orders", database: "analytics",
  kind: "table", table_name: "orders", source_system: "mysql", description: "Old description",
  columns: [{ name: "id", data_type: "bigint", field_id: field.id }],
};
const metadata = {
  assetId: asset.id, proposer: "assistant", rationale: "Verified source data.",
  dshSessionId: "session-1", evidence: [{ source: "ddl", locator: "orders.sql#L1" }],
};
const reviewer = { by: "reviewer", note: "Verified candidate" };
const editId = "01K00000000000000000000001";
const humanAsset = { ...asset, display_name: "Human title" };
const edit = { id: editId, assetId: asset.id, before: asset, after: humanAsset, by: "owner", note: "Owner edit" };
const newAsset = { ...asset, id: "analytics.returns", table_name: "returns" };
const creation = { id: editId, after: newAsset, by: "owner" };

function catalog(t) {
  const root = mkdtempSync(join(tmpdir(), "semantic-asset-update-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  store.create("field", field);
  store.create("asset", asset);
  const directory = join(root, "assets");
  const name = readdirSync(directory)[0];
  const path = join(directory, name.replace(/\.yaml$/u, ".yml"));
  renameSync(join(directory, name), path);
  return { root, store, path, changePath: (id) => join(root, "changes", id + ".yaml") };
}

const hasCode = (code, path) => (error) => error.diagnostics?.some((item) =>
  item.code === code && (path === undefined || basename(path) === basename(item.source) || path === item.path)) === true;

function submit(store, proposal = { description: "Assistant description" }) {
  return store.submitAssetUpdate({ ...metadata, proposal });
}

test("publishes an audited manual creation once without allowing generic audit writes", (t) => {
  const { root, store } = catalog(t);
  store.validateAssetDraft(undefined, newAsset);
  assert.deepEqual(store.listAssetEdits(newAsset.id), []);
  const record = store.createAsset(creation);
  assert.equal(record.operation, "create");
  assert.equal(record.origin, "human");
  assert.equal(record.status, "applied");
  assert.deepEqual(record.apply, { at: record.created_at, after: newAsset });
  assert.deepEqual(new KnowledgeStore(root).get("asset", newAsset.id), newAsset);
  assert.deepEqual(store.listAssetWorkflow(newAsset.id), [record]);
  assert.deepEqual(store.createAsset(creation), record);
  assert.throws(() => store.createAsset({ ...creation, by: "different-owner" }), hasCode("ASSET_EDIT_REQUEST_CONFLICT"));
  const otherId = "01K00000000000000000000002";
  assert.throws(() => store.createAsset({ ...creation, id: otherId }), hasCode("ASSET_CREATION_TARGET_EXISTS"));
  assert.throws(() => store.create("change", { ...record, id: otherId }), hasCode("ASSET_UPDATE_WORKFLOW_REQUIRED"));
  assert.throws(() => store.replace("change", record.id, { ...record, proposer: "forged" }), hasCode("ASSET_UPDATE_WORKFLOW_REQUIRED"));
  assert.equal(validateCandidate("change", { ...record, apply: { ...record.apply, after: { id: newAsset.id } } }).ok, false);
  assert.equal(validateCatalog(root).ok, true);
});

test("manual creation preserves the existing pending assistant proposal and reports candidate errors", (t) => {
  const { store, changePath } = catalog(t);
  const invalid = { ...newAsset, columns: [{ ...newAsset.columns[0], field_id: "01K00000000000000000000009" }] };
  assert.throws(() => store.createAsset({ ...creation, after: invalid }), (error) =>
    error.diagnostics.some((item) => item.path === "/columns/0/field_id" && item.source === error.candidateSource));
  const pending = store.submitAssetCreation({ asset: newAsset, proposer: "assistant", rationale: "Verified" });
  const before = readFileSync(changePath(pending.id));
  assert.throws(() => store.createAsset(creation), hasCode("ASSET_CREATION_PENDING"));
  assert.deepEqual(readFileSync(changePath(pending.id)), before);
  assert.equal(store.get("asset", newAsset.id), undefined);
  assert.equal(store.getAssetEdit(creation.id), undefined);
});

for (const published of [false, true]) {
  test(`continues manual creation interrupted ${published ? "after" : "before"} publication`, (t) => {
    const { root, store } = catalog(t);
    const script = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { KnowledgeStore } from "dsh-semantic-core";
      const [root, stage, payload] = process.argv.slice(1);
      const link = fs.linkSync;
      fs.linkSync = (source, target) => {
        if (stage === "before" && target.includes("__analytics.returns__")) process.exit(42);
        return link(source, target);
      };
      const rename = fs.renameSync;
      fs.renameSync = (source, target) => {
        if (stage === "after") process.exit(42);
        return rename(source, target);
      };
      syncBuiltinESMExports();
      new KnowledgeStore(root).createAsset(JSON.parse(payload));
    `;
    const result = spawnSync(process.execPath,
      ["--input-type=module", "-e", script, root, published ? "after" : "before", JSON.stringify(creation)],
      { cwd: repoRoot, encoding: "utf8" });
    assert.equal(result.status, 42, result.stderr);
    const applying = store.getAssetEdit(creation.id);
    assert.equal(applying.status, "applying");
    assert.deepEqual(store.get("asset", newAsset.id), published ? newAsset : undefined);
    rmdirSync(join(root, ".write-lock"));
    if (published) {
      const directory = join(root, "assets");
      const path = join(directory, readdirSync(directory).find((name) => name.includes("__analytics.returns__")));
      const original = readFileSync(path);
      writeFileSync(path, stringify({ ...newAsset, display_name: "Different content" }));
      assert.throws(() => store.resumeAssetEdit(creation.id), hasCode("ASSET_CREATION_RECOVERY_CONFLICT"));
      assert.equal(store.getAssetEdit(creation.id).status, "applying");
      writeFileSync(path, Buffer.concat([Buffer.from("# preserved comment\n"), original]));
      const commented = readFileSync(path);
      assert.deepEqual(store.resumeAssetEdit(creation.id), { ...applying, status: "applied" });
      assert.deepEqual(readFileSync(path), commented);
    } else {
      assert.deepEqual(store.createAsset(creation), { ...applying, status: "applied" });
    }
    assert.deepEqual(store.get("asset", newAsset.id), newAsset);
    assert.equal(validateCatalog(root).ok, true);
  });
}

test("human edit preserves audit and invalidates a pending assistant baseline", (t) => {
  const { root, store, path, changePath } = catalog(t);
  const pending = submit(store);
  assert.deepEqual(new KnowledgeStore(root).listAssetUpdates(), [pending]);
  assert.equal(pending.dsh_session_id, metadata.dshSessionId);
  assert.deepEqual(pending.evidence, metadata.evidence);
  assert.deepEqual(pending.proposal_base, asset);
  assert.deepEqual(store.get("asset", asset.id), asset);
  assert.throws(() => submit(store), hasCode("ASSET_UPDATE_PENDING"));
  const pendingBytes = readFileSync(changePath(pending.id));

  const edited = store.editAsset(edit);
  assert.equal(edited.origin, "human");
  assert.equal(edited.proposer, edit.by);
  assert.equal(edited.rationale, edit.note);
  assert.deepEqual(edited.apply, { at: edited.created_at, before: asset, after: humanAsset });
  assert.deepEqual(store.listAssetEdits(asset.id), [edited]);
  assert.deepEqual(store.editAsset(edit), edited);
  assert.throws(() => store.editAsset({ ...edit, note: "Changed" }), hasCode("ASSET_EDIT_REQUEST_CONFLICT"));
  assert.throws(() => store.editAsset({ ...edit, id: "01K00000000000000000000002" }), hasCode("ASSET_UPDATE_BASE_CONFLICT", path));
  assert.throws(() => store.approveAssetUpdate(pending.id, reviewer), hasCode("ASSET_UPDATE_BASE_CONFLICT", path));
  assert.deepEqual(readFileSync(changePath(pending.id)), pendingBytes);
  assert.equal(readdirSync(join(root, "changes")).length, 2);

  const rejected = store.rejectAssetUpdate(pending.id, reviewer);
  assert.deepEqual(store.rejectAssetUpdate(rejected.id, { by: "other" }), rejected);
  assert.throws(() => store.approveAssetUpdate(rejected.id, reviewer), hasCode("ASSET_UPDATE_REVIEW_CONFLICT"));
  const fresh = submit(store, { description: null, usage_notes: ["Use for count queries"] });
  const applied = store.approveAssetUpdate(fresh.id, reviewer);
  const { description, ...preserved } = humanAsset;
  assert.deepEqual(applied.apply, {
    at: applied.review.at, before: humanAsset, after: { ...preserved, usage_notes: ["Use for count queries"] },
  });
  assert.deepEqual(store.get("asset", asset.id), applied.apply.after);
  assert.deepEqual(store.approveAssetUpdate(fresh.id, { by: "other" }), applied);
  assert.ok(readFileSync(path).length);
  assert.equal(validateCatalog(root).ok, true);
});

test("invalid candidates and generic writes cannot change an asset or an audit", (t) => {
  const { root, store, path, changePath } = catalog(t);
  for (const proposal of [
    {}, { owner: null }, { database: "other" }, { columns: null },
    { columns: [{ name: "id", data_type: "bigint", field_id: "01K00000000000000000000009" }] },
  ]) {
    assert.throws(() => submit(store, proposal), (error) => error.diagnostics?.length > 0);
  }
  assert.throws(() => store.submitAssetUpdate({ ...metadata, assetId: "missing", proposal: { description: "New" } }),
    hasCode("ASSET_UPDATE_TARGET_MISSING"));
  assert.throws(() => store.editAsset({ ...edit, after: asset }), hasCode("ASSET_EDIT_NO_CHANGE"));
  assert.throws(() => store.editAsset({ ...edit, after: { ...humanAsset, source_system: "postgres" } }),
    hasCode("ASSET_UPDATE_IDENTITY", "/source_system"));
  const bytes = readFileSync(path);
  assert.throws(() => store.replace("asset", asset.id, humanAsset), hasCode("ASSET_UPDATE_WORKFLOW_REQUIRED"));
  assert.deepEqual(readFileSync(path), bytes);
  assert.deepEqual(readdirSync(join(root, "changes")), []);

  const pending = submit(store);
  const applied = store.approveAssetUpdate(pending.id, reviewer);
  const before = readFileSync(changePath(applied.id));
  const legacy = { ...applied, id: editId };
  delete legacy.proposal_base;
  assert.throws(() => store.create("change", legacy), hasCode("ASSET_UPDATE_WORKFLOW_REQUIRED"));
  assert.throws(() => store.replace("change", applied.id, { ...legacy, id: applied.id, document: { type: "domain", id: "other" } }),
    hasCode("ASSET_UPDATE_WORKFLOW_REQUIRED"));
  assert.deepEqual(readFileSync(changePath(applied.id)), before);
  const missingBefore = { ...applied, apply: { at: applied.apply.at, after: applied.apply.after } };
  assert.equal(validateCandidate("change", missingBefore).ok, false);
  const changedEdit = store.editAsset({ ...edit, before: applied.apply.after });
  assert.equal(validateCandidate("change", { ...changedEdit, apply: { ...changedEdit.apply, before: { id: asset.id } } }).ok, false);
  assert.throws(() => store.replace("change", changedEdit.id, { ...legacy, id: changedEdit.id }), hasCode("ASSET_UPDATE_WORKFLOW_REQUIRED"));
});

function interrupt(root, action, id, stage) {
  const script = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { KnowledgeStore } from "dsh-semantic-core";
    const [root, action, id, stage, payload] = process.argv.slice(1);
    const rename = fs.renameSync;
    let replacements = 0;
    fs.renameSync = (source, target) => {
      if (++replacements === Number(stage)) process.exit(42);
      return rename(source, target);
    };
    syncBuiltinESMExports();
    const store = new KnowledgeStore(root);
    const input = JSON.parse(payload);
    if (action === "approve") store.approveAssetUpdate(id, input);
    else store.editAsset(input);
  `;
  const result = spawnSync(process.execPath,
    ["--input-type=module", "-e", script, root, action, id, String(stage), JSON.stringify(action === "approve" ? reviewer : edit)],
    { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 42, result.stderr);
}

for (const [action, stage, published] of [["approve", 2, false], ["approve", 3, true], ["edit", 1, false], ["edit", 2, true]]) {
  test(`recovers ${action} interrupted ${published ? "after" : "before"} asset publication`, (t) => {
    const { root, store, path } = catalog(t);
    const pending = action === "approve" ? submit(store) : undefined;
    const id = pending?.id ?? editId;
    interrupt(root, action, id, stage);
    const applying = store.get("change", id);
    assert.equal(applying.status, "applying");
    const after = action === "approve" ? { ...asset, description: "Assistant description" } : humanAsset;
    assert.deepEqual(applying.apply.before, asset);
    assert.deepEqual(applying.apply.after, after);
    assert.deepEqual(store.get("asset", asset.id), published ? after : asset);
    const retry = () => action === "approve" ? store.approveAssetUpdate(id, { by: "other" }) : store.resumeAssetEdit(id);
    assert.throws(retry, hasCode("CATALOG_BUSY"));
    rmdirSync(join(root, ".write-lock"));
    const bytes = readFileSync(path);
    assert.deepEqual(retry(), { ...applying, status: "applied" });
    assert.deepEqual(retry(), { ...applying, status: "applied" });
    assert.deepEqual(store.get("asset", asset.id), after);
    assert.equal(readdirSync(join(root, "changes")).filter((name) => name.endsWith(".yaml")).length, 1);
    if (published) assert.deepEqual(readFileSync(path), bytes);
    assert.equal(validateCatalog(root).ok, true);
  });
}

test("a divergent asset blocks recovery and preserves the original intent", (t) => {
  const { root, store, path, changePath } = catalog(t);
  const pending = submit(store);
  interrupt(root, "approve", pending.id, 2);
  rmdirSync(join(root, ".write-lock"));
  const bytes = readFileSync(changePath(pending.id));
  writeFileSync(path, stringify(humanAsset));
  assert.throws(() => store.approveAssetUpdate(pending.id, reviewer), hasCode("ASSET_UPDATE_RECOVERY_CONFLICT", path));
  assert.deepEqual(readFileSync(changePath(pending.id)), bytes);
  assert.deepEqual(store.get("asset", asset.id), humanAsset);
});

test("approval and recovery recheck the open proposal before granting settled-history compatibility", (t) => {
  const { root, store, path, changePath } = catalog(t);
  const pending = submit(store);
  const badProposal = { ...pending.proposal, owner: null };
  const file = changePath(pending.id);
  const candidate = { ...asset, ...pending.proposal };
  const review = { ...reviewer, outcome: "approved", at: pending.created_at };
  for (const record of [
    { ...pending, proposal: badProposal },
    { ...pending, proposal: badProposal, status: "applying", review, apply: { at: review.at, before: asset, after: candidate } },
  ]) {
    writeFileSync(file, stringify(record, { aliasDuplicateObjects: false }));
    assert.ok(validateCatalog(root).diagnostics.some(({ code }) => code === "CHANGE_PROPOSAL_UNKNOWN_FIELD"));
    const oldAsset = readFileSync(path);
    const oldRecord = readFileSync(file);
    assert.throws(() => store.approveAssetUpdate(pending.id, reviewer), hasCode("CHANGE_PROPOSAL_UNKNOWN_FIELD", "/proposal/owner"));
    assert.deepEqual(readFileSync(file), oldRecord);
    assert.deepEqual(readFileSync(path), oldAsset);
  }

  writeFileSync(file, stringify({ ...pending, proposal: badProposal }));
  assert.equal(store.rejectAssetUpdate(pending.id, reviewer).status, "rejected");
  assert.equal(validateCatalog(root).ok, true);
});
