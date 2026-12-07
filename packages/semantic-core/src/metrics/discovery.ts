import type { CatalogError, MetricDependencyEdge, MetricEffectiveDefinition, MetricEffectiveFilter } from "../api-types.ts";
import type { checkMetricCatalog } from "./catalog-validation.ts";
import { metricConditionKeys, removeInheritedConditions } from "./condition-comparison.ts";
import { assessMetricDependencies, buildMetricDependencyIndex, type MetricDependencyIndex } from "./dependency-graph.ts";
import type { DerivedMetricDefinition, MetricDocument } from "./metric.ts";

type Catalog = ReturnType<typeof checkMetricCatalog>;
export type MetricScope = Pick<DerivedMetricDefinition, "parent_metric_ids" | "where">;
type DerivedDraft = DerivedMetricDefinition & Pick<MetricDocument, "id" | "schema_version">;
type MetricLink = Pick<MetricDocument, "id" | "name">;
interface MetricParentMatch extends MetricLink {
  conditions: number;
  binding?: MetricScope;
  inherited: MetricEffectiveFilter[];
}
type DraftMatch = {
  status: "ready" | "unresolved";
  identical: MetricLink[];
  parents: MetricParentMatch[];
  issues: CatalogError[];
  effective?: MetricEffectiveDefinition;
};

export function unresolvedMetricDraft(issues: CatalogError[]): DraftMatch {
  return { status: "unresolved", identical: [], parents: [], issues };
}

function scopeKeys(effective: MetricEffectiveDefinition): string[] {
  return metricConditionKeys(effective.effective_where.map(({ where }) => where));
}

function strictSubset(subset: string[], superset: ReadonlySet<string>): boolean {
  return subset.length < superset.size && subset.every((key) => superset.has(key));
}

function dependents(id: string, index: MetricDependencyIndex): Set<string> {
  const ids = new Set([id]);
  for (const target of ids) {
    for (const edge of index.incoming.get(target) ?? []) ids.add(edge.from_metric_id);
  }
  return ids;
}

function* sameSource(catalog: Catalog, sourceId: string) {
  for (const id of catalog.usableIds) {
    const { name, type } = catalog.documents.get(id)!;
    const definition = catalog.effective.get(id);
    if (type === "derived" && definition?.atomic_metric_id === sourceId) {
      yield { id, name, definition, keys: scopeKeys(definition) };
    }
  }
}

export function matchDerivedMetric(draft: DerivedDraft, catalog: Catalog, fieldIds: ReadonlySet<string>): DraftMatch {
  const documents = new Map(catalog.documents).set(draft.id, draft);
  const index = buildMetricDependencyIndex(documents.values());
  const assessment = assessMetricDependencies(documents, index, fieldIds, { candidateId: draft.id });
  const issues = assessment.errorsFor(draft.id);
  const effective = assessment.effective.get(draft.id);
  if (issues.length || !effective) return unresolvedMetricDraft(issues);

  for (const [position, id] of draft.parent_metric_ids.entries()) {
    if (!catalog.usableIds.has(id)) issues.push({
      code: "METRIC_DEPENDENCY_INVALID", path: `/parent_metric_ids/${position}`, relatedId: id,
      message: `来源指标「${catalog.documents.get(id)?.name ?? id}」的已发布口径不可用。`,
    });
  }
  if (issues.length) return unresolvedMetricDraft(issues);

  const excluded = dependents(draft.id, index);
  const keys = new Set(scopeKeys(effective));
  const retained = effective.effective_where.filter(({ metric_id }) => metric_id !== draft.id).map(({ where }) => where);
  const inheritedKeys = new Set(metricConditionKeys(retained));
  const identical: MetricLink[] = [];
  const parents: MetricParentMatch[] = [];
  for (const { id, name, definition, keys: candidateKeys } of sameSource(catalog, effective.atomic_metric_id)) {
    if (excluded.has(id)) continue;
    if (candidateKeys.length === keys.size && candidateKeys.every((key) => keys.has(key))) identical.push({ id, name });
    if (!strictSubset(candidateKeys, keys) || draft.parent_metric_ids.includes(id)) continue;
    const inherited = definition.effective_where;
    const covered = new Set(candidateKeys);
    const localKeys = draft.where ? metricConditionKeys([draft.where]) : [];
    const remaining = draft.where && removeInheritedConditions(draft.where, covered);
    const after = metricConditionKeys([...retained, ...inherited.map(({ where }) => where), ...(remaining ? [remaining] : [])]);
    // Adding a distinct, valid same-source parent preserves acyclicity and allows an empty local filter.
    const binding = localKeys.some((key) => covered.has(key) && !inheritedKeys.has(key)) &&
        after.length === keys.size && after.every((key) => keys.has(key))
      ? { parent_metric_ids: [...draft.parent_metric_ids, id], ...(remaining && { where: remaining }) }
      : undefined;
    parents.push({ id, name, conditions: candidateKeys.length, inherited, ...(binding && { binding }) });
  }
  return { status: "ready", effective, identical, parents, issues };
}

