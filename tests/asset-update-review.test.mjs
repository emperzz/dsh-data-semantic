import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { KnowledgeStorageError, KnowledgeStore, validateCandidate, validateCatalog } from "dsh-semantic-core";
import { stringify } from "yaml";
import { interruptStoreWrite } from "./support/interrupt-store-write.mjs";
import { seedDocument } from "./support/seed-document.mjs";
import { isAssetUpdateProposal, isAssetEdit } from "../packages/semantic-core/src/changes/asset-update.ts";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const field = { id: "01K00000000000000000000003", name: "order_id", semantic_type: "identifier" };
const asset = {
  id: "analytics.orders", database: "analytics",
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
  seedDocument(root, "field", field);
  seedDocument(root, "asset", asset);
  const directory = join(root, "assets");
  const name = readdirSync(directory)[0];
  const path = join(directory, name.replace(/\.yaml$/u, ".yml"));
  renameSync(join(directory, name), path);
  return { root, store, path, changePath: (id) => join(root, "changes", id + ".yaml") };
}

const hasCode = (code, path) => (error) => error.diagnostics?.some((item) =>
  item.code === code && (path === undefined || basename(path) === basename(item.source) || path === item.path)) === true;

function submit(store, proposal = { description: "Assistant description" }) {
  const current = store.get("asset", asset.id);
  const before = Object.fromEntries(Object.keys(proposal).map(key => [key, current[key] ?? null]));
  return store.submitAssetUpdate({ ...metadata, before, proposal });
}

function submitColumn(store) {
  return store.submitAssetUpdate({
    ...metadata, requestId: "column-notes",
    columnPatch: [{ name: "id", property: "notes", before: null, after: "From DDL" }],
  });
}

test("targeted column approval merges into the live asset and audits its actual snapshots", (t) => {
  const { root, store } = catalog(t);
  const pending = submitColumn(store);
  const live = { ...humanAsset, columns: [{ ...asset.columns[0], data_type: "integer" }] };
  store.editAsset({ ...edit, after: live });
  const check = store.preflightAssetUpdate(pending.id);
  assert.equal(check.ok, true);
  assert.deepEqual(check.candidate, { ...live, columns: [{ ...live.columns[0], notes: "From DDL" }] });
  const applied = store.approveAssetUpdate(pending.id, { ...reviewer, basis: check.basis });
  assert.deepEqual(applied.apply.before, live);
  assert.deepEqual(applied.apply.after, check.candidate);
  assert.deepEqual(applied.proposal_base, asset);
  assert.deepEqual(submitColumn(store), applied);
  assert.equal(validateCatalog(root).ok, true);
});

test("BIRD physical column names can be referenced and updated by their exact names", (t) => {
  const { root, store } = catalog(t);
  const names = [
    "Free Meal Count (K-12)",
    "Charter School (Y/N)",
    "Percent (%) Eligible Free (K-12)",
    "Percent (%) Eligible FRPM (K-12)",
    "Percent (%) Eligible Free (Ages 5-17)",
    "Percent (%) Eligible FRPM (Ages 5-17)",
  ];
  const columns = names.map((name) => ({ ...asset.columns[0], name }));
  const before = { ...asset, columns, grain_columns: [names], partitioning: { keys: names.slice(1, 3) } };
  assert.deepEqual(validateCandidate("asset", before).diagnostics, []);
  store.editAsset({ ...edit, after: before });

  const updated = columns.slice(1).map((column) => ({ ...column, notes: "From DDL" }));
  const after = { ...before, columns: [columns[0], ...updated] };
  const pending = store.submitAssetUpdate({
    ...metadata, proposal: { columns: after.columns },
    columnPatch: updated.map(({ name, notes }) => ({ name, property: "notes", before: null, after: notes })),
  });
  const check = store.preflightAssetUpdate(pending.id);
  assert.equal(check.ok, true);
  const applied = store.approveAssetUpdate(pending.id, { ...reviewer, basis: check.basis });
  assert.deepEqual(applied.apply.after, after);
  assert.deepEqual(store.get("asset", asset.id), after);
  assert.equal(validateCatalog(root).ok, true);

  for (const name of ["", "  ", "table.column"]) {
    const invalid = { ...asset, columns: [{ ...asset.columns[0], name }] };
    assert.ok(validateCandidate("asset", invalid).diagnostics.some(({ path }) => path === "/columns/0/name"));
  }
});

