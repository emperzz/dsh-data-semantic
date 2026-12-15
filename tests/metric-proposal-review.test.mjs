import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, realpathSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { KnowledgeStorageError, KnowledgeStore, validateCandidate, validateCatalog } from "dsh-semantic-core";
import { stringify } from "yaml";
import { knowledgeDiscoveryTools } from "../packages/semantic-plugin/src/knowledge-discovery-tools.ts";

const atomic = {
  schema_version: "3.0", id: "01K00000000000000000000001", name: "Orders",
  type: "atomic", description: "Old definition",
  calculation: { type: "aggregate", expression: { function_id: "count_rows", operands: [] } },
};
const extra = { ...atomic, id: "01K00000000000000000000003", name: "Other orders" };
function sumWithExtra(id) {
  return {
    kind: "binary", operator: "+",
    left: { kind: "metric", metric_id: id }, right: { kind: "metric", metric_id: extra.id },
  };
}
const composite = {
  schema_version: "3.0", id: "01K00000000000000000000002", name: "Order total",
  type: "composite", formula: sumWithExtra(atomic.id),
};
const next = { ...atomic, name: "Order count" };
delete next.description;
const metadata = {
  proposer: "agent", rationale: "Clarify orders", dshSessionId: "dsh-test-session",
  evidence: [{ source: "documentation", locator: "order-definitions.md" }],
};
const review = { by: "owner", note: "Checked the order definition" };
const removeDescription = { name: next.name, description: null };
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const audit = {
  schema_version: "1.0", id: "01K00000000000000000000009",
  document: { type: "metric", id: atomic.id }, operation: "create",
  origin: "human", status: "applied", proposer: "owner",
  created_at: "2026-12-01T00:00:00Z", apply: { at: "2026-12-01T00:00:00Z", after: atomic },
};

