import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CatalogDiagnostic } from "../catalog/types.ts";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { assetFileName } from "../fs/file-names.ts";
import { collectMetricFieldReferences, collectMetricReferences, type MetricDocument } from "../metrics/metric.ts";
import type { ChangeApply, ChangeEvidence, ChangeRecord, ImportDependency, ImportTarget } from "./types.ts";

export interface AssetImportInput {
  asset: unknown;
  fields: unknown[];
  metrics: unknown[];
  rationale: string;
  evidence?: ChangeEvidence[];
  dshSessionId: string;
}

export interface AssetImportRecord extends ChangeRecord {
  workflow: "asset-dependency-import";
  operation: "create";
  origin: "agent";
  document: { type: "asset"; id: string };
  proposal: JsonObject;
  import_fields: JsonObject[];
  import_metrics: MetricDocument[];
  import_dependencies: ImportDependency[];
  dsh_session_id: string;
}

export interface AssetImportPreview {
  record: ChangeRecord;
  dependencies: { before?: ImportDependency; current?: ImportDependency; definition?: JsonObject }[];
  confirmation?: string;
  diagnostics: CatalogDiagnostic[];
  members: { type: ImportTarget["type"]; id: string; path: string; status: "pending" | "published" | "conflict" | "applied" }[];
}

export type AssetImportApply = ChangeApply & Required<Pick<ChangeApply,
  "fields_after" | "metrics_after" | "import_dependencies" | "import_targets">>;

export function isAssetImport(record: ChangeRecord): record is AssetImportRecord {
  return record.workflow === "asset-dependency-import";
}

export function importFingerprint(value: unknown): string {
  const canonical = JSON.stringify(value, (_key, item: unknown) => isPlainObject(item)
    ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
    : item);
  return "sha256:" + createHash("sha256").update(canonical).digest("hex");
}

export function importDependencyKeys(asset: JsonObject, fields: JsonObject[], metrics: MetricDocument[],
  existingMetric?: (id: string) => MetricDocument | undefined) {
  const fieldIds = new Set(fields.map(({ id }) => asString(id)));
  const newMetrics = new Map(metrics.map((metric) => [metric.id, metric]));
  const fieldRefs = new Set<string>();
  const metricRefs = new Set<string>();
  for (const column of Array.isArray(asset.columns) ? asset.columns : []) {
    if (column.field_id) fieldRefs.add(column.field_id);
    if (column.metric_id) metricRefs.add(column.metric_id);
  }
  // A Set iterator also visits appended parents. It terminates on cycles, which
  // the full catalog projection rejects.
  for (const id of metricRefs) {
    const metric = newMetrics.get(id) ?? existingMetric?.(id);
    if (!metric) continue;
    for (const { fieldId } of collectMetricFieldReferences(metric)) fieldRefs.add(fieldId);
    for (const { metricId } of collectMetricReferences(metric)) metricRefs.add(metricId);
  }
  const keys = [
    ...[...fieldRefs].sort().filter((id) => !fieldIds.has(id)).map((id) => ({ type: "field" as const, id })),
    ...[...metricRefs].sort().filter((id) => !newMetrics.has(id)).map((id) => ({ type: "metric" as const, id })),
  ];
  return {
    keys,
    unusedFields: fields.filter(({ id }) => !fieldRefs.has(asString(id))),
    unusedMetrics: metrics.filter(({ id }) => !metricRefs.has(id)),
  };
}

export function importMembers(asset: JsonObject, fields: JsonObject[], metrics: MetricDocument[]) {
  const ordered: MetricDocument[] = [];
  const newMetrics = new Map(metrics.map((metric) => [metric.id, metric]));
  const visited = new Set<string>();
  function visit(metric: MetricDocument) {
    if (visited.has(metric.id)) return;
    visited.add(metric.id);
    for (const { metricId } of collectMetricReferences(metric)) {
      const dependency = newMetrics.get(metricId);
      if (dependency) visit(dependency);
    }
    ordered.push(metric);
  }
  metrics.forEach(visit);
  function member(type: ImportTarget["type"], document: JsonObject) {
    const id = asString(document.id);
    const file = type === "asset" ? assetFileName(document.kind, id) : id + ".yaml";
    return { target: { type, id, file }, document };
  }
  return [
    ...fields.map((field) => member("field", field)),
    ...ordered.map((metric) => member("metric", { ...metric })),
    member("asset", asset),
  ];
}

export function matchesImportDependencies(asset: JsonObject, fields: JsonObject[], metrics: MetricDocument[],
  dependencies: ImportDependency[]): boolean {
  const { keys } = importDependencyKeys(asset, fields, metrics);
  const fieldIds = new Set(fields.map(({ id }) => id));
  const metricIds = new Set(metrics.map(({ id }) => id));
  const identifiers = dependencies.map(({ type, id }) => type + ":" + id);
  const evidence = new Set(identifiers);
  return fieldIds.size === fields.length && metricIds.size === metrics.length &&
    evidence.size === identifiers.length && isDeepStrictEqual(identifiers, [...identifiers].sort()) &&
    keys.every(({ type, id }) => evidence.has(type + ":" + id)) &&
    dependencies.every(({ type, id }) => !(type === "field" ? fieldIds : metricIds).has(id));
}

export function matchesAssetImportApproval(record: AssetImportRecord): record is AssetImportRecord & { apply: AssetImportApply } {
  const { apply, review, proposal, import_fields, import_metrics } = record;
  return Boolean(apply?.fields_after && apply.metrics_after && apply.import_dependencies && apply.import_targets &&
    review?.outcome === "approved" && !review.automatic && apply.at === review.at && proposal.id === record.document.id &&
    isDeepStrictEqual(apply.after, proposal) && isDeepStrictEqual(apply.fields_after, import_fields) &&
    isDeepStrictEqual(apply.metrics_after, import_metrics) &&
    matchesImportDependencies(proposal, import_fields, import_metrics, apply.import_dependencies) &&
    isDeepStrictEqual(apply.import_targets, importMembers(proposal, import_fields, import_metrics).map(({ target }) => target)));
}
