import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KnowledgeStore, validateCandidate, validateCatalog } from "dsh-semantic-core";
import { interruptStoreWrite } from "./support/interrupt-store-write.mjs";
import { seedDocument } from "./support/seed-document.mjs";
import { isMetricProposal } from "../packages/semantic-core/src/changes/metric-proposal.ts";

const id = (number) => "01K".padEnd(23, "0") + String(number).padStart(3, "0");
const field = { id: id(1), name: "order_id", semantic_type: "identifier" };
const domain = { id: id(2), title: "订单", summary: "订单定义", status: "active", body: "原正文" };
const metric = { id: id(3), name: "订单数", type: "atomic",
  calculation: { type: "aggregate", expression: { function_id: "count_rows", operands: [] } } };
const asset = { id: "analytics.orders", table_name: "orders", kind: "table", source_system: "mysql",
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

test("field searches rank column and logical hits ahead of table-only matches before clipping", (t) => {
  const { root, store } = catalog(t);
  const columns = ["a", "b", "c", "d", "e", "order_id"].map((name, i) => {
    const item = { ...field, id: id(i + 1), name };
    seedDocument(root, "field", item);
    return { name, field_id: item.id, data_type: "bigint" };
  });
  seedDocument(root, "field", { ...field, id: id(7), name: "order_date" });
  seedDocument(root, "asset", { ...asset, columns });
  const { items: [byWord, byTable, byPath] } = store.resolveKnowledgeFields([
    { key: "word", query: "order" }, { key: "table", query: "orders", limit: 10 },
    { key: "path", query: "analytics.orders.e" },
  ]);
  assert.deepEqual(byWord.candidates.map(m => m.name), ["order_id", "order_date", "a", "b", "c"]);
  assert.equal(byWord.truncated, true);
  assert.equal(byWord.status, "candidates");
  assert.deepEqual(store.searchKnowledge("field", "order", 5).matches, byWord.candidates);
  assert.deepEqual(byTable.candidates.map(m => m.name), columns.map(c => c.name));
  assert.equal(byPath.status, "exact");
  assert.equal(byPath.candidates[0].name, "e");
});

test("asset searches keep table order but only cite matching columns, including qualified fragments", (t) => {
  const { root, store } = catalog(t);
  const other = { ...field, id: id(2), name: "customer_id" };
  seedDocument(root, "field", other);
  seedDocument(root, "field", field);
  const columns = Array.from({ length: 11 }, (_, i) => ({ name: "a" + i, field_id: other.id, data_type: "bigint" }));
  seedDocument(root, "asset", { ...asset, columns: [...columns, { ...asset.columns[0], notes: "订单号" }] });
  seedDocument(root, "asset", { ...asset, id: "analytics.orders_archive", table_name: "orders_archive", columns });
  seedDocument(root, "asset", { ...asset, id: "analytics.shipments", table_name: "shipments" });
  assert.deepEqual(store.searchKnowledge("asset", "order").matches.map(m => m.id),
    [asset.id, "analytics.orders_archive", "analytics.shipments"]);
  for (const query of ["orders", asset.id]) {
    const { matches: [table], status } = store.searchKnowledge("asset", query);
    assert.equal(status, "exact");
    assert.equal(table.bindings, undefined);
    assert.equal(table.bindings_truncated, true);
  }
  for (const query of ["order", "orders.order", "analytics.orders.order_id"]) {
    const { matches: [table] } = store.searchKnowledge("asset", query);
    assert.equal(table.id, asset.id);
    assert.deepEqual(table.bindings.map(b => [b.column, b.notes]), [["order_id", "订单号"]]);
    assert.equal(table.bindings_truncated, true);
  }
  const ambiguous = store.searchKnowledge("asset", "order_id", 1);
  assert.equal(ambiguous.status, "candidates");
  assert.equal(ambiguous.matches[0].match.exact, true);
  assert.equal(ambiguous.truncated, true);
});

test("asset searches still warn about unsettled fields when table-only bindings are omitted", (t) => {
  const { root, store } = catalog(t);
  seedDocument(root, "field", field);
  seedDocument(root, "asset", asset);
  const edit = { kind: "field", documentId: field.id, id: id(101), before: field,
    after: { ...field, description: "订单号" }, by: "owner" };
  interruptStoreWrite(root, 2, "editKnowledgeObject", edit);
  const result = store.searchKnowledge("asset", asset.table_name);
  assert.equal(result.matches[0].bindings, undefined);
  assert.deepEqual(result.applying_changes, [{ id: edit.id, status: "applying",
    matched_documents: [{ type: "field", id: field.id }] }]);
});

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
  seedDocument(root, "asset", asset);
  const update = store.submitKnowledgeProposal({ ...metadata, kind: "field", operation: "update",
    documentId: field.id, before: { aliases: null }, proposal: { aliases: ["订单号"] } });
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

test("domain proposals reject the removed owner attribute even in a removal patch", (t) => {
  const { root, store } = catalog(t);
  assert.throws(() => store.submitKnowledgeProposal({ ...metadata, kind: "domain", operation: "create",
    document: { ...domain, owner: "team" } }), (error) => error.diagnostics?.some(({ path }) => path === "/owner"));
  seedDocument(root, "domain", domain);
  assert.throws(() => store.submitKnowledgeProposal({ ...metadata, kind: "domain", operation: "update",
    documentId: domain.id, proposal: { owner: null, summary: "修改摘要" } }),
    hasCode("CHANGE_PROPOSAL_UNKNOWN_FIELD", "/proposal/owner"));
  assert.deepEqual(store.list("change"), []);
  assert.deepEqual(store.get("domain", domain.id), domain);
});

test("domain approval revalidates related cards and preserves unchanged files when approval fails", (t) => {
  const { root, store } = catalog(t);
  const related = { ...domain, id: id(4), title: "客户" };
  seedDocument(root, "domain", related);
  const pending = store.submitKnowledgeProposal({ ...metadata, kind: "domain", operation: "create",
    document: { ...domain, related_cards: [related.id] } });
  rmSync(join(root, "domain", related.id + ".yaml"));
  assert.throws(() => store.reviewKnowledgeProposal("domain", pending.id, { by: "owner" }, "approved"),
    (error) => error.diagnostics?.some(({ path }) => path === "/related_cards/0"));
  assert.equal(store.getKnowledgeProposal("domain", pending.id).status, "pending");
  assert.equal(store.get("domain", domain.id), undefined);
  seedDocument(root, "domain", related);
  const create = store.reviewKnowledgeProposal("domain", pending.id, { by: "owner" }, "approved");
  const update = store.submitKnowledgeProposal({ ...metadata, kind: "domain", operation: "update",
    documentId: domain.id, before: { body: domain.body, related_cards: [related.id] }, proposal: { body: "更新说明", related_cards: null } });
  assert.deepEqual(update.proposal_base, create.apply.after);
  const approved = store.reviewKnowledgeProposal("domain", update.id, { by: "owner" }, "approved");
  assert.deepEqual(approved.apply.after, { ...domain, body: "更新说明" });
  assert.equal(validateCatalog(root).ok, true);
});

test("manual metric edits validate dependency graphs and keep C4 proposals distinct from human history", (t) => {
  const { root, store } = catalog(t);
  const edit = { kind: "metric", id: id(101), documentId: metric.id, by: "owner", after: metric };
  assert.deepEqual(store.editKnowledgeObject(edit).apply.after, metric);
  assert.equal(store.listWorkbenchChanges().filter(isMetricProposal).length, 0);
  const proposal = store.submitMetricProposal({ ...metadata, operation: "update", metricId: metric.id,
    before: { description: null }, proposal: { description: "C4 description" } });
  const before = store.approveMetricProposal(proposal.id, { by: "owner" }).apply.after;
  const after = { ...before, name: "有效订单数" };
  const updated = store.editKnowledgeObject({ ...edit, id: id(102), before, after });
  assert.deepEqual(updated.apply.before, before);
  assert.deepEqual(updated.apply.after, after);
  assert.equal(store.listWorkbenchChanges().filter(isMetricProposal).length, 1);
  assert.equal(store.listWorkbenchChanges().length, 3);
  const other = { ...metric, id: id(6), name: "另一口径" };
  seedDocument(root, "metric", other);
  const composite = {
    id: id(4), name: "复合指标", type: "composite",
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
  interruptStoreWrite(root, 1, "editKnowledgeObject", edit);
  rmSync(join(root, ".write-lock"), { recursive: true });
  const writing = store.get("change", edit.id);
  assert.equal(writing.status, "applying");
  assert.deepEqual(store.get("domain", domain.id), domain);
  assert.equal(validateCandidate("change", { ...writing, apply: { ...writing.apply, after: { id: domain.id } } }).ok, false);
  const bytes = readFileSync(join(root, "changes", edit.id + ".yaml"));
  assert.throws(() => store.editKnowledgeObject({ ...edit, by: "different-owner" }), hasCode("KNOWLEDGE_EDIT_REQUEST_CONFLICT"));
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

test("proposals are refused when the catalog already holds the same field name or card relation", (t) => {
  const { root, store } = catalog(t);
  const related = { ...domain, id: id(4), title: "客户" };
  seedDocument(root, "field", field);
  seedDocument(root, "domain", domain);
  seedDocument(root, "domain", related);
  assert.throws(() => store.submitKnowledgeProposal({ ...metadata, kind: "field", operation: "create",
    document: { ...field, id: id(5) } }), hasCode("FIELD_DUPLICATE_NAME", "/name"));
  assert.throws(() => store.submitKnowledgeProposal({ ...metadata, kind: "domain", operation: "update",
    documentId: domain.id, before: { related_cards: null }, proposal: { related_cards: [domain.id] } }),
    hasCode("DOMAIN_SELF_REFERENCE", "/related_cards/0"));
  assert.throws(() => store.submitKnowledgeProposal({ ...metadata, kind: "domain", operation: "update",
    documentId: domain.id, before: { related_cards: null }, proposal: { related_cards: [related.id, related.id] } }),
    hasCode("DOMAIN_DUPLICATE_RELATED_CARD", "/related_cards/1"));
  assert.throws(() => store.submitKnowledgeProposal({ ...metadata, kind: "domain", operation: "update",
    documentId: domain.id, before: { related_cards: null }, proposal: { related_cards: [id(6)] } }),
    hasCode("DOMAIN_UNKNOWN_RELATED_CARD", "/related_cards/0"));
  assert.equal(store.listWorkbenchChanges().length, 0);
  assert.equal(validateCatalog(root).ok, true);
});

test("manual edits are refused when the catalog rules reject the candidate", (t) => {
  const { root, store } = catalog(t);
  const enumField = { id: id(7), name: "order_state", semantic_type: "enum",
    aliases: ["status_code"], enum_values: [{ value: "P", label: "Pending" }] };
  seedDocument(root, "field", enumField);
  seedDocument(root, "metric", metric);
  assert.throws(() => store.editKnowledgeObject({ kind: "metric", id: id(101), documentId: id(4), by: "owner",
    after: { ...metric, id: id(4) } }), hasCode("METRIC_DUPLICATE_NAME", "/name"));
  const derived = { id: id(5), name: "订单占比", type: "derived",
    parent_metric_ids: [metric.id], where: { conjunction: "AND",
      conditions: [{ field_id: enumField.id, operator: "IS NOT NULL" }] } };
  store.editKnowledgeObject({ kind: "metric", id: id(102), documentId: derived.id, by: "owner", after: derived });
  const equivalent = { ...derived, id: id(8), name: "另一占比" };
  assert.throws(() => store.editKnowledgeObject({ kind: "metric", id: id(103), documentId: equivalent.id, by: "owner",
    after: equivalent }), hasCode("METRIC_DUPLICATE_DERIVATION", "/parent_metric_ids"));
  assert.throws(() => store.editKnowledgeObject({ kind: "domain", id: id(104), documentId: id(9), by: "owner",
    after: { ...domain, id: id(9), related_cards: [id(10)] } }),
    hasCode("DOMAIN_UNKNOWN_RELATED_CARD", "/related_cards/0"));
  assert.equal(store.get("metric", equivalent.id), undefined);
  assert.equal(validateCatalog(root).ok, true);
});

const interruptionFixtures = {
  domain: { document: domain, changed: { body: "续做的正文" }, other: { body: "另一次修改" } },
  field: { document: field, changed: { description: "续做的说明" }, other: { description: "另一次修改" } },
  metric: { document: metric, changed: { description: "续做的口径" }, other: { description: "另一次修改" } },
};

for (const [kind, action, stage, published] of [
  ["domain", "approve", 2, false], ["domain", "approve", 3, true],
  ["domain", "edit", 1, false], ["domain", "edit", 2, true],
  ["field", "approve", 2, false], ["field", "approve", 3, true],
  ["field", "edit", 1, false], ["field", "edit", 2, true],
  ["metric", "edit", 1, false], ["metric", "edit", 2, true],
]) {
  test(`resumes a ${kind} ${action} interrupted ${published ? "after" : "before"} publication`, (t) => {
    const { root, store } = catalog(t);
    const { document, changed, other } = interruptionFixtures[kind];
    seedDocument(root, kind, document);
    const after = { ...document, ...changed };
    const edit = { kind, documentId: document.id, id: id(101), before: document, after, by: "owner" };
    const before = action === "approve" ? store.submitKnowledgeProposal({
      ...metadata, kind, operation: "update", documentId: document.id, proposal: changed,
      before: Object.fromEntries(Object.keys(changed).map(key => [key, document[key] ?? null])),
    }) : edit;
    if (action === "approve") interruptStoreWrite(root, stage, "reviewKnowledgeProposal", kind, before.id, reviewer, "approved");
    else interruptStoreWrite(root, stage, "editKnowledgeObject", edit);
    rmSync(join(root, ".write-lock"), { recursive: true });
    const intent = store.get("change", before.id);
    assert.equal(intent.status, "applying");
    assert.deepEqual(intent.apply.before, document);
    assert.deepEqual(intent.apply.after, after);
    assert.deepEqual(store.get(kind, document.id), published ? after : document);
    const { changes } = store.listPendingChanges({ kind, documentId: document.id, status: "applying" });
    assert.deepEqual(changes.map(({ id }) => id), [before.id]);
    const hint = [{ id: before.id, status: "applying", matched_documents: [{ type: kind, id: document.id }] }];
    assert.deepEqual(store.getPublishedKnowledge(kind, document.id), {
      kind, id: document.id, document: published ? after : document, applying_changes: hint,
    });
    assert.deepEqual(store.searchKnowledge(kind, document.id).applying_changes, hint);
    assert.throws(() => store.editKnowledgeObject({ ...edit, id: id(102), before: published ? after : document,
      after: { ...after, ...other } }), hasCode("CHANGE_NOT_SETTLED"));
    if (action === "approve") {
      assert.throws(() => store.reviewKnowledgeProposal(kind, before.id, reviewer, "rejected"),
        hasCode("KNOWLEDGE_REVIEW_CONFLICT"));
    }
    const resume = () => action === "approve"
      ? store.reviewKnowledgeProposal(kind, before.id, { by: "another" }, "approved")
      : store.resumeKnowledgeEdit(kind, before.id);
    const settled = resume();
    assert.deepEqual(settled, { ...intent, status: "applied" });
    assert.deepEqual(resume(), settled);
    assert.equal(store.getPublishedKnowledge(kind, document.id).applying_changes, undefined);
    assert.deepEqual(store.get(kind, document.id), after);
    assert.equal(validateCatalog(root).ok, true);
  });
}