function catalog(t) {
  const root = mkdtempSync(join(tmpdir(), "semantic-metric-review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  store.create("metric", atomic);
  store.create("metric", extra);
  store.create("change", audit);
  return { root, store };
}

function update(store, proposal = removeDescription) {
  return store.submitMetricProposal({ ...metadata, operation: "update", metricId: atomic.id, proposal });
}

function create(store, metric = composite) {
  return store.submitMetricProposal({ ...metadata, operation: "create", metric });
}

function hasCode(code) {
  return (error) => error instanceof KnowledgeStorageError && error.diagnostics.some((item) => item.code === code);
}

test("validates independent agent records while preserving established human and package forms", () => {
  const { dshSessionId, ...rest } = metadata;
  const pending = {
    ...audit, ...rest, origin: "agent", status: "pending", apply: undefined,
    operation: "update", proposal: removeDescription, proposal_base: atomic, dsh_session_id: dshSessionId,
  };
  const valid = (record) => validateCandidate("change", record).ok;
  assert.equal(valid(audit), true);
  const humanDelete = { ...audit, operation: "delete", rationale: "Retire", apply: { ...audit.apply, before: atomic, after: {} } };
  assert.equal(valid(humanDelete), true);
  const approved = {
    ...pending, status: "applied", review: { ...review, at: audit.created_at, outcome: "approved" },
    apply: { at: audit.created_at, before: atomic, after: next },
  };
  assert.equal(valid(pending), true);
  assert.equal(valid(approved), true);
  for (const illegal of [
    { ...pending, dsh_session_id: undefined }, { ...pending, proposal_base: undefined },
    { ...pending, proposal: { id: composite.id } }, { ...pending, import_metrics: [composite] },
    { ...approved, review: { ...approved.review, automatic: true } },
    { ...approved, apply: { ...approved.apply, before: undefined } },
    { ...approved, operation: "delete", apply: humanDelete.apply },
  ]) assert.equal(valid(illegal), false, JSON.stringify(illegal));
  const assetDocument = {
    schema_version: "4.1", id: "orders", kind: "table", table_name: "orders", source_system: "warehouse",
    columns: [{ name: "total", data_type: "bigint", metric_id: composite.id }],
  };
  const asset = {
    ...audit, origin: "agent", status: "pending", document: { type: "asset", id: "orders" },
    proposal: assetDocument, rationale: "Bundle", apply: undefined, import_fields: [], import_metrics: [composite],
    import_dependencies: [],
  };
  assert.equal(valid(asset), true);
  assert.equal(valid({
    ...asset, status: "applied", review: { ...review, at: audit.created_at, outcome: "approved_with_edits" },
    apply: { at: audit.created_at, after: assetDocument, fields_after: [], metrics_after: [composite], import_dependencies: [] },
  }), true);
});

test("reopens a pending creation and update, approves the update, and rejects the creation", (t) => {
  const { root, store } = catalog(t);
  const created = create(store);
  const updated = update(store);
  const reopened = new KnowledgeStore(root);
  assert.deepEqual(new Map(reopened.listMetricProposals().map((record) => [record.id, record])),
    new Map([[created.id, created], [updated.id, updated]]));
  assert.deepEqual(reopened.getMetricProposal(updated.id), updated);
  assert.equal(reopened.getMetricProposal(audit.id), undefined);
  assert.equal(updated.dsh_session_id, metadata.dshSessionId);
  assert.deepEqual(updated.proposal_base, atomic);
  assert.deepEqual(updated.evidence, metadata.evidence);
  assert.deepEqual(reopened.get("metric", atomic.id), atomic);
  assert.equal(reopened.get("metric", composite.id), undefined);
  const approved = reopened.approveMetricProposal(updated.id, review);
  assert.deepEqual(approved.apply, { at: approved.review.at, before: atomic, after: next });
  assert.deepEqual(reopened.get("metric", atomic.id), next);
  assert.deepEqual(reopened.approveMetricProposal(updated.id, { by: "retry" }), approved);
  assert.throws(() => reopened.rejectMetricProposal(updated.id, review), hasCode("METRIC_PROPOSAL_REVIEW_CONFLICT"));
  const rejected = reopened.rejectMetricProposal(created.id, review);
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.apply, undefined);
  assert.deepEqual(reopened.rejectMetricProposal(created.id, { by: "retry" }), rejected);
  assert.equal(reopened.get("metric", composite.id), undefined);
  assert.equal(validateCatalog(root).ok, true);
});

test("checks projected metric definitions, calculation and dependency rules before submission", (t) => {
  const { root, store } = catalog(t);
  assert.throws(() => create(store, { ...composite, schema_version: "2.0" }), KnowledgeStorageError);
  assert.throws(() => update(store, { calculation: { ...atomic.calculation, expression: { function_id: "abs", operands: [] } } }), KnowledgeStorageError);
  assert.throws(() => create(store, { ...composite, formula: sumWithExtra("01K00000000000000000000008") }), hasCode("METRIC_UNKNOWN_METRIC"));
  assert.throws(() => create(store, atomic), hasCode("METRIC_PROPOSAL_TARGET_EXISTS"));
  assert.throws(() => update(store, { id: composite.id }), KnowledgeStorageError);
  assert.throws(() => store.submitMetricProposal({ ...metadata, operation: "update", metricId: composite.id, proposal: { name: "Missing" } }), hasCode("METRIC_PROPOSAL_TARGET_MISSING"));
  store.create("metric", composite);
  assert.throws(() => update(store, { type: "composite", calculation: null, formula: sumWithExtra(composite.id) }), hasCode("METRIC_DEPENDENCY_CYCLE"));
  update(store);
  assert.throws(() => update(store, { name: "Duplicate pending" }), hasCode("METRIC_PROPOSAL_PENDING"));
  assert.equal(store.listMetricProposals().length, 1);
  assert.deepEqual(store.get("metric", atomic.id), atomic);
  assert.equal(validateCatalog(root).ok, true);
});

test("reports a stale update or unavailable dependency and keeps records pending", (t) => {
  const { root, store } = catalog(t);
  const updated = update(store);
  const draft = create(store);
  const changed = { ...atomic, name: "Manual name" };
  store.replace("metric", atomic.id, changed);
  const path = join(root, "changes", updated.id + ".yaml");
  const original = readFileSync(path);
  assert.throws(() => store.approveMetricProposal(updated.id, review), hasCode("METRIC_PROPOSAL_BASE_CONFLICT"));
  assert.deepEqual(readFileSync(path), original);
  assert.deepEqual(store.get("metric", atomic.id), changed);
  rmSync(join(root, "metrics", atomic.id + ".yaml"));
  assert.throws(() => store.approveMetricProposal(draft.id, review), (error) => {
    assert.ok(error instanceof KnowledgeStorageError);
    assert.ok(error.diagnostics.some(({ code, path, source }) => code === "METRIC_UNKNOWN_METRIC" &&
      path === "/formula/left/metric_id" && source === error.candidateSource));
    return true;
  });
  assert.equal(store.getMetricProposal(draft.id).status, "pending");
});

test("rejects a direct generic change write or replacement of an agent record", (t) => {
  const { root, store } = catalog(t);
  const pending = update(store);
  const path = join(root, "changes", pending.id + ".yaml");
  const initial = readFileSync(path);
  const forged = {
    ...pending, id: "01K00000000000000000000008", status: "applied",
    review: { ...review, at: audit.created_at, outcome: "approved" },
    apply: { at: audit.created_at, before: atomic, after: next },
  };
  assert.throws(() => store.create("change", forged), hasCode("METRIC_PROPOSAL_WORKFLOW_REQUIRED"));
  assert.throws(() => store.replace("change", pending.id, { ...audit, id: pending.id }), hasCode("METRIC_PROPOSAL_WORKFLOW_REQUIRED"));
  assert.deepEqual(readFileSync(path), initial);
  assert.deepEqual(store.get("metric", atomic.id), atomic);
});

test("can reject an update after the target disappears, preserving its baseline", (t) => {
  const { root, store } = catalog(t);
  const pending = store.submitMetricProposal({
    ...metadata, operation: "update", metricId: extra.id, proposal: { name: "Other order count" },
  });
  rmSync(join(root, "metrics", extra.id + ".yaml"));
  assert.throws(() => store.approveMetricProposal(pending.id, review), hasCode("METRIC_PROPOSAL_BASE_CONFLICT"));
  const rejected = store.rejectMetricProposal(pending.id, review);
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.review.note, review.note);
  assert.deepEqual(rejected.proposal_base, extra);
  assert.equal(store.get("metric", extra.id), undefined);
  assert.equal(validateCatalog(root).ok, true);
});

