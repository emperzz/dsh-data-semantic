import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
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

const field = {
  schema_version: "4.1", id: "01K00000000000000000000001",
  name: "order_id", semantic_type: "identifier",
};
const review = { by: "reviewer", note: "Compare the DDL with the draft" };
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const run = promisify(execFile);

function asset(table = "orders") {
  return {
    schema_version: "4.1", id: "analytics." + table, kind: "table", database: "analytics",
    table_name: table, source_system: "mysql",
    columns: [{ name: "id", data_type: "bigint", field_id: field.id }],
  };
}

function catalog(t) {
  const root = mkdtempSync(join(tmpdir(), "semantic-review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  store.create("field", field);
  return { root, store };
}

function proposal(candidate = asset()) {
  return {
    asset: candidate, proposer: "catalog-assistant", rationale: "Register the orders table",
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

function interruptApproval(root, id, stage) {
  const script = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { KnowledgeStore } from "dsh-semantic-core";
    const [root, id, stage, review] = process.argv.slice(1);
    const link = fs.linkSync;
    fs.linkSync = (source, target) => {
      if (stage === "before-asset") process.exit(42);
      return link(source, target);
    };
    const rename = fs.renameSync;
    let replacements = 0;
    fs.renameSync = (source, target) => {
      if (stage === "before-settlement" && ++replacements === 2) process.exit(42);
      return rename(source, target);
    };
    syncBuiltinESMExports();
    new KnowledgeStore(root).approveAssetCreation(id, JSON.parse(review));
  `;
  const result = spawnSync(process.execPath,
    ["--input-type=module", "-e", script, root, id, stage, JSON.stringify(review)],
    { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 42, result.stderr);
}

test("refuses to recover an automatic creation without its authorizing policy", (t) => {
  const { root, store } = catalog(t);
  const pending = store.submitAssetCreation(proposal());
  const oldIntent = { ...pending, status: "applying",
    review: { by: "automatic", at: pending.created_at, outcome: "approved", automatic: true },
    apply: { at: pending.created_at, after: pending.proposal } };
  writeFileSync(recordPath(root, pending), stringify(oldIntent));
  assert.throws(() => store.approveAssetCreation(pending.id, review), diagnostic("ASSET_CREATION_RECOVERY_CONFLICT"));
  assert.equal(store.get("asset", pending.document.id), undefined);
  assert.deepEqual(store.getAssetCreation(pending.id), oldIntent);
  assert.throws(() => store.getKnowledgeChange(pending.id), diagnostic("ASSET_CREATION_RECOVERY_CONFLICT"));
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
    schema_version: "1.0", id: pending.id, document: { type: "asset", id: input.asset.id },
    operation: "create", status: "pending", origin: "agent", proposer: input.proposer,
    rationale: input.rationale, proposal: input.asset, evidence: input.evidence, created_at: pending.created_at,
  });
  input.asset.columns[0].name = "mutated";
  input.evidence[0].detail = "mutated";
  const reopened = new KnowledgeStore(root);
  assert.deepEqual(reopened.getAssetCreation(pending.id), pending);
  assert.deepEqual(reopened.getAssetCreation("missing"), undefined);
  assert.deepEqual(reopened.listAssetCreations(), [pending]);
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
  assert.throws(() => store.submitAssetCreation({ ...proposal(), rationale: "  " }),
    diagnostic("ASSET_CREATION_METADATA", "/rationale"));
  assert.throws(() => store.submitAssetCreation({ ...proposal(), evidence: [{ source: "invalid" }] }),
    (error) => error.diagnostics?.some(({ kind, path }) => kind === "change" && path === "/evidence/0/source"));
  assert.throws(() => store.submitAssetCreation({ ...proposal(), evidence: { source: "ddl" } }),
    (error) => error.diagnostics?.some(({ kind, path }) => kind === "change" && path === "/evidence"));
  assert.throws(() => store.submitAssetCreation(proposal({ ...asset(), schema_version: "4.0" })),
    (error) => error.diagnostics?.some(({ kind, path }) => kind === "asset" && path === "/schema_version"));
  const dangling = asset();
  dangling.columns[0].field_id = "01K00000000000000000000009";
  assert.throws(() => store.submitAssetCreation(proposal(dangling)), diagnostic("CATALOG_MISSING_FIELD"));
  assert.deepEqual(readdirSync(join(root, "changes")), []);
  assert.deepEqual(readdirSync(join(root, "assets")), []);

  store.create("asset", asset("existing"));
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

test("generic record writes cannot bypass the asset creation workflow or replace its review", (t) => {
  const { root, store } = catalog(t);
  const draft = store.submitAssetCreation(proposal());
  const path = recordPath(root, draft);
  const draftBytes = readFileSync(path);
  assert.throws(() => store.create("change", { ...draft, id: "01K00000000000000000000005" }),
    diagnostic("ASSET_CREATION_WORKFLOW_REQUIRED"));
  assert.throws(() => store.replace("change", draft.id, { ...draft, rationale: "Changed after submission" }),
    diagnostic("ASSET_CREATION_WORKFLOW_REQUIRED"));
  assert.deepEqual(readFileSync(path), draftBytes);

  const rejected = store.rejectAssetCreation(draft.id, review);
  const rejectedBytes = readFileSync(path);
  assert.throws(() => store.replace("change", draft.id, draft), diagnostic("ASSET_CREATION_WORKFLOW_REQUIRED"));
  assert.throws(() => store.replace("change", draft.id, {
    ...rejected, document: { type: "field", id: field.id }, operation: "update",
    proposal: { description: "Field notes" },
  }), diagnostic("ASSET_CREATION_WORKFLOW_REQUIRED"));
  const approvedDraft = store.submitAssetCreation(proposal(asset("second")));
  const approved = store.approveAssetCreation(approvedDraft.id, review);
  const approvedPath = recordPath(root, approved);
  const approvedBytes = readFileSync(approvedPath);
  assert.throws(() => store.replace("change", approved.id, {
    ...approved, review: { ...approved.review, by: "Different reviewer" },
  }), diagnostic("ASSET_CREATION_WORKFLOW_REQUIRED"));
  assert.throws(() => store.approveAssetCreation(draft.id, review), diagnostic("ASSET_CREATION_REVIEW_CONFLICT"));
  assert.deepEqual(readFileSync(path), rejectedBytes);
  assert.deepEqual(readFileSync(approvedPath), approvedBytes);
  assert.deepEqual(store.list("asset"), [asset("second")]);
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
  store.create("field", field);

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

for (const stage of ["before-asset", "before-settlement"]) {
  test(`continues an interrupted approval at ${stage} using the first review`, async (t) => {
    const { root, store } = catalog(t);
    const draft = store.submitAssetCreation(proposal());
    interruptApproval(root, draft.id, stage);
    const reopened = new KnowledgeStore(root);
    const applying = reopened.getAssetCreation(draft.id);
    assert.equal(applying.status, "applying");
    assert.deepEqual(applying.apply.after, asset());
    const tools = new Map(knowledgeDiscoveryTools(reopened).map((tool) => [tool.name, tool]));
    const exec = { agent: { session: { id: "check" } }, signal: AbortSignal.timeout(5000) };
    const detail = await tools.get("get_knowledge_change").execute({ id: draft.id }, exec);
    assert.deepEqual(detail.change, applying);
    assert.deepEqual(detail.candidate, asset());
    assert.ok(detail.diagnostics.some(({ code }) => code === "CHANGE_NOT_SETTLED"));
    assert.deepEqual(await tools.get("list_pending_changes").execute({}, exec), { changes: [] });
    const alreadyPublished = stage === "before-settlement";
    assert.deepEqual(reopened.get("asset", asset().id), alreadyPublished ? asset() : undefined);
    assert.ok(validateCatalog(root).diagnostics.some(({ code }) => code === "CHANGE_NOT_SETTLED"));
    const path = assetPath(root);
    const bytes = alreadyPublished ? readFileSync(path) : undefined;
    assert.throws(() => reopened.approveAssetCreation(draft.id, review), diagnostic("CATALOG_BUSY"));
    rmdirSync(join(root, ".write-lock"));
    assert.throws(() => reopened.create("asset", asset("other")), diagnostic("CHANGE_NOT_SETTLED"));
    assert.throws(() => reopened.replace("change", draft.id, draft), diagnostic("ASSET_CREATION_WORKFLOW_REQUIRED"));
    assert.throws(() => reopened.rejectAssetCreation(draft.id, review), diagnostic("ASSET_CREATION_REVIEW_CONFLICT"));
    const applied = reopened.approveAssetCreation(draft.id, { by: "retry" });
    assert.deepEqual(applied, { ...applying, status: "applied" });
    assert.deepEqual(reopened.list("asset"), [asset()]);
    assert.deepEqual(reopened.listAssetCreations(), [applied]);
    if (bytes) assert.deepEqual(readFileSync(path), bytes);
    assert.equal(validateCatalog(root).ok, true);
  });
}

test("retry refuses an existing asset that differs from the stored approval snapshot", (t) => {
  const { root, store } = catalog(t);
  const draft = store.submitAssetCreation(proposal());
  interruptApproval(root, draft.id, "before-settlement");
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
  interruptApproval(root, draft.id, "before-settlement");
  rmdirSync(join(root, ".write-lock"));
  const moved = join(root, "assets", "moved.yaml");
  const bytes = readFileSync(assetPath(root));
  renameSync(assetPath(root), moved);
  assert.throws(() => store.approveAssetCreation(draft.id, review), diagnostic("ASSET_CREATION_RECOVERY_CONFLICT"));
  assert.equal(store.getAssetCreation(draft.id).status, "applying");
  assert.deepEqual(readFileSync(moved), bytes);
});