test("correcting a substituted name requires the same correction in grain and partition keys", (t) => {
  const { store, root } = catalog(t);
  const previous = { ...asset, grain_columns: [["id"]], partitioning: { keys: ["id"] } };
  store.editAsset({ ...edit, after: previous });
  const columns = [{ ...asset.columns[0], name: "#id" }];
  assert.throws(() => submit(store, { columns }), error =>
    ["/grain_columns/0/0", "/partitioning/keys/0"].every(path => error.diagnostics.some(d => d.path === path)));
  assert.deepEqual(store.get("asset", asset.id), previous);
  const patch = { columns, grain_columns: [["#id"]], partitioning: { keys: ["#id"] } };
  const pending = submit(store, patch);
  const applied = store.approveAssetUpdate(pending.id, reviewer);
  assert.deepEqual(applied.apply.before, previous);
  assert.deepEqual(store.get("asset", asset.id), { ...asset, ...patch });
  assert.equal(validateCatalog(root).ok, true);
});

test("a targeted proposal declares the exact property delta and keeps submitted column membership", (t) => {
  const { store } = catalog(t);
  const proposal = { columns: [{ ...asset.columns[0], notes: "DDL note" }] };
  const change = { name: "id", property: "notes", before: null, after: "DDL note" };
  for (const invalid of [
    { proposal, columnPatch: [{ ...change, before: "Not in the baseline" }] },
    { proposal: { columns: [...proposal.columns, { ...asset.columns[0], name: "id_copy" }] }, columnPatch: [change] },
    { proposal, columnPatch: [change, change] },
  ]) {
    assert.throws(() => store.submitAssetUpdate({ ...metadata, ...invalid }), hasCode("CHANGE_INVALID_COLUMN_PATCH"));
  }
  assert.deepEqual(store.listWorkbenchChanges().filter(isAssetUpdateProposal), []);
});

test("column proposals preserve whitespace when checking both inputs and replaying approval", (t) => {
  const { store } = catalog(t);
  const input = { ...metadata, requestId: "exact-notes",
    columnPatch: [{ name: "id", property: "notes", before: null, after: " \n" }] };
  const proposal = { columns: [{ ...asset.columns[0], notes: "\n" }] };
  assert.throws(() => store.submitAssetUpdate({ ...input, proposal }), hasCode("CHANGE_INVALID_COLUMN_PATCH"));
  const pending = store.submitAssetUpdate(input);
  const check = store.preflightAssetUpdate(pending.id);
  const applied = store.approveAssetUpdate(pending.id, { ...reviewer, basis: check.basis });
  assert.deepEqual(store.submitAssetUpdate(input), applied);
  assert.equal(store.get("asset", asset.id).columns[0].notes, " \n");
});

test("column conflicts expose the instance path and all values without publishing", (t) => {
  const { store, path } = catalog(t);
  const pending = submitColumn(store);
  store.editAsset({ ...edit, after: { ...asset, columns: [{ ...asset.columns[0], notes: "Human notes" }] } });
  const bytes = readFileSync(path);
  const check = store.preflightAssetUpdate(pending.id);
  assert.equal(check.ok, false);
  const conflict = check.diagnostics.find((item) => item.code === "ASSET_UPDATE_COLUMN_CONFLICT");
  assert.equal(conflict.path, "/columns/0/notes");
  assert.deepEqual(conflict.columnConflict, { name: "id", property: "notes", before: null, current: "Human notes", after: "From DDL" });
  assert.throws(() => store.approveAssetUpdate(pending.id, { ...reviewer, basis: "0".repeat(64) }),
    hasCode("ASSET_UPDATE_COLUMN_CONFLICT"));
  assert.deepEqual(readFileSync(path), bytes);
});

test("a targeted review draft cannot replace fields changed after its editor opened", (t) => {
  const { store } = catalog(t);
  const pending = submitColumn(store);
  const base = store.preflightAssetUpdate(pending.id).candidate;
  const draft = { ...base, columns: [{ ...base.columns[0], notes: "Reviewed" }] };
  assert.equal(store.preflightAssetUpdate(pending.id, draft, base).ok, true);
  store.editAsset(edit);
  const stale = store.preflightAssetUpdate(pending.id, draft, base);
  assert.equal(stale.ok, false);
  assert.equal(stale.diagnostics[0].code, "ASSET_UPDATE_DRAFT_CONFLICT");
  assert.equal(store.get("asset", asset.id).display_name, humanAsset.display_name);
});

