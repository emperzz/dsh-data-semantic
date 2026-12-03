import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KnowledgeStore, validateCandidate, validateCatalog } from "dsh-semantic-core";

const id = (number) => "01K".padEnd(23, "0") + String(number).padStart(3, "0");
const field = { schema_version: "4.1", id: id(1), name: "order_id", semantic_type: "identifier" };
const domain = { schema_version: "1.0", id: id(2), title: "订单", summary: "订单定义", status: "active", body: "原正文" };
const metric = { schema_version: "3.0", id: id(3), name: "订单数", type: "atomic",
  calculation: { type: "aggregate", expression: { function_id: "count_rows", operands: [] } } };
const asset = { schema_version: "4.1", id: "analytics.orders", table_name: "orders", kind: "table", source_system: "mysql",
  database: "analytics", columns: [{ name: "order_id", data_type: "bigint", field_id: field.id }] };
const metadata = { proposer: "dsh-assistant", rationale: "Reviewed source", dshSessionId: "dsh-session",
  evidence: [{ source: "documentation", locator: "orders.md#L2" }] };
const reviewer = { by: "owner", note: "Verified candidate" };
const hasCode = (code, path) => (error) => error.diagnostics?.some((diagnostic) =>
  diagnostic.code === code && (!path || diagnostic.path === path)) === true;

