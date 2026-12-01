import type { CatalogError, MetricDependencyEdge, MetricEffectiveDefinition, MetricStatus } from "../api-types.ts";
import { metricConditionConflicts } from "./condition-comparison.ts";
import { collectMetricReferences, isLegacyMetricPending, validateMetricSemantics, type MetricDocument } from "./metric.ts";

export interface MetricDependencyIndex {
  outgoing: Map<string, MetricDependencyEdge[]>;
  incoming: Map<string, MetricDependencyEdge[]>;
}

export function buildMetricDependencyIndex(metrics: Iterable<MetricDocument>): MetricDependencyIndex {
  const outgoing = new Map<string, MetricDependencyEdge[]>();
  const incoming = new Map<string, MetricDependencyEdge[]>();
  for (const metric of metrics) {
    const edges = new Map<string, MetricDependencyEdge>();
    for (const { metricId, path } of collectMetricReferences(metric)) {
      const existing = edges.get(metricId);
      if (existing) {
        existing.paths.push(path);
        continue;
      }
      const edge: MetricDependencyEdge = {
        from_metric_id: metric.id,
        to_metric_id: metricId,
        kind: "formula" in metric ? "formula_input" : "parent",
        paths: [path],
      };
      edges.set(metricId, edge);
      const users = incoming.get(metricId);
      if (users) users.push(edge);
      else incoming.set(metricId, [edge]);
    }
    if (edges.size > 0) outgoing.set(metric.id, [...edges.values()]);
  }
  return { outgoing, incoming };
}

function edgeError(edge: MetricDependencyEdge, code: string, message: string): CatalogError {
  return { code, message, path: edge.paths[0]!, relatedId: edge.to_metric_id };
}

function checkReference(edge: MetricDependencyEdge, documents: ReadonlyMap<string, MetricDocument>): CatalogError | undefined {
  const target = documents.get(edge.to_metric_id);
  if (edge.from_metric_id === edge.to_metric_id) {
    return edgeError(edge, "METRIC_SELF_REFERENCE", "指标不能引用自身。");
  }
  if (!target) {
    return edgeError(edge, "METRIC_UNKNOWN_METRIC", `引用的指标 "${edge.to_metric_id}" 不存在或无法读取。`);
  }
  if (edge.kind === "parent" && target.type === "composite") {
    return edgeError(edge, "METRIC_INVALID_PARENT_TYPE", "派生来源必须是原子指标或派生指标。");
  }
  if (isLegacyMetricPending(target)) {
    return edgeError(edge, "METRIC_DEPENDENCY_NEEDS_DEFINITION", `被引用指标「${target.name}」需要先补全口径。`);
  }
}

interface CycleWitness {
  ids: string[];
  offset: number;
}

function findCycles(
  index: MetricDependencyIndex,
  ids: Iterable<string>,
  invalidEdges: ReadonlyMap<MetricDependencyEdge, CatalogError>,
): Map<MetricDependencyEdge, CycleWitness> {
  const cycles = new Map<MetricDependencyEdge, CycleWitness>();
  const visited = new Set<string>();
  for (const id of ids) {
    if (visited.has(id)) continue;
    const frames: { id: string; next: number; enteredBy?: MetricDependencyEdge }[] = [{ id, next: 0 }];
    const active = new Map([[id, 0]]);
    visited.add(id);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      const edge = index.outgoing.get(frame.id)?.[frame.next++];
      if (!edge) {
        active.delete(frame.id);
        frames.pop();
        continue;
      }
      if (invalidEdges.has(edge)) continue;
      const target = edge.to_metric_id;
      const offset = active.get(target);
      if (offset !== undefined) {
        const path = frames.slice(offset);
        const cycleIds = path.map(({ id: member }) => member);
        for (const [position, member] of path.slice(1).entries()) {
          const incoming = member.enteredBy!;
          if (!cycles.has(incoming)) cycles.set(incoming, { ids: cycleIds, offset: position });
        }
        if (!cycles.has(edge)) cycles.set(edge, { ids: cycleIds, offset: path.length - 1 });
      } else if (!visited.has(target)) {
        visited.add(target);
        active.set(target, frames.length);
        frames.push({ id: target, next: 0, enteredBy: edge });
      }
    }
  }
  return cycles;
}

