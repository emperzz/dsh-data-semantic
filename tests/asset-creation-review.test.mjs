import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { KnowledgeStore, KnowledgeStorageError, validateCatalog } from "dsh-semantic-core";
import { knowledgeDiscoveryTools } from "../packages/semantic-plugin/src/knowledge-discovery-tools.ts";
import { stringify } from "yaml";
import { seedDocument } from "./support/seed-document.mjs";
import { interruptStoreWrite } from "./support/interrupt-store-write.mjs";
import { isAssetCreation } from "../packages/semantic-core/src/changes/asset-creation.ts";

const field = {
  id: "01K00000000000000000000001",
  name: "order_id", semantic_type: "identifier",
};
const review = { by: "reviewer", note: "Compare the DDL with the draft" };
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const run = promisify(execFile);

function asset(table = "orders") {
  return {
    id: "analytics." + table, kind: "table", database: "analytics",
    table_name: table, source_system: "mysql",
    columns: [{ name: "id", data_type: "bigint", field_id: field.id }],
  };
}

function catalog(t) {
  const root = mkdtempSync(join(tmpdir(), "semantic-review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  seedDocument(root, "field", field);
  return { root, store };
}

function proposal(candidate = asset()) {
  return {
    asset: candidate, proposer: "catalog-assistant", dshSessionId: "orders-session", rationale: "Register the orders table",
    evidence: [{ source: "ddl", detail: "CREATE TABLE orders", locator: "orders.sql#L1" }],
  };
}

function diagnostic(code, path) {
  return (error) => error instanceof KnowledgeStorageError &&
    error.diagnostics.some((item) => item.code === code && (!path || item.path === path));
}

function assetPath(root, candidate = asset()) {
  const digest = createHash("sha256").update(candidate.id).digest("hex");
  return join(root, "assets", `table__${candidate.id}__${digest}.yaml`);
}

function recordPath(root, { id }) {
  return join(root, "changes", id + ".yaml");
}

test("refuses to recover an automatic creation without its authorizing policy", (t) => {
  const { root, store } = catalog(t);
  const pending = store.submitAssetCreation(proposal());
  const oldIntent = { ...pending, status: "applying",
    review: { by: "automatic", at: pending.created_at, outcome: "approved", automatic: true },
    apply: { at: pending.created_at, after: pending.proposal } };
  writeFileSync(recordPath(root, pending), stringify(oldIntent));
  const missingPolicy = error => error.diagnostics?.some(issue => issue.path === "/review/policy");
  assert.throws(() => store.approveAssetCreation(pending.id, review), missingPolicy);
  assert.equal(store.get("asset", pending.document.id), undefined);
  assert.throws(() => store.getAssetCreation(pending.id), missingPolicy);
  assert.throws(() => store.getKnowledgeChange(pending.id), missingPolicy);
  assert.throws(() => store.listPendingChanges({ status: "open" }), missingPolicy);
  const damaged = { ...oldIntent, review: { ...oldIntent.review, automatic: false },
    apply: { ...oldIntent.apply, after: { ...pending.proposal, columns: [] } } };
  writeFileSync(recordPath(root, pending), stringify(damaged));
  assert.throws(() => store.getKnowledgeChange(pending.id), diagnostic("ASSET_CREATION_RECOVERY_CONFLICT"));
});

test("persists the candidate, rationale and evidence for review without publishing the asset", (t) => {
  const { root, store } = catalog(t);
  const input = proposal();
  const pending = store.submitAssetCreation(input);
  assert.match(pending.id, /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
  assert.ok(Number.isFinite(Date.parse(pending.created_at)));
  assert.deepEqual(pending, {
    id: pending.id, document: { type: "asset", id: input.asset.id },
    operation: "create", status: "pending", origin: "agent", proposer: input.proposer, dsh_session_id: input.dshSessionId,
    rationale: input.rationale, proposal: input.asset, evidence: input.evidence, created_at: pending.created_at,
  });
  input.asset.columns[0].name = "mutated";
  input.evidence[0].detail = "mutated";
  const reopened = new KnowledgeStore(root);
  assert.deepEqual(reopened.getAssetCreation(pending.id), pending);
  assert.deepEqual(reopened.getAssetCreation("missing"), undefined);
  assert.deepEqual(reopened.listWorkbenchChanges().filter(isAssetCreation), [pending]);
  assert.equal(reopened.get("asset", pending.document.id), undefined);
  assert.equal(validateCatalog(root).ok, true);
});

test("returns the same optional values as the persisted proposal", (t) => {
  const { root, store } = catalog(t);
  const input = proposal({ ...asset(), display_name: undefined });
  input.evidence[0].detail = undefined;
  const submitted = store.submitAssetCreation(input);
  assert.deepEqual(submitted, new KnowledgeStore(root).getAssetCreation(submitted.id));
  assert.equal(Object.hasOwn(submitted.proposal, "display_name"), false);
  assert.equal(Object.hasOwn(submitted.evidence[0], "detail"), false);
});

test("rejects malformed proposals, dangling references and duplicate targets before publishing", (t) => {
  const { root, store } = catalog(t);
  assert.throws(() => store.submitAssetCreation(null), diagnostic("ASSET_CREATION_METADATA", "/"));
  const { dshSessionId, ...missingSession } = proposal();
  assert.throws(() => store.submitAssetCreation(missingSession), diagnostic("ASSET_CREATION_METADATA", "/dsh_session_id"));
  assert.throws(() => store.submitAssetCreation({ ...proposal(), rationale: "  " }),
    diagnostic("ASSET_CREATION_METADATA", "/rationale"));
  assert.throws(() => store.submitAssetCreation({ ...proposal(), evidence: [{ source: "invalid" }] }),
    (error) => error.diagnostics?.some(({ kind, path }) => kind === "change" && path === "/evidence/0/source"));
  assert.throws(() => store.submitAssetCreation({ ...proposal(), evidence: { source: "ddl" } }),
    (error) => error.diagnostics?.some(({ kind, path }) => kind === "change" && path === "/evidence"));
  assert.throws(() => store.submitAssetCreation(proposal({ ...asset(), kind: "invalid" })),
    (error) => error.diagnostics?.some(({ kind, path }) => kind === "asset" && path === "/kind"));
  const dangling = asset();
  dangling.columns[0].field_id = "01K00000000000000000000009";
  assert.throws(() => store.submitAssetCreation(proposal(dangling)), diagnostic("CATALOG_MISSING_FIELD"));
  assert.deepEqual(readdirSync(join(root, "changes")), []);
  assert.deepEqual(readdirSync(join(root, "assets")), []);

  seedDocument(root, "asset", asset("existing"));
  assert.throws(() => store.submitAssetCreation(proposal(asset("existing"))),
    diagnostic("ASSET_CREATION_TARGET_EXISTS"));
  const pending = store.submitAssetCreation(proposal());
  const bytes = readFileSync(recordPath(root, pending));
  assert.throws(() => store.submitAssetCreation(proposal()), diagnostic("ASSET_CREATION_PENDING"));
  assert.deepEqual(readdirSync(join(root, "changes")), [pending.id + ".yaml"]);
  assert.deepEqual(readFileSync(recordPath(root, pending)), bytes);
  assert.deepEqual(store.list("asset"), [asset("existing")]);
});

test("approves one proposal with its after snapshot and rejects a second without creating an asset", (t) => {
  const { root, store } = catalog(t);
  const pending = store.submitAssetCreation(proposal());
  const rejectedDraft = store.submitAssetCreation(proposal(asset("returns")));
  const approved = store.approveAssetCreation(pending.id, review);
  const rejected = store.rejectAssetCreation(rejectedDraft.id, { by: "other" });
  const reopened = new KnowledgeStore(root);
  assert.equal(approved.status, "applied");
  assert.deepEqual(approved.review, { ...review, outcome: "approved", at: approved.apply.at });
  assert.deepEqual(approved.apply, { at: approved.review.at, after: asset() });
  assert.deepEqual(reopened.get("asset", asset().id), approved.apply.after);
  assert.deepEqual(reopened.getAssetCreation(pending.id), approved);
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.review.outcome, "rejected");
  assert.equal(rejected.review.by, "other");
  assert.ok(Number.isFinite(Date.parse(rejected.review.at)));
  assert.equal(rejected.apply, undefined);
  assert.equal(reopened.get("asset", asset("returns").id), undefined);
  assert.deepEqual(reopened.getAssetCreation(rejected.id), rejected);
  assert.equal(validateCatalog(root).ok, true);
});

test("approves a valid candidate containing repeated object references", (t) => {
  const { root, store } = catalog(t);
  const issue = { description: "Known source limitation" };
  const pending = store.submitAssetCreation(proposal({ ...asset(), known_issues: Array(51).fill(issue) }));
  const approved = store.approveAssetCreation(pending.id, review);
  assert.deepEqual(approved.apply.after.known_issues, Array(51).fill(issue));
  assert.deepEqual(store.get("asset", asset().id), approved.apply.after);
  assert.equal(validateCatalog(root).ok, true);
});

test("repeated decisions return the first record and opposite decisions leave its bytes alone", (t) => {
  const { root, store } = catalog(t);
  const first = store.submitAssetCreation(proposal());
  const second = store.submitAssetCreation(proposal(asset("returns")));
  const decisions = [
    [first, "approveAssetCreation", "rejectAssetCreation"],
    [second, "rejectAssetCreation", "approveAssetCreation"],
  ];
  for (const [draft, decide, opposite] of decisions) {
    assert.throws(() => store[decide](draft.id, null), diagnostic("ASSET_CREATION_METADATA", "/review"));
    const settled = store[decide](draft.id, review);
    const path = recordPath(root, settled);
    const bytes = readFileSync(path);
    const retry = new KnowledgeStore(root);
    assert.deepEqual(retry[decide](draft.id, { by: "different" }), settled);
    assert.throws(() => retry[opposite](draft.id, review), diagnostic("ASSET_CREATION_REVIEW_CONFLICT"));
    assert.deepEqual(readFileSync(path), bytes);
  }
  assert.throws(() => store.rejectAssetCreation("missing", review), diagnostic("ASSET_CREATION_NOT_FOUND"));
});

test("opposite decisions from distinct processes settle the proposal once", async (t) => {
  const { root, store } = catalog(t);
  const draft = store.submitAssetCreation(proposal());
  const script = `
    import { KnowledgeStore } from "dsh-semantic-core";
    const [root, id, decision] = process.argv.slice(1);
    const store = new KnowledgeStore(root);
    try {
      console.log(store[decision](id, { by: decision }).status);
    } catch (error) {
      console.log(error.diagnostics?.[0]?.code ?? String(error));
    }
  `;
  const outcomes = await Promise.all(["approveAssetCreation", "rejectAssetCreation"].map(async (method) => {
    const { stdout } = await run(process.execPath, ["--input-type=module", "-e", script, root, draft.id, method],
      { cwd: repoRoot });
    return stdout.trim();
  }));
  const settled = store.getAssetCreation(draft.id);
  assert.ok(settled.status === "applied" || settled.status === "rejected");
  assert.equal(outcomes.filter((outcome) => outcome === settled.status).length, 1);
  assert.match(outcomes.find((outcome) => outcome !== settled.status), /^(CATALOG_BUSY|ASSET_CREATION_REVIEW_CONFLICT)$/);
  assert.deepEqual(store.list("asset"), settled.status === "applied" ? [asset()] : []);
  assert.equal(validateCatalog(root).ok, true);
});

test("approval rechecks available references and conflicting targets against the live directory", (t) => {
  const { root, store } = catalog(t);
  const draft = store.submitAssetCreation(proposal());
  const change = recordPath(root, draft);
  const before = readFileSync(change);
  const fieldPath = join(root, "fields", field.id + ".yaml");
  rmSync(fieldPath);
  assert.throws(() => store.approveAssetCreation(draft.id, review), diagnostic("CATALOG_MISSING_FIELD"));
  assert.deepEqual(readdirSync(join(root, "assets")), []);
  assert.deepEqual(readFileSync(change), before);
  seedDocument(root, "field", field);

  const path = assetPath(root);
  mkdirSync(path);
  assert.throws(() => store.approveAssetCreation(draft.id, review), diagnostic("STORAGE_PATH_OCCUPIED"));
  assert.deepEqual(readFileSync(change), before);
  rmdirSync(path);

  const external = stringify({ ...asset(), display_name: "Existing from another writer" });
  writeFileSync(path, external);
  assert.throws(() => store.approveAssetCreation(draft.id, review), diagnostic("ASSET_CREATION_TARGET_EXISTS"));
  assert.deepEqual(readFileSync(change), before);
  assert.equal(readFileSync(path, "utf8"), external);
});

for (const [stage, stop] of [["before-asset", "link"], ["before-settlement", 2]]) {
  test(`continues an interrupted approval at ${stage} using the first review`, async (t) => {
    const { root, store } = catalog(t);
    const draft = store.submitAssetCreation({ ...proposal(), dshSessionId: "original" });
    interruptStoreWrite(root, stop, "approveAssetCreation", draft.id, review);
    const reopened = new KnowledgeStore(root);
    const applying = reopened.getAssetCreation(draft.id);
    assert.equal(applying.status, "applying");
    assert.deepEqual(applying.apply.after, asset());
    const tools = new Map(knowledgeDiscoveryTools(reopened).map((tool) => [tool.name, tool]));
    const exec = { agent: { session: { id: "check" } }, signal: AbortSignal.timeout(5000) };
    const run = (name, args) => tools.get(name).execute(args, exec);
    const files = () => readdirSync(root, { recursive: true, withFileTypes: true }).map(entry => [
      entry.parentPath, entry.name, entry.isFile() && readFileSync(join(entry.parentPath, entry.name)),
    ]);
    const before = files();
    const target = { kind: "asset", document_id: asset().id };
    const find = () => run("list_knowledge_changes", { ...target, status: "open" });
    const search = () => run("search_knowledge", { kind: "asset", query: asset().id });
    const get = () => run("get_knowledge", { kind: "asset", id: asset().id });
    const displayed = asset();
    displayed.columns[0].field_id = field.name;
    const alreadyPublished = stage === "before-settlement";
    const result = await search();
    assert.deepEqual(result.matches.map(({ id }) => id), alreadyPublished ? [asset().id] : []);
    if (alreadyPublished) assert.deepEqual((await get()).document, displayed);
    else await assert.rejects(get(), /KNOWLEDGE_NOT_FOUND/u);
    assert.deepEqual((await run("list_knowledge_changes", {})).changes, []);
    const hint = [{ id: draft.id, status: "applying", matched_documents: [draft.document] }];
    if (alreadyPublished) {
      assert.deepEqual(result.applying_changes, hint);
      assert.deepEqual((await get()).applying_changes, hint);
    }
    const open = await find();
    assert.equal(open.total, 1);
    assert.deepEqual(open, await run("list_knowledge_changes", { ...target, status: "applying" }));
    const [found] = open.changes;
    assert.equal(found.id, draft.id);
    assert.equal(found.status, "applying");
    assert.equal(found.dsh_session_id, "original");
    const detail = await run("get_knowledge_change", { id: found.id });
    assert.deepEqual(detail.change, applying);
    assert.deepEqual(detail.candidate, asset());
    assert.ok(detail.diagnostics.some(({ code }) => code === "CHANGE_NOT_SETTLED"));
    assert.deepEqual(await find(), open);
    assert.deepEqual(files(), before);
    assert.deepEqual(reopened.get("asset", asset().id), alreadyPublished ? asset() : undefined);
    assert.ok(validateCatalog(root).diagnostics.some(({ code }) => code === "CHANGE_NOT_SETTLED"));
    const path = assetPath(root);
    const bytes = alreadyPublished ? readFileSync(path) : undefined;
    assert.throws(() => reopened.approveAssetCreation(draft.id, review), diagnostic("CATALOG_BUSY"));
    rmdirSync(join(root, ".write-lock"));
    assert.throws(() => reopened.submitAssetCreation({ ...proposal(), dshSessionId: "check" }), diagnostic("ASSET_CREATION_PENDING"));
    assert.deepEqual(reopened.listWorkbenchChanges(), [applying]);
    assert.throws(() => reopened.createAsset({ id: "01K00000000000000000000005", after: asset("other"), by: "owner" }),
      diagnostic("CHANGE_NOT_SETTLED"));
    assert.throws(() => reopened.rejectAssetCreation(draft.id, review), diagnostic("ASSET_CREATION_REVIEW_CONFLICT"));
    const applied = reopened.approveAssetCreation(draft.id, { by: "retry" });
    assert.deepEqual(applied, { ...applying, status: "applied" });
    assert.deepEqual(reopened.list("asset"), [asset()]);
    assert.deepEqual(reopened.listWorkbenchChanges().filter(isAssetCreation), [applied]);
    assert.deepEqual(await find(), { changes: [], total: 0, truncated: false, next_cursor: null });
    assert.deepEqual(await get(), { kind: "asset", id: asset().id, document: displayed });
    assert.equal((await search()).applying_changes, undefined);
    if (bytes) assert.deepEqual(readFileSync(path), bytes);
    assert.equal(validateCatalog(root).ok, true);
  });
}

test("retry refuses an existing asset that differs from the stored approval snapshot", (t) => {
  const { root, store } = catalog(t);
  const draft = store.submitAssetCreation(proposal());
  interruptStoreWrite(root, 2, "approveAssetCreation", draft.id, review);
  rmdirSync(join(root, ".write-lock"));
  const path = assetPath(root);
  const external = stringify({ ...asset(), display_name: "Edited during downtime" });
  writeFileSync(path, external);
  const change = recordPath(root, draft);
  const before = readFileSync(change);
  assert.throws(() => store.approveAssetCreation(draft.id, review), diagnostic("ASSET_CREATION_RECOVERY_CONFLICT"));
  assert.equal(readFileSync(path, "utf8"), external);
  assert.deepEqual(readFileSync(change), before);
});

test("retry refuses identical contents from an unexpected asset path", (t) => {
  const { root, store } = catalog(t);
  const draft = store.submitAssetCreation(proposal());
  interruptStoreWrite(root, 2, "approveAssetCreation", draft.id, review);
  rmdirSync(join(root, ".write-lock"));
  const moved = join(root, "assets", "moved.yaml");
  const bytes = readFileSync(assetPath(root));
  renameSync(assetPath(root), moved);
  assert.throws(() => store.approveAssetCreation(draft.id, review), diagnostic("ASSET_CREATION_RECOVERY_CONFLICT"));
  assert.equal(store.getAssetCreation(draft.id).status, "applying");
  assert.deepEqual(readFileSync(moved), bytes);
});