type StructureEdge = MetricDependencyEdge & { issue?: CatalogError; terminal?: true };

export function metricStructure(id: string, catalog: Catalog) {
  const entry = catalog.readable.get(id);
  if (!entry) return undefined;
  const { metric: document, source } = entry;
  const issues = catalog.diagnostics.filter((issue) => issue.source === source && issue.code === "METRIC_ID_MISMATCH")
    .map(({ code, path, message }) => ({ code, path, message }));
  // Show stored references even when a misnamed file cannot participate in catalog validation.
  const structure = catalog.readable.size === catalog.documents.size ? catalog.index
    : buildMetricDependencyIndex(Array.from(catalog.readable.values(), ({ metric }) => metric));
  const pending = new Set([id]);
  const nodes: (MetricLink & { type: MetricDocument["type"] })[] = [];
  const edges: StructureEdge[] = [];
  for (const target of pending) {
    const metric = catalog.readable.get(target)?.metric;
    if (!metric) continue;
    nodes.push({ id: target, name: metric.name, type: metric.type });
    for (const edge of structure.outgoing.get(target) ?? []) {
      const existing = catalog.index.outgoing.get(target)?.find(({ to_metric_id }) => to_metric_id === edge.to_metric_id);
      const targetDocument = catalog.documents.get(edge.to_metric_id);
      const issue = existing ? catalog.edgeIssue(existing) : !targetDocument ? {
        code: "METRIC_UNKNOWN_METRIC", path: edge.paths[0]!, relatedId: edge.to_metric_id,
        message: `引用的指标「${edge.to_metric_id}」不存在或无法读取。`,
      } : undefined;
      const terminal = !targetDocument || catalog.duplicateDerivations.has(edge.to_metric_id) ||
        issue?.code === "METRIC_INVALID_PARENT_TYPE" || issue?.code === "METRIC_DIFFERENT_ATOMIC_ROOT";
      edges.push({ ...edge, ...(issue && { issue }), ...(terminal && { terminal: true }) });
      pending.add(edge.to_metric_id);
    }
  }

  const used_by = (structure.incoming.get(id) ?? []).map((edge) =>
    ({ ...edge, name: catalog.readable.get(edge.from_metric_id)!.metric.name }));
  const inferred_parents: MetricLink[] = [];
  const inferred_children: MetricLink[] = [];
  const scope = catalog.effective.get(id);
  if (document.type === "derived" && scope && catalog.usableIds.has(id)) {
    const keys = scopeKeys(scope);
    const keySet = new Set(keys);
    const downstream = dependents(id, catalog.index);
    const directParents = new Set(document.parent_metric_ids);
    const directUsers = new Set(used_by.map(({ from_metric_id }) => from_metric_id));
    for (const { id: other, name, keys: compared } of sameSource(catalog, scope.atomic_metric_id)) {
      if (!downstream.has(other) && !directParents.has(other) && strictSubset(compared, keySet)) {
        inferred_parents.push({ id: other, name });
      }
      if (!directUsers.has(other) && strictSubset(keys, new Set(compared))) inferred_children.push({ id: other, name });
    }
  }
  return { document, issues, nodes, edges, used_by, inferred_parents, inferred_children };
}
