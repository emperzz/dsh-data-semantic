import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KnowledgeStore } from "dsh-semantic-core";
import { atomic, brand, branded, city, combined, condition, derived, group, id, ratio, seedMetrics, urban } from "./support/metric-discovery.mjs";

function fixture(t, metrics) {
  const root = mkdtempSync(join(tmpdir(), "semantic-metric-discovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new KnowledgeStore(root);
  seedMetrics(root, metrics);
  return { root, store };
}

function match(store, draft, editingId) {
  const { parent_metric_ids, where } = draft;
  return store.matchMetricDraft({ parent_metric_ids, ...(where && { where }) }, editingId);
}

test("metric matching flags unsettled identical, broader and directly selected metrics", (t) => {
  const { root, store } = fixture(t, [atomic, urban]);
  const change = store.editKnowledgeObject({ kind: "metric", id: id(40), documentId: branded.id, after: branded, by: "owner" });
  writeFileSync(join(root, "changes", change.id + ".yaml"), JSON.stringify({ ...change, status: "applying" }));
  const hint = [{ id: change.id, status: "applying", matched_documents: [change.document] }];
  assert.deepEqual(match(store, branded).applying_changes, hint);
  assert.deepEqual(match(store, derived(20, "", [atomic], group(...branded.where.conditions, ...urban.where.conditions))).applying_changes, hint);
  assert.deepEqual(match(store, combined).applying_changes, hint);
  assert.equal(match(store, urban).applying_changes, undefined);
  store.resumeKnowledgeEdit("metric", change.id);
  assert.equal(match(store, branded).applying_changes, undefined);
});

test("metric matching checks fields inherited from parent filters and the atomic calculation", (t) => {
  const { root, store } = fixture(t, [atomic, branded, urban]);
  const filter = store.editKnowledgeObject({ kind: "field", id: id(41), documentId: brand.id,
    before: brand, after: { ...brand, description: "Brand code" }, by: "owner" });
  const markApplying = change => writeFileSync(join(root, "changes", change.id + ".yaml"),
    JSON.stringify({ ...change, status: "applying" }));
  markApplying(filter);
  const inherited = match(store, combined);
  assert.equal(inherited.status, "ready");
  assert.deepEqual(inherited.applying_changes, [{ id: filter.id, status: "applying", matched_documents: [filter.document] }]);
  store.resumeKnowledgeEdit("field", filter.id);
  const counter = { ...atomic, calculation: { type: "aggregate", expression: { function_id: "count", operands: [{ field_id: city.id }] } } };
  store.editKnowledgeObject({ kind: "metric", id: id(42), documentId: atomic.id, before: atomic, after: counter, by: "owner" });
  const operand = store.editKnowledgeObject({ kind: "field", id: id(43), documentId: city.id,
    before: city, after: { ...city, description: "City code" }, by: "owner" });
  markApplying(operand);
  const local = match(store, branded);
  assert.equal(local.status, "ready");
  assert.deepEqual(local.applying_changes, [{ id: operand.id, status: "applying", matched_documents: [operand.document] }]);
});

test("discovery and publishing agree on equivalence across names, parent order and local conditions", (t) => {
  const otherRoot = { ...atomic, id: id(15), name: "另一原子来源" };
  const other = derived(16, "另一来源的星河成交量", [otherRoot], branded.where);
  const { store } = fixture(t, [atomic, branded, urban, combined, otherRoot, other]);
  for (const draft of [
    derived(20, "", [urban, branded]),
    derived(20, "", [atomic], group(...branded.where.conditions, ...urban.where.conditions)),
  ]) {
    assert.deepEqual(match(store, draft).identical.map(({ id }) => id), [combined.id]);
    assert.throws(() => store.editKnowledgeObject({ kind: "metric", id: id(30), documentId: draft.id,
      after: { ...draft, name: "换名的草稿" }, by: "owner" }),
      (error) => error.diagnostics.some(({ code, relatedId }) => code === "METRIC_DUPLICATE_DERIVATION" && relatedId === combined.id));
  }
  assert.deepEqual(match(store, combined, combined.id).identical, []);
  assert.deepEqual(match(store, branded).identical.map(({ id }) => id), [branded.id]);
});

test("an explicit empty text comparison survives publication and is distinct from a null check", (t) => {
  const { store } = fixture(t, [atomic]);
  const empty = derived(15, "Empty label", [atomic], group(condition(city, "")));
  store.editKnowledgeObject({ kind: "metric", id: id(30), documentId: empty.id, after: empty, by: "owner" });
  assert.deepEqual(store.get("metric", empty.id), empty);
  assert.deepEqual(match(store, empty).identical.map(({ id }) => id), [empty.id]);
  const nullMatch = match(store, { ...empty, where: group({ field_id: city.id, operator: "IS NULL" }) });
  assert.equal(nullMatch.status, "ready");
  assert.deepEqual(nullMatch.identical, []);
});

test("discovery and publishing compare metric IN values as a typed set", (t) => {
  const membership = (type, literals) => group({ field_id: city.id, operator: "IN", value: { type, literals } });
  const selected = derived(15, "Selected orders", [atomic], membership("number", ["1", "2"]));
  const { store } = fixture(t, [atomic, selected]);
  const duplicate = derived(20, "Equivalent selection", [atomic], membership("number", ["2.0", "1e0", "+2"]));
  assert.deepEqual(match(store, duplicate).identical.map(({ id }) => id), [selected.id]);
  assert.throws(() => store.editKnowledgeObject({ kind: "metric", id: id(30), documentId: duplicate.id,
    after: duplicate, by: "owner" }), (error) =>
    error.diagnostics.some(({ code, relatedId }) => code === "METRIC_DUPLICATE_DERIVATION" && relatedId === selected.id));
  assert.deepEqual(store.get("metric", selected.id), selected);
  for (const where of [membership("number", ["1", "3"]), membership("text", ["1", "2"])]) {
    assert.deepEqual(match(store, { ...duplicate, where }).identical, []);
  }
});

test("a suggested parent can take over an intact OR group while keeping local terms and the same scope", (t) => {
  const cities = { conjunction: "OR", conditions: [condition(city, "上海"), condition(city, "杭州")] };
  const regional = derived(15, "华东成交量", [atomic], cities);
  const { store } = fixture(t, [atomic, branded, urban, regional]);
  const draft = derived(20, "", [atomic], group(cities, ...branded.where.conditions));
  const result = match(store, draft);
  assert.deepEqual(result.parents.map(({ id }) => id).sort(), [branded.id, regional.id].sort());
  const { binding } = result.parents.find(({ id }) => id === regional.id);
  assert.deepEqual(binding, { parent_metric_ids: [atomic.id, regional.id], where: branded.where });
  assert.deepEqual(match(store, binding).effective.effective_where.map(({ where }) => where),
    [cities, branded.where]);
  assert.equal(match(store, draft).parents.some(({ id }) => id === urban.id), false);
  assert.equal(match(store, derived(20, "", [branded], group(cities))).parents.some(({ id }) => id === branded.id), false);

  const nested = group({ conjunction: "OR", conditions: [group(cities, ...branded.where.conditions)] });
  assert.deepEqual(match(store, derived(20, "", [atomic], nested)).parents.find(({ id }) => id === regional.id).binding.where,
    group({ conjunction: "OR", conditions: [branded.where] }));
});

test("a strictly broader inferred scope can be shown without binding when all of it is already inherited", (t) => {
  const { store } = fixture(t, [atomic, branded, urban, combined]);
  const draft = derived(20, "", [combined], group(condition(brand, "星河")));
  const result = match(store, draft);
  assert.deepEqual(result.identical.map(({ id }) => id), [combined.id]);
  assert.deepEqual(result.parents.map(({ id, binding }) => [id, binding]), [[branded.id, undefined], [urban.id, undefined]]);
});

test("discovery excludes descendants and reports incomplete drafts, cycles and damaged catalog entries", (t) => {
  const { root, store } = fixture(t, [atomic, branded, urban, combined]);
  assert.equal(store.matchMetricDraft({ parent_metric_ids: [] }).status, "unresolved");
  const draft = derived(20, "", [atomic], group(...branded.where.conditions, ...urban.where.conditions, condition(city, "上海")));
  assert.deepEqual(match(store, draft, branded.id).identical, []);
  assert.deepEqual(match(store, draft, branded.id).parents.map(({ id }) => id), [urban.id]);
  assert.ok(match(store, derived(20, "", [combined], group(condition(city, "上海"))), branded.id)
    .issues.some(({ code }) => code === "METRIC_DEPENDENCY_CYCLE"));
  writeFileSync(join(root, "metrics", id(21) + ".yaml"), "{ invalid");
  const result = match(store, branded);
  assert.ok(result.diagnostics.length);
  assert.deepEqual(result.identical.map(({ id }) => id), [branded.id]);
});

test("structure records actual ordered edges and updates inferred relationships without changing saved usage", (t) => {
  const east = derived(15, "星河华东成交量", [atomic], group(...branded.where.conditions, ...urban.where.conditions));
  const { root, store } = fixture(t, [atomic, branded, urban, east, ratio]);
  const structure = store.getMetricStructure(ratio.id);
  assert.deepEqual(structure.edges.filter(({ from_metric_id }) => from_metric_id === ratio.id)
    .map(({ to_metric_id, paths }) => [to_metric_id, ...paths]),
  [[branded.id, "/formula/left/metric_id"], [atomic.id, "/formula/right/metric_id"]]);
  assert.deepEqual(store.getMetricStructure(branded.id).inferred_children.map(({ id }) => id), [east.id]);
  store.editKnowledgeObject({ kind: "metric", id: id(30), documentId: branded.id, before: branded,
    after: { ...branded, where: group(condition(brand, "银河")) }, by: "owner" });
  assert.deepEqual(store.getMetricStructure(branded.id).inferred_children, []);
  assert.deepEqual(store.getMetricStructure(branded.id).used_by.map(({ from_metric_id }) => from_metric_id), [ratio.id]);

  writeFileSync(join(root, "metrics", branded.id + ".yaml"), JSON.stringify({ ...branded, parent_metric_ids: [id(99)] }));
  const updated = store.getMetricStructure(ratio.id);
  assert.equal(updated.edges.find(({ to_metric_id }) => to_metric_id === id(99)).issue.code, "METRIC_UNKNOWN_METRIC");
  assert.equal(updated.edges.find(({ from_metric_id, to_metric_id }) => from_metric_id === ratio.id && to_metric_id === atomic.id).issue,
    undefined);
});

test("a duplicate published derivation terminates the affected edge; misnamed metrics retain saved usage", (t) => {
  const { root, store } = fixture(t, [atomic, branded, urban, ratio]);
  const metrics = join(root, "metrics");
  const duplicate = { ...branded, id: id(50), name: "重复口径" };
  writeFileSync(join(metrics, duplicate.id + ".yaml"), JSON.stringify(duplicate));
  const branch = store.getMetricStructure(ratio.id).edges.find(({ to_metric_id }) => to_metric_id === branded.id);
  assert.equal(branch.issue.code, "METRIC_DEPENDENCY_INVALID");
  assert.equal(branch.terminal, true);
  renameSync(join(metrics, ratio.id + ".yaml"), join(metrics, "misnamed.yaml"));
  assert.ok(store.listMetricDocumentsWithMetadata().some(({ document }) => document.id === ratio.id));
  assert.equal(store.getMetricStructure(ratio.id).document.id, ratio.id);
  assert.equal(store.getMetricStructure(ratio.id).issues[0].code, "METRIC_ID_MISMATCH");
  assert.ok(store.getMetricStructure(branded.id).used_by.some(({ from_metric_id }) => from_metric_id === ratio.id));
});