test("edited approval protects its candidate and directory basis and preserves submitted evidence", (t) => {
  const { root, store } = catalog(t);
  const pending = submit(store);
  const first = store.preflightAssetUpdate(pending.id);
  const after = { ...first.candidate, description: "Reviewer description" };
  assert.throws(() => store.approveAssetUpdate(pending.id, { ...reviewer, candidate: after, basis: first.basis }),
    hasCode("ASSET_UPDATE_PREFLIGHT_CONFLICT"));
  const edited = store.preflightAssetUpdate(pending.id, after);
  seedDocument(root, "field", { ...field, name: "customer_id", id: "01K00000000000000000000002" });
  assert.throws(() => store.approveAssetUpdate(pending.id, { ...reviewer, candidate: after, basis: edited.basis }),
    hasCode("ASSET_UPDATE_PREFLIGHT_CONFLICT"));
  assert.equal(store.preflightAssetUpdate(pending.id, asset).ok, false);
  const fresh = store.preflightAssetUpdate(pending.id, after);
  const applied = store.approveAssetUpdate(pending.id, { ...reviewer, candidate: after, basis: fresh.basis });
  assert.equal(applied.review.outcome, "approved_with_edits");
  assert.deepEqual(applied.proposal, pending.proposal);
  assert.deepEqual(applied.evidence, pending.evidence);
  assert.deepEqual(applied.apply.after, after);
  assert.equal(validateCatalog(root).ok, true);
});

function legacyUnchangedUpdate(root) {
  const pending = { id: editId, document: { type: "asset", id: asset.id },
    operation: "update", status: "pending", origin: "agent", proposer: metadata.proposer, rationale: metadata.rationale,
    proposal_base: asset, proposal: { description: asset.description }, created_at: new Date().toISOString(),
    dsh_session_id: metadata.dshSessionId };
  seedDocument(root, "change", pending);
  return pending;
}

test("an older update with no effective differences stays available for rejection", (t) => {
  const { root, store } = catalog(t);
  assert.throws(() => submit(store, { description: asset.description }), hasCode("ASSET_UPDATE_NO_CHANGE"));
  const pending = legacyUnchangedUpdate(root);
  const result = store.preflightAssetUpdate(pending.id);
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0].code, "ASSET_UPDATE_NO_CHANGE");
  assert.throws(() => store.approveAssetUpdate(pending.id, reviewer), hasCode("ASSET_UPDATE_NO_CHANGE"));
  assert.equal(store.rejectAssetUpdate(pending.id, reviewer).status, "rejected");
});

test("only the originating session or owner can withdraw or replace a pending asset update", (t) => {
  const { root, store, changePath } = catalog(t);
  const pending = submit(store);
  const wrong = { sessionId: "other", by: "assistant" };
  const actor = { sessionId: metadata.dshSessionId, by: "assistant" };
  assert.throws(() => store.withdrawAssetUpdate(pending.id, wrong), hasCode("ASSET_UPDATE_AUTHORIZATION"));
  const replacement = { ...metadata, before: { description: asset.description }, proposal: { description: "Replacement" }, replaces: pending.id, requestId: "replacement-1" };
  assert.throws(() => store.submitAssetUpdate({ ...replacement, dshSessionId: wrong.sessionId }),
    hasCode("ASSET_UPDATE_AUTHORIZATION"));
  const bytes = readFileSync(changePath(pending.id));
  assert.throws(() => store.submitAssetUpdate({ ...replacement, proposal: { description: false } }),
    (error) => error.diagnostics?.length > 0);
  assert.throws(() => store.submitAssetUpdate({ ...replacement, proposal: { description: asset.description } }),
    hasCode("ASSET_UPDATE_NO_CHANGE"));
  assert.deepEqual(readFileSync(changePath(pending.id)), bytes);
  assert.equal(store.getAssetUpdate(pending.id).status, "pending");
  const next = store.submitAssetUpdate(replacement);
  assert.deepEqual(store.submitAssetUpdate(replacement), next);
  assert.throws(() => store.submitAssetUpdate({ ...replacement, proposal: { description: "Different" } }),
    hasCode("ASSET_UPDATE_REQUEST_CONFLICT"));
  const original = store.getAssetUpdate(pending.id);
  assert.equal(original.status, "superseded");
  assert.equal(original.superseded_by, next.id);
  assert.equal(next.replaces, pending.id);
  assert.throws(() => store.approveAssetUpdate(pending.id, reviewer), hasCode("ASSET_UPDATE_REVIEW_CONFLICT"));
  const withdrawn = store.withdrawAssetUpdate(next.id, actor);
  assert.equal(withdrawn.status, "withdrawn");
  assert.deepEqual(store.withdrawAssetUpdate(next.id, actor), withdrawn);
  assert.equal(store.getAssetUpdate(pending.id).status, "superseded");
  const { items } = store.verifyKnowledgeChanges([pending.id, next.id]);
  assert.deepEqual(items.map(row => [row.status, row.verified]), [["superseded", false], ["withdrawn", false]]);
  assert.equal(items[0].superseded_by, next.id);
  assert.equal(validateCatalog(root).ok, true);
});