export function assessMetricDependencies(
  documents: ReadonlyMap<string, MetricDocument>,
  index: MetricDependencyIndex,
  fieldIds: ReadonlySet<string>,
  options: {
    candidateId?: string;
    nameConflict?(metric: MetricDocument): CatalogError | undefined;
  } = {},
) {
  const localErrors = new Map<string, CatalogError[]>();
  const edgeErrors = new Map<MetricDependencyEdge, CatalogError>();
  const invalid = new Set<string>();
  for (const [id, metric] of documents) {
    const errors = validateMetricSemantics(metric, fieldIds);
    const nameConflict = options.nameConflict?.(metric);
    if (nameConflict) errors.push(nameConflict);
    if (errors.length > 0) {
      localErrors.set(id, errors);
      invalid.add(id);
    }
    for (const edge of index.outgoing.get(id) ?? []) {
      const issue = checkReference(edge, documents);
      if (issue) {
        edgeErrors.set(edge, issue);
        invalid.add(id);
      }
    }
  }
  const { candidateId } = options;
  const cycles = findCycles(index, candidateId ? [candidateId, ...documents.keys()] : documents.keys(), edgeErrors);
  for (const edge of cycles.keys()) invalid.add(edge.from_metric_id);

  // Set iteration includes newly added dependents, so each invalid node is processed once.
  for (const id of invalid) {
    for (const edge of index.incoming.get(id) ?? []) invalid.add(edge.from_metric_id);
  }

  const effective = new Map<string, MetricEffectiveDefinition>();
  const unresolved = new Map<string, number>();
  const ready: string[] = [];
  for (const id of documents.keys()) {
    if (invalid.has(id)) continue;
    const count = index.outgoing.get(id)?.length ?? 0;
    unresolved.set(id, count);
    if (count === 0) ready.push(id);
  }
  for (const id of ready) {
    const metric = documents.get(id)!;
    const parents = index.outgoing.get(id) ?? [];
    if (parents.some(({ to_metric_id }) => invalid.has(to_metric_id))) {
      invalid.add(id);
    } else if ("calculation" in metric && !isLegacyMetricPending(metric)) {
      effective.set(id, {
        atomic_metric_id: id,
        effective_calculation: metric.calculation,
        effective_where: "where" in metric && metric.where ? [{ metric_id: id, where: metric.where }] : [],
      });
    } else if ("parent_metric_ids" in metric || "parent_metric_id" in metric) {
      const first = effective.get(parents[0]!.to_metric_id)!;
      const sources = new Map<string, { filter: MetricEffectiveDefinition["effective_where"][number]; edge?: MetricDependencyEdge }>();
      for (const edge of parents) {
        const parent = effective.get(edge.to_metric_id)!;
        if (parent.atomic_metric_id !== first.atomic_metric_id) {
          edgeErrors.set(edge, edgeError(edge, "METRIC_DIFFERENT_ATOMIC_ROOT", "所有派生来源必须使用同一个原子指标。"));
        }
        for (const filter of parent.effective_where) {
          if (!sources.has(filter.metric_id)) sources.set(filter.metric_id, { filter, edge });
        }
      }
      if (metric.where) sources.set(id, { filter: { metric_id: id, where: metric.where } });
      if (parents.some((edge) => edgeErrors.has(edge))) {
        invalid.add(id);
      } else {
        const orderedSources = [...sources.values()];
        const filters = orderedSources.map(({ filter }) => filter);
        const conflicts = metricConditionConflicts(filters.map(({ where }) => where));
        if (conflicts.length > 0) {
          invalid.add(id);
          localErrors.set(id, conflicts.map(([left, right]) => {
            const firstSource = orderedSources[left.group]!;
            const secondSource = orderedSources[right.group]!;
            const firstId = firstSource.filter.metric_id;
            const secondId = secondSource.filter.metric_id;
            const firstName = documents.get(firstId)!.name;
            const secondName = documents.get(secondId)!.name;
            const error: CatalogError = {
              code: "METRIC_CONTRADICTORY_FILTERS",
              path: secondSource.edge?.paths[0] ?? right.path,
              relatedId: firstId,
              relatedName: firstName,
              message: `「${firstName}」${left.path} 与「${secondName}」${right.path} 的条件不能同时成立。`,
            };
            return error;
          }));
        } else {
          effective.set(id, { ...first, effective_where: filters });
        }
      }
    }
    for (const edge of index.incoming.get(id) ?? []) {
      const count = unresolved.get(edge.from_metric_id);
      if (count === undefined) continue;
      unresolved.set(edge.from_metric_id, count - 1);
      if (count === 1) ready.push(edge.from_metric_id);
    }
  }

  function edgeIssue(edge: MetricDependencyEdge, showCyclePath = false): CatalogError | undefined {
    const fixed = edgeErrors.get(edge);
    if (fixed) return fixed;
    const cycle = cycles.get(edge);
    if (cycle) {
      const { ids, offset } = cycle;
      const route = showCyclePath
        ? ` ${[...ids.slice(offset), ...ids.slice(0, offset + 1)].join(" → ")}`
        : "";
      return edgeError(edge, "METRIC_DEPENDENCY_CYCLE", `指标依赖形成循环。${route}`);
    }
    if (invalid.has(edge.to_metric_id)) {
      return edgeError(edge, "METRIC_DEPENDENCY_INVALID", `被引用指标「${documents.get(edge.to_metric_id)?.name ?? edge.to_metric_id}」的口径或依赖无效。`);
    }
  }

  function errorsFor(id: string): CatalogError[] {
    const errors = [...(localErrors.get(id) ?? [])];
    for (const edge of index.outgoing.get(id) ?? []) {
      const issue = edgeIssue(edge, true);
      if (issue) errors.push(...edge.paths.map((path) => ({ ...issue, path })));
    }
    return errors;
  }

  function status(id: string): MetricStatus {
    const metric = documents.get(id);
    if (!metric) return "invalid";
    if (isLegacyMetricPending(metric)) return "needs_definition";
    return invalid.has(id) ? "invalid" : "ready";
  }

  return { edgeIssue, errorsFor, status, effective };
}
