import { collectAssetReferences } from "../catalog/checks.ts";
import { isDeepStrictEqual } from "node:util";
import { extname } from "node:path";
import { asString, isPlainObject, type JsonObject } from "../document.ts";
import { assetFileName } from "../fs/file-names.ts";
import { collectMetricFieldReferences, collectMetricReferences, type MetricDefinition } from "../metrics/metric.ts";
import { validateCandidate } from "../validation/candidate.ts";
import type { SchemaBundle } from "../validation/types.ts";
import { applyDimensionPatch } from "./proposal-keys.ts";
import type { ChangeApply, ChangeDocumentType, ChangeRecord } from "./types.ts";

export interface MaintenanceRequest {
  kind: ChangeDocumentType;
  documentId: string;
  target?: { database: string; tableName: string };
}

export interface MaintenanceInput extends MaintenanceRequest {
  id: string;
  revision: string;
  reason?: string;
  by: string;
}

export interface MaintenanceBlocker {
  kind: ChangeDocumentType | "change";
  id: string;
  source: string;
  path: string;
  code: string;
  message: string;
}

export interface MaintenancePreview {
  id: string;
  revision: string;
  documentId: string;
  targetId?: string;
  blockers: MaintenanceBlocker[];
}

export type MaintenanceRecord = ChangeRecord & {
  operation: "update" | "delete";
  status: "applying" | "applied";
  workflow: "document-maintenance";
  origin: "human";
  maintenance: NonNullable<ChangeRecord["maintenance"]>;
  apply: ChangeApply & { before: JsonObject };
};

export function isMaintenanceRecord(record: ChangeRecord): record is MaintenanceRecord {
  return record.workflow === "document-maintenance";
}

export function renamedAsset(before: JsonObject, target: NonNullable<MaintenanceRequest["target"]>): JsonObject {
  const { database: _, ...asset } = before;
  const { database, tableName } = target;
  return {
    ...asset,
    id: database ? `${database}.${tableName}` : tableName,
    table_name: tableName,
    ...(database ? { database } : {}),
  };
}

export function maintenanceSnapshotMatches(record: MaintenanceRecord): boolean {
  const { before, after, at } = record.apply;
  if (at !== record.created_at || !asString(before.id)) return false;
  if (record.operation === "delete") return before.id === record.document.id;
  return before.id !== after.id && after.id === record.document.id &&
    isDeepStrictEqual(renamedAsset(before, { database: asString(after.database), tableName: asString(after.table_name) }), after);
}

export function maintenanceTargetFile(after: JsonObject, sourceFile: string): string {
  return assetFileName(after.kind, asString(after.id), extname(sourceFile));
}

export function referencePaths(kind: ChangeDocumentType, document: JsonObject,
  targetKind: ChangeDocumentType, id: string): string[] {
  if (kind === "asset") {
    if (targetKind === "asset") return collectAssetReferences(document)
      .filter(({ assetId }) => assetId === id).map(({ path }) => path);
    const key = targetKind === "field" ? "field_id" : targetKind === "metric" ? "metric_id" : undefined;
    if (key && Array.isArray(document.columns)) {
      return document.columns.flatMap((column: unknown, index: number) =>
        isPlainObject(column) && column[key] === id ? [`/columns/${index}/${key}`] : []);
    }
  }
  if (kind === "domain" && targetKind === "domain" && Array.isArray(document.related_cards)) {
    return document.related_cards.flatMap((card: unknown, index: number) => card === id ? [`/related_cards/${index}`] : []);
  }
  if (kind === "metric" && (document.type === "atomic" || document.type === "derived" || document.type === "composite")) {
    const metric = document as unknown as MetricDefinition;
    if (targetKind === "field") return collectMetricFieldReferences(metric)
      .filter(({ fieldId }) => fieldId === id).map(({ path }) => path);
    if (targetKind === "metric") return collectMetricReferences(metric)
      .filter(({ metricId }) => metricId === id).map(({ path }) => path);
  }
  return [];
}

export function locatorPaths(document: JsonObject, targetId: string | undefined): string[] {
  if (!targetId || !Array.isArray(document.upstream)) return [];
  return document.upstream.flatMap((entry: unknown, index: number) =>
    isPlainObject(entry) && entry.locator === targetId ? [`/upstream/${index}/locator`] : []);
}

export function openChangePaths(record: ChangeRecord, kind: ChangeDocumentType, id: string, targetId: string | undefined,
  resolvedId: string, live: JsonObject | undefined, bundle: SchemaBundle): string[] {
  if (record.status !== "pending" && record.status !== "applying") return [];
  if (record.document.type === kind && (record.document.id === id || record.document.id === targetId ||
    resolvedId === id || resolvedId === targetId)) return ["/document/id"];
  if (isMaintenanceRecord(record) && kind === "asset" &&
      (record.apply.before.id === id || record.apply.before.id === targetId)) return ["/apply/before/id"];
  if (record.lineage_attachment && kind === "asset") {
    const member = record.lineage_attachment.members.findIndex((item) => item.id === id || item.id === targetId);
    if (member >= 0) return [`/lineage_attachment/members/${member}/id`];
  }
  const base = record.proposal_base ?? (record.operation === "update" ? live : undefined);
  const candidate = record.apply?.after ?? (base && record.proposal
    ? applyDimensionPatch(base, record.proposal)
    : record.proposal);
  if (candidate && record.document.type === "metric" && (kind === "metric" || kind === "field") &&
      !validateCandidate("metric", candidate, { bundle }).ok) return [record.apply ? "/apply/after" : "/proposal"];
  const paths = candidate ? [
    ...referencePaths(record.document.type, candidate, kind, id),
    ...(record.document.type === "asset" ? locatorPaths(candidate, targetId) : []),
  ].flatMap((path) => {
    if (record.apply) return ["/apply/after" + path];
    if (Object.hasOwn(record.proposal ?? {}, path.split("/")[1]!)) return ["/proposal" + path];
    if (record.proposal_base) return ["/proposal_base" + path];
    return []; // An implicit legacy baseline is already covered by the live document scan.
  }) : [];
  if (kind === "field" || kind === "metric") {
    const dependencies = record.import_dependencies ?? record.apply?.import_dependencies ?? [];
    dependencies.forEach((dependency, index) => {
      if (dependency.type === kind && dependency.id === id) paths.push(`/import_dependencies/${index}/id`);
    });
    record.import_metrics?.forEach((metric, index) => {
      paths.push(...referencePaths("metric", { ...metric }, kind, id).map((path) => `/import_metrics/${index}${path}`));
    });
  }
  return paths;
}