test("publishes an audited manual creation once", (t) => {
  const { root, store } = catalog(t);
  store.validateAssetDraft(undefined, newAsset);
  assert.deepEqual(store.listDocumentHistory("asset", newAsset.id).filter(isAssetEdit), []);
  const record = store.createAsset(creation);
  assert.equal(record.operation, "create");
  assert.equal(record.origin, "human");
  assert.equal(record.status, "applied");
  assert.deepEqual(record.apply, { at: record.created_at, after: newAsset });
  assert.deepEqual(new KnowledgeStore(root).get("asset", newAsset.id), newAsset);
  assert.deepEqual(store.listDocumentHistory("asset", newAsset.id), [record]);
  assert.deepEqual(store.createAsset(creation), record);
  assert.throws(() => store.createAsset({ ...creation, by: "different-owner" }), hasCode("ASSET_EDIT_REQUEST_CONFLICT"));
  const otherId = "01K00000000000000000000002";
  assert.throws(() => store.createAsset({ ...creation, id: otherId }), hasCode("ASSET_CREATION_TARGET_EXISTS"));
  assert.equal(validateCandidate("change", { ...record, apply: { ...record.apply, after: { id: newAsset.id } } }).ok, false);
  assert.equal(validateCatalog(root).ok, true);
});

test("manual creation preserves the existing pending assistant proposal and reports candidate errors", (t) => {
  const { store, changePath } = catalog(t);
  const invalid = { ...newAsset, columns: [{ ...newAsset.columns[0], field_id: "01K00000000000000000000009" }] };
  assert.throws(() => store.createAsset({ ...creation, after: invalid }), (error) =>
    error.diagnostics.some((item) => item.path === "/columns/0/field_id" && item.source === error.candidateSource));
  const pending = store.submitAssetCreation({ asset: newAsset, proposer: "assistant", dshSessionId: "orders-session", rationale: "Verified" });
  const before = readFileSync(changePath(pending.id));
  assert.throws(() => store.createAsset(creation), hasCode("ASSET_CREATION_PENDING"));
  assert.deepEqual(readFileSync(changePath(pending.id)), before);
  assert.equal(store.get("asset", newAsset.id), undefined);
  assert.equal(store.getWorkbenchChangeDetail(creation.id), undefined);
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
    const applying = store.getWorkbenchChangeDetail(creation.id);
    assert.equal(applying.status, "applying");
    assert.deepEqual(store.get("asset", newAsset.id), published ? newAsset : undefined);
    rmdirSync(join(root, ".write-lock"));
    if (published) {
      const directory = join(root, "assets");
      const path = join(directory, readdirSync(directory).find((name) => name.includes("__analytics.returns__")));
      const original = readFileSync(path);
      writeFileSync(path, stringify({ ...newAsset, display_name: "Different content" }));
      assert.throws(() => store.resumeAssetEdit(creation.id), hasCode("ASSET_CREATION_RECOVERY_CONFLICT"));
      assert.equal(store.getWorkbenchChangeDetail(creation.id).status, "applying");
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
  assert.deepEqual(new KnowledgeStore(root).listWorkbenchChanges().filter(isAssetUpdateProposal), [pending]);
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
  assert.deepEqual(store.listDocumentHistory("asset", asset.id).filter(isAssetEdit), [edited]);
  assert.deepEqual(store.editAsset(edit), edited);
  assert.throws(() => store.editAsset({ ...edit, note: "Changed" }), hasCode("ASSET_EDIT_REQUEST_CONFLICT"));
  assert.throws(() => store.editAsset({ ...edit, id: "01K00000000000000000000002" }), hasCode("ASSET_UPDATE_BASE_CONFLICT", path));
  assert.throws(() => store.approveAssetUpdate(pending.id, reviewer), hasCode("ASSET_UPDATE_BASE_CONFLICT", path));
  assert.deepEqual(readFileSync(changePath(pending.id)), pendingBytes);
  assert.equal(readdirSync(join(root, "changes")).length, 2);

  const rejected = store.rejectAssetUpdate(pending.id, reviewer);
  assert.deepEqual(store.rejectAssetUpdate(rejected.id, { by: "other" }), rejected);
  const [decision] = store.verifyKnowledgeChanges([rejected.id]).items;
  assert.equal(decision.status, "rejected");
  assert.deepEqual(decision.review, rejected.review);
  assert.equal(decision.verified, false);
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

test("invalid candidates preserve the asset and incomplete audit snapshots are rejected", (t) => {
  const { root, store, path } = catalog(t);
  const bytes = readFileSync(path);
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
  assert.deepEqual(readFileSync(path), bytes);
  assert.deepEqual(readdirSync(join(root, "changes")), []);

  const pending = submit(store);
  const applied = store.approveAssetUpdate(pending.id, reviewer);
  assert.equal(validateCandidate("change", { ...applied, proposal_base: undefined }).ok, false);
  const missingBefore = { ...applied, apply: { at: applied.apply.at, after: applied.apply.after } };
  assert.equal(validateCandidate("change", missingBefore).ok, false);
  const changedEdit = store.editAsset({ ...edit, before: applied.apply.after });
  assert.equal(validateCandidate("change", { ...changedEdit, apply: { ...changedEdit.apply, before: { id: asset.id } } }).ok, false);
});

test("resumes the first edited approval and blocks withdrawal and replacement during settlement", (t) => {
  const { root, store, path } = catalog(t);
  const pending = submitColumn(store);
  store.editAsset(edit);
  const base = store.preflightAssetUpdate(pending.id).candidate;
  const candidate = { ...base, columns: [{ ...base.columns[0], notes: "Human checked" }] };
  const check = store.preflightAssetUpdate(pending.id, candidate, base);
  interruptStoreWrite(root, 3, "approveAssetUpdate", pending.id, { ...reviewer, candidate, draftBase: base, basis: check.basis });
  rmdirSync(join(root, ".write-lock"));
  const published = readFileSync(path);
  const applying = store.getAssetUpdate(pending.id);
  assert.equal(applying.status, "applying");
  assert.deepEqual(submitColumn(store), applying);
  assert.equal(applying.review.outcome, "approved_with_edits");
  assert.deepEqual(applying.apply.before, humanAsset);
  assert.deepEqual(applying.apply.after, candidate);
  assert.deepEqual(store.getKnowledgeChange(pending.id).candidate, candidate);
  const recordPath = join(root, "changes", pending.id + ".yaml");
  const saved = readFileSync(recordPath);
  writeFileSync(recordPath, stringify({ ...applying, apply: { ...applying.apply, after: { ...candidate, display_name: 123 } } }));
  assert.throws(() => store.getKnowledgeChange(pending.id), KnowledgeStorageError);
  writeFileSync(recordPath, saved);
  assert.throws(() => store.withdrawAssetUpdate(pending.id, { by: "owner", owner: true }),
    hasCode("ASSET_UPDATE_REVIEW_CONFLICT"));
  assert.throws(() => store.submitAssetUpdate({ ...metadata, proposal: { description: "Replace" },
    requestId: "applying-replacement", replaces: pending.id }), hasCode("ASSET_UPDATE_REPLACEMENT_CONFLICT"));
  const applied = store.approveAssetUpdate(pending.id, { by: "other" });
  assert.deepEqual(applied, { ...applying, status: "applied" });
  assert.deepEqual(store.approveAssetUpdate(pending.id, reviewer), applied);
  assert.deepEqual(readFileSync(path), published);
  assert.equal(validateCatalog(root).ok, true);
});

for (const published of [false, true]) {
  test(`replacement is retryable after interruption ${published ? "after" : "before"} the successor becomes visible`, (t) => {
    const { root, store, changePath } = catalog(t);
    const pending = submit(store);
    const bytes = readFileSync(changePath(pending.id));
    const input = { ...metadata, replaces: pending.id, before: { description: asset.description }, proposal: { description: "Replacement" }, requestId: "atomic-replacement" };
    const script = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { KnowledgeStore } from "dsh-semantic-core";
      const [root, published, payload] = process.argv.slice(1);
      const link = fs.linkSync;
      fs.linkSync = (source, target) => {
        if (published === "true") link(source, target);
        process.exit(42);
      };
      syncBuiltinESMExports();
      new KnowledgeStore(root).submitAssetUpdate(JSON.parse(payload));
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, root, String(published), JSON.stringify(input)],
      { cwd: repoRoot, encoding: "utf8" });
    assert.equal(result.status, 42, result.stderr);
    assert.deepEqual(readFileSync(changePath(pending.id)), bytes);
    const pendingUpdates = () => store.listWorkbenchChanges().filter(record => isAssetUpdateProposal(record) && record.status === "pending");
    const first = pendingUpdates();
    assert.equal(first.length, 1);
    assert.equal(first[0].id === pending.id, !published);
    rmdirSync(join(root, ".write-lock"));
    const retried = store.submitAssetUpdate(input);
    if (published) assert.deepEqual(retried, first[0]);
    assert.equal(store.getAssetUpdate(pending.id).superseded_by, retried.id);
    assert.deepEqual(pendingUpdates(), [retried]);
    assert.equal(validateCatalog(root).ok, true);
  });
}

for (const [action, stage, published] of [["approve", 2, false], ["approve", 3, true], ["edit", 1, false], ["edit", 2, true]]) {
  test(`recovers ${action} interrupted ${published ? "after" : "before"} asset publication`, (t) => {
    const { root, store, path } = catalog(t);
    const pending = action === "approve" ? submit(store) : undefined;
    const id = pending?.id ?? editId;
    if (action === "approve") interruptStoreWrite(root, stage, "approveAssetUpdate", id, reviewer);
    else interruptStoreWrite(root, stage, "editAsset", edit);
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
  interruptStoreWrite(root, 2, "approveAssetUpdate", pending.id, reviewer);
  rmdirSync(join(root, ".write-lock"));
  const bytes = readFileSync(changePath(pending.id));
  writeFileSync(path, stringify(humanAsset));
  assert.throws(() => store.approveAssetUpdate(pending.id, reviewer), hasCode("ASSET_UPDATE_RECOVERY_CONFLICT", path));
  assert.deepEqual(readFileSync(changePath(pending.id)), bytes);
  assert.deepEqual(store.get("asset", asset.id), humanAsset);
});

test("approval, rejection and recovery cannot settle unknown proposal keys", (t) => {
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
  assert.throws(() => store.rejectAssetUpdate(pending.id, reviewer), hasCode("CHANGE_PROPOSAL_UNKNOWN_FIELD", "/proposal/owner"));
  assert.equal(store.getAssetUpdate(pending.id).status, "pending");
});

test("manual edits and ordinary approvals must change the published snapshot, including after a restart", (t) => {
  const { root, store, changePath } = catalog(t);
  const pending = legacyUnchangedUpdate(root);
  const review = { ...reviewer, at: pending.created_at, outcome: "approved" };
  assert.throws(() => store.approveAssetUpdate(pending.id, reviewer), hasCode("ASSET_UPDATE_NO_CHANGE"));
  const manual = { id: pending.id, document: pending.document, proposer: edit.by, origin: "human",
    workflow: "asset-edit", operation: "update", created_at: pending.created_at };
  const reopened = new KnowledgeStore(root);
  const path = changePath(pending.id);
  for (const [entry, code, resume] of [
    [{ ...pending, review }, "ASSET_UPDATE_SNAPSHOT_MISMATCH", () => reopened.approveAssetUpdate(pending.id, reviewer)],
    [manual, "ASSET_EDIT_SNAPSHOT_MISMATCH", () => reopened.resumeAssetEdit(manual.id)],
  ]) {
    for (const status of ["applying", "applied"]) {
      const record = { ...entry, status, apply: { at: review.at, before: asset, after: asset } };
      const text = stringify(record, { aliasDuplicateObjects: false });
      writeFileSync(path, text);
      assert.ok(validateCatalog(root).diagnostics.some((issue) => issue.code === code));
      if (status === "applying") assert.throws(resume, hasCode(code));
      assert.equal(readFileSync(path, "utf8"), text);
    }
  }
});