test("a pending metric creation rejects an occupied target even when the content matches", (t) => {
  const { root, store } = catalog(t);
  const pending = create(store);
  const path = join(root, "metrics", composite.id + ".yaml");
  writeFileSync(path, stringify(composite));
  const content = readFileSync(path);
  assert.throws(() => store.approveMetricProposal(pending.id, review), hasCode("METRIC_PROPOSAL_TARGET_EXISTS"));
  assert.deepEqual(readFileSync(path), content);
  assert.deepEqual(store.getMetricProposal(pending.id), pending);
  assert.equal(store.rejectMetricProposal(pending.id, review).status, "rejected");
  assert.equal(validateCatalog(root).ok, true);
});

function interruptApproval(root, id, stage) {
  const script = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { KnowledgeStore } from "dsh-semantic-core";
    const [root, id, stage, review] = process.argv.slice(1);
    const link = fs.linkSync;
    fs.linkSync = (source, target) => {
      if (stage === "before-create-link") process.exit(42);
      return link(source, target);
    };
    const rename = fs.renameSync;
    let replacements = 0;
    fs.renameSync = (source, target) => {
      const stopAt = stage === "before-create-settlement" ? 2 : Number(stage);
      if (++replacements === stopAt) process.exit(42);
      return rename(source, target);
    };
    syncBuiltinESMExports();
    new KnowledgeStore(root).approveMetricProposal(id, JSON.parse(review));
  `;
  const result = spawnSync(process.execPath,
    ["--input-type=module", "-e", script, root, id, String(stage), JSON.stringify(review)],
    { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 42, result.stderr);
}

for (const stage of ["before-create-link", "before-create-settlement"]) {
  test(`resumes a metric creation interrupted at ${stage}`, async (t) => {
    const { root, store } = catalog(t);
    const pending = create(store);
    interruptApproval(root, pending.id, stage);
    rmdirSync(join(root, ".write-lock"));
    const applying = store.getMetricProposal(pending.id);
    assert.equal(applying.status, "applying");
    assert.deepEqual(applying.apply, { at: applying.review.at, after: composite });
    const lookup = knowledgeDiscoveryTools(store).find(({ name }) => name === "get_knowledge_change");
    const detail = await lookup.execute({ id: pending.id }, {
      agent: { session: { id: metadata.dshSessionId } }, signal: new AbortController().signal,
    });
    assert.deepEqual(detail.change, applying);
    assert.deepEqual(detail.change.evidence, metadata.evidence);
    assert.deepEqual(detail.candidate, composite);
    assert.ok(detail.diagnostics.some(({ code }) => code === "CHANGE_NOT_SETTLED"));
    const alreadyPublished = stage === "before-create-settlement";
    assert.deepEqual(store.get("metric", composite.id), alreadyPublished ? composite : undefined);
    const path = join(root, "metrics", composite.id + ".yaml");
    const beforeRetry = alreadyPublished ? readFileSync(path) : undefined;
    if (alreadyPublished) {
      const dependency = join(root, "metrics", atomic.id + ".yaml");
      renameSync(dependency, dependency + ".bak");
      assert.throws(() => store.approveMetricProposal(pending.id, review), (error) => {
        assert.ok(error instanceof KnowledgeStorageError);
        assert.equal(error.candidateSource, realpathSync.native(path));
        assert.ok(error.diagnostics.some(({ source, path: pointer }) => source === error.candidateSource &&
          pointer === "/formula/left/metric_id"));
        return true;
      });
      assert.deepEqual(store.getMetricProposal(pending.id), applying);
      assert.deepEqual(readFileSync(path), beforeRetry);
      renameSync(dependency + ".bak", dependency);
    }
    assert.deepEqual(store.approveMetricProposal(pending.id, { by: "retry" }), { ...applying, status: "applied" });
    assert.deepEqual(store.get("metric", composite.id), composite);
    if (alreadyPublished) assert.deepEqual(readFileSync(path), beforeRetry);
    assert.equal(validateCatalog(root).ok, true);
  });
}

for (const stage of [2, 3]) {
  test(`resumes a metric update interrupted at publication step ${stage}`, (t) => {
    const { root, store } = catalog(t);
    const path = join(root, "metrics", atomic.id + ".yml");
    renameSync(join(root, "metrics", atomic.id + ".yaml"), path);
    const pending = update(store);
    interruptApproval(root, pending.id, stage);
    const applying = store.getMetricProposal(pending.id);
    assert.equal(applying.status, "applying");
    assert.deepEqual(applying.apply, { at: applying.review.at, before: atomic, after: next });
    assert.throws(() => store.approveMetricProposal(pending.id, review), hasCode("CATALOG_BUSY"));
    rmdirSync(join(root, ".write-lock"));
    assert.throws(() => store.rejectMetricProposal(pending.id, review), hasCode("METRIC_PROPOSAL_REVIEW_CONFLICT"));
    const beforeRetry = readFileSync(path);
    assert.deepEqual(store.approveMetricProposal(pending.id, { by: "retry" }), { ...applying, status: "applied" });
    assert.deepEqual(store.get("metric", atomic.id), next);
    if (stage === 3) assert.deepEqual(readFileSync(path), beforeRetry);
    assert.equal(validateCatalog(root).ok, true);
  });
}

test("recovery refuses a divergent metric and keeps the original approval", (t) => {
  const { root, store } = catalog(t);
  const pending = update(store);
  interruptApproval(root, pending.id, 2);
  rmdirSync(join(root, ".write-lock"));
  const applying = store.getMetricProposal(pending.id);
  const manual = { ...atomic, name: "External edit" };
  writeFileSync(join(root, "metrics", atomic.id + ".yaml"), stringify(manual));
  assert.throws(() => store.approveMetricProposal(pending.id, review), hasCode("METRIC_PROPOSAL_RECOVERY_CONFLICT"));
  assert.deepEqual(store.getMetricProposal(pending.id), applying);
  assert.deepEqual(store.get("metric", atomic.id), manual);
});