function catalog(t) {
  const root = mkdtempSync(join(tmpdir(), "semantic-object-workflows-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  return { root, store };
}

function interrupt(root, action, input, stage) {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { KnowledgeStore } from "dsh-semantic-core";
    const [root, action, payload, stage] = process.argv.slice(1);
    const rename = fs.renameSync;
    let replacements = 0;
    fs.renameSync = (source, target) => {
      if (++replacements === Number(stage)) process.exit(42);
      return rename(source, target);
    };
    syncBuiltinESMExports();
    const store = new KnowledgeStore(root);
    const input = JSON.parse(payload);
    if (action === "approve") store.reviewKnowledgeProposal("domain", input.id, input.reviewer, "approved");
    else store.editKnowledgeObject(input);
  `, root, action, JSON.stringify(input), String(stage)], { encoding: "utf8" });
  assert.equal(child.status, 42, child.stderr);
  rmSync(join(root, ".write-lock"), { recursive: true });
}

test("field proposals preserve evidence, enforce uniqueness and retain live asset binding after a human update", (t) => {
  const { root, store } = catalog(t);
  const pending = store.submitKnowledgeProposal({ ...metadata, kind: "field", operation: "create", document: field });
  assert.equal(pending.dsh_session_id, metadata.dshSessionId);
  assert.deepEqual(pending.evidence, metadata.evidence);
  assert.throws(() => store.submitKnowledgeProposal({ ...metadata, kind: "field", operation: "create", document: field }),
    hasCode("KNOWLEDGE_PROPOSAL_PENDING"));
  const approved = store.reviewKnowledgeProposal("field", pending.id, { by: "owner" }, "approved");
  assert.deepEqual(approved.apply.after, field);
  assert.deepEqual(store.reviewKnowledgeProposal("field", pending.id, { by: "another" }, "approved"), approved);
  assert.throws(() => store.editKnowledgeObject({ kind: "field", id: id(101), documentId: id(4), by: "owner",
    after: { ...field, id: id(4) } }), (error) => error.diagnostics?.some(({ path }) => path === "/name"));
  store.create("asset", asset);
  const update = store.submitKnowledgeProposal({ ...metadata, kind: "field", operation: "update",
    documentId: field.id, proposal: { aliases: ["订单号"] } });
  assert.deepEqual(update.proposal_base, field);
  const after = { ...field, description: "人工确认" };
  const edit = store.editKnowledgeObject({ kind: "field", id: id(102), documentId: field.id, by: "owner", before: field, after });
  assert.deepEqual(edit.apply, { at: edit.created_at, before: field, after });
  assert.throws(() => store.reviewKnowledgeProposal("field", update.id, { by: "owner" }, "approved"),
    hasCode("KNOWLEDGE_BASE_CONFLICT", "/id"));
  assert.equal(store.getKnowledgeProposal("field", update.id).status, "pending");
  assert.equal(store.reviewKnowledgeProposal("field", update.id, { by: "owner" }, "rejected").review.outcome, "rejected");
  assert.equal(store.listAssetBindings().fields[0].usable, true);
  assert.equal(validateCatalog(root).ok, true);
});

test("domain approval revalidates related cards and preserves unchanged files when approval fails", (t) => {
  const { root, store } = catalog(t);
  const related = { ...domain, id: id(4), title: "客户" };
  store.create("domain", related);
  const pending = store.submitKnowledgeProposal({ ...metadata, kind: "domain", operation: "create",
    document: { ...domain, related_cards: [related.id] } });
  rmSync(join(root, "domain", related.id + ".yaml"));
  assert.throws(() => store.reviewKnowledgeProposal("domain", pending.id, { by: "owner" }, "approved"),
    (error) => error.diagnostics?.some(({ path }) => path === "/related_cards/0"));
  assert.equal(store.getKnowledgeProposal("domain", pending.id).status, "pending");
  assert.equal(store.get("domain", domain.id), undefined);
  store.create("domain", related);
  const create = store.reviewKnowledgeProposal("domain", pending.id, { by: "owner" }, "approved");
  const update = store.submitKnowledgeProposal({ ...metadata, kind: "domain", operation: "update",
    documentId: domain.id, proposal: { body: "更新说明", related_cards: null } });
  assert.deepEqual(update.proposal_base, create.apply.after);
  const approved = store.reviewKnowledgeProposal("domain", update.id, { by: "owner" }, "approved");
  assert.deepEqual(approved.apply.after, { ...domain, body: "更新说明" });
  assert.equal(validateCatalog(root).ok, true);
});

test("manual metric edits validate dependency graphs and keep C4 proposals distinct from human history", (t) => {
  const { root, store } = catalog(t);
  const edit = { kind: "metric", id: id(101), documentId: metric.id, by: "owner", after: metric };
  assert.deepEqual(store.editKnowledgeObject(edit).apply.after, metric);
  assert.equal(store.listMetricProposals().length, 0);
  const proposal = store.submitMetricProposal({ ...metadata, operation: "update", metricId: metric.id,
    proposal: { description: "C4 description" } });
  const before = store.approveMetricProposal(proposal.id, { by: "owner" }).apply.after;
  const after = { ...before, name: "有效订单数" };
  const updated = store.editKnowledgeObject({ ...edit, id: id(102), before, after });
  assert.deepEqual(updated.apply.before, before);
  assert.deepEqual(updated.apply.after, after);
  assert.equal(store.listMetricProposals().length, 1);
  assert.equal(store.listWorkbenchChanges().length, 3);
  const other = { ...metric, id: id(6), name: "另一口径" };
  store.create("metric", other);
  const composite = {
    schema_version: "3.0", id: id(4), name: "复合指标", type: "composite",
    formula: { kind: "binary", operator: "/", left: { kind: "metric", metric_id: id(5) },
      right: { kind: "metric", metric_id: other.id } },
  };
  assert.throws(() => store.validateKnowledgeDraft("metric", composite.id, composite),
    hasCode("METRIC_UNKNOWN_METRIC", "/formula/left/metric_id"));
  const validComposite = { ...composite, formula: { ...composite.formula, left: { kind: "metric", metric_id: metric.id } } };
  store.editKnowledgeObject({ kind: "metric", id: id(103), documentId: composite.id, by: "owner", after: validComposite });
  assert.deepEqual(store.get("metric", composite.id), validComposite);
  assert.equal(validateCatalog(root).ok, true);
});

test("domain edits and saved audit round-trip whitespace verbatim and retry with the same edit ID", (t) => {
  const { store } = catalog(t);
  const after = { ...domain, body: "\n   \n" };
  const edit = { kind: "domain", id: id(101), documentId: domain.id, by: "owner", after };
  const created = store.editKnowledgeObject(edit);
  assert.deepEqual(store.get("domain", domain.id), after);
  assert.deepEqual(store.get("change", edit.id), created);
  assert.deepEqual(store.editKnowledgeObject(edit), created);
});

test("human create resumes once after publishing under the original actor and guards audit entry points", (t) => {
  const { root, store } = catalog(t);
  const edit = { kind: "domain", id: id(101), documentId: domain.id, by: "owner", note: "人工整理", after: domain };
  mkdirSync(join(root, ".write-lock"));
  assert.throws(() => store.editKnowledgeObject(edit), hasCode("CATALOG_BUSY"));
  rmSync(join(root, ".write-lock"), { recursive: true });
  interrupt(root, "edit", edit, 1);
  const writing = store.get("change", edit.id);
  assert.equal(writing.status, "applying");
  assert.deepEqual(store.get("domain", domain.id), domain);
  assert.equal(validateCandidate("change", { ...writing, apply: { ...writing.apply, after: { id: domain.id } } }).ok, false);
  assert.throws(() => store.create("change", { ...writing, id: id(103) }), hasCode("KNOWLEDGE_WORKFLOW_REQUIRED"));
  const bytes = readFileSync(join(root, "changes", edit.id + ".yaml"));
  const { workflow, ...generic } = writing;
  assert.throws(() => store.replace("change", writing.id, generic), hasCode("KNOWLEDGE_WORKFLOW_REQUIRED"));
  assert.deepEqual(readFileSync(join(root, "changes", edit.id + ".yaml")), bytes);
  const applied = store.resumeKnowledgeEdit("domain", edit.id);
  assert.equal(applied.proposer, "owner");
  assert.deepEqual(store.editKnowledgeObject(edit), applied);
  assert.deepEqual(store.resumeKnowledgeEdit("domain", edit.id), applied);
  assert.deepEqual(readdirSync(join(root, "changes")).filter((name) => name.endsWith(".yaml")), [edit.id + ".yaml"]);
  const path = join(root, "domain", domain.id);
  renameSync(path + ".yaml", path + ".yml");
  const after = { ...domain, body: "补充正文" };
  store.editKnowledgeObject({ ...edit, id: id(104), before: domain, after });
  assert.deepEqual(readdirSync(join(root, "domain")), [domain.id + ".yml"]);
  assert.equal(validateCatalog(root).ok, true);
});

for (const [action, stage, published] of [
  ["approve", 2, false], ["approve", 3, true], ["edit", 1, false], ["edit", 2, true],
]) {
  test(`resumes a domain ${action} interrupted ${published ? "after" : "before"} publication`, (t) => {
    const { root, store } = catalog(t);
    store.create("domain", domain);
    const after = { ...domain, body: "续做的正文" };
    const edit = { kind: "domain", documentId: domain.id, id: id(101), before: domain, after, by: "owner" };
    const before = action === "approve" ? store.submitKnowledgeProposal({
      ...metadata, kind: "domain", operation: "update", documentId: domain.id, proposal: { body: after.body },
    }) : edit;
    interrupt(root, action, action === "approve" ? { id: before.id, reviewer } : edit, stage);
    const intent = store.get("change", before.id);
    assert.equal(intent.status, "applying");
    assert.deepEqual(intent.apply.before, domain);
    assert.deepEqual(intent.apply.after, after);
    assert.deepEqual(store.get("domain", domain.id), published ? after : domain);
    assert.throws(() => store.editKnowledgeObject({ ...edit, id: id(102), before: published ? after : domain,
      after: { ...after, body: "另一次修改" } }), hasCode("CHANGE_NOT_SETTLED"));
    assert.throws(() => store.create("change", { ...intent, id: id(103) }), hasCode("KNOWLEDGE_WORKFLOW_REQUIRED"));
    if (action === "approve") {
      assert.throws(() => store.reviewKnowledgeProposal("domain", before.id, reviewer, "rejected"),
        hasCode("KNOWLEDGE_REVIEW_CONFLICT"));
    }
    const resume = () => action === "approve"
      ? store.reviewKnowledgeProposal("domain", before.id, { by: "another" }, "approved")
      : store.resumeKnowledgeEdit("domain", before.id);
    const settled = resume();
    assert.deepEqual(settled, { ...intent, status: "applied" });
    assert.deepEqual(resume(), settled);
    assert.deepEqual(store.get("domain", domain.id), after);
    assert.equal(validateCatalog(root).ok, true);
  });
}
