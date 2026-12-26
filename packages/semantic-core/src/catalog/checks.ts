import type { AssetDocument, CatalogError } from "../api-types.ts";
import { asString, isPlainObject as isObject } from "../document.ts";
import type { CatalogEntry } from "./scan.ts";
import { findDuplicateEntry, type EntryIndex } from "../fs/entry-index.ts";

export interface CatalogCheckOptions {
  documentsById: ReadonlyMap<string, AssetDocument>;
  entriesById: EntryIndex<CatalogEntry>;
  fieldIds: ReadonlySet<string>;
  metricIds: ReadonlySet<string>;
  fileName: string;
}

interface AssetReference {
  assetId: string;
  path: string;
}

export interface LineageCycle {
  /** Closed cycle path, rotated to start at the smallest id. */
  ids: string[];
  /** Reference path on the validated document that enters the cycle. */
  path: string;
  /** Node following the validated document in the cycle. */
  relatedId: string;
}

function columnsOf(document: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(document.columns)) {
    return [];
  }
  return document.columns.filter(isObject);
}

export function collectAssetReferences(
  document: Record<string, unknown>,
): AssetReference[] {
  const references: AssetReference[] = [];

  const replacedBy = asString(document.replaced_by);
  if (replacedBy) {
    references.push({ assetId: replacedBy, path: "/replaced_by" });
  }

  const upstream = document.upstream;
  if (Array.isArray(upstream)) {
    upstream.forEach((item, index) => {
      if (!isObject(item)) {
        return;
      }
      const assetId = asString(item.asset_id);
      if (assetId) {
        references.push({
          assetId,
          path: `/upstream/${index}/asset_id`,
        });
      }
    });
  }

  return references;
}

function canonicalizeCycle(ids: string[]): string[] {
  const nodes = ids.slice(0, -1);
  let first = 0;
  for (let index = 1; index < nodes.length; index += 1) {
    if (nodes[index]! < nodes[first]!) {
      first = index;
    }
  }
  const rotated = [...nodes.slice(first), ...nodes.slice(0, first)];
  return [...rotated, rotated[0]!];
}

/**
 * Detect a lineage cycle that passes through `startId`.
 *
 * Only resolved references (`upstream[].asset_id` and `replaced_by`) form
 * edges; `locator` edges have no cataloged target. Cycles that do not include
 * `startId` are reported on their own members.
 */
export function findLineageCycle(
  startId: string,
  documents: ReadonlyMap<string, AssetDocument>,
  startDocument = documents.get(startId),
): LineageCycle | undefined {
  if (!startDocument) {
    return undefined;
  }

  interface Frame {
    id: string;
    references: AssetReference[];
    index: number;
    /** Reference taken from the start document into the path. */
    entryPath?: string;
  }

  const stack: Frame[] = [{
    id: startId,
    references: collectAssetReferences(startDocument),
    index: 0,
  }];
  const onPath = new Set<string>([startId]);
  const visited = new Set<string>();

  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    if (frame.index >= frame.references.length) {
      stack.pop();
      onPath.delete(frame.id);
      visited.add(frame.id);
      continue;
    }

    const reference = frame.references[frame.index++]!;
    const next = reference.assetId;
    if (next === startId) {
      // Direct self-reference is reported separately as CATALOG_SELF_REFERENCE.
      if (stack.length === 1) {
        continue;
      }
      const cycle = [startId, ...stack.slice(1).map((entry) => entry.id)];
      return {
        ids: canonicalizeCycle([...cycle, startId]),
        path: stack[1]!.entryPath!,
        relatedId: stack[1]!.id,
      };
    }
    if (onPath.has(next) || visited.has(next)) {
      continue;
    }
    const document = documents.get(next);
    if (!document) {
      continue;
    }
    stack.push({
      id: next,
      references: collectAssetReferences(document),
      index: 0,
      ...(stack.length === 1 ? { entryPath: reference.path } : {}),
    });
    onPath.add(next);
  }

  return undefined;
}

/**
 * Catalog-level checks. The document is expected to have passed JSON Schema
 * validation first; these checks add cross-document integrity rules.
 */
export function checkCatalogDocument(
  document: AssetDocument,
  options: CatalogCheckOptions,
): CatalogError[] {
  const errors: CatalogError[] = [];
  const id = asString(document.id);
  const tableName = asString(document.table_name);
  const database = asString(document.database);
  const expectedId = database ? `${database}.${tableName}` : tableName;

  if (id && tableName && id !== expectedId) {
    errors.push({
      code: "CATALOG_ID_MISMATCH",
      path: "/id",
      message: `id 必须等于 "${expectedId}"`,
    });
  }

  const duplicate = findDuplicateEntry(options.entriesById, id, options.fileName);
  if (duplicate) {
    errors.push({
      code: "CATALOG_DUPLICATE_ID",
      path: "/id",
      message: `id "${id}" 已存在于 ${duplicate.fileName}`,
      relatedId: duplicate.id,
    });
  }

  const seenColumns = new Map<string, number>();
  columnsOf(document).forEach((column, index) => {
    const columnName = asString(column.name);
    if (!columnName) {
      return;
    }
    const previous = seenColumns.get(columnName);
    if (previous !== undefined) {
      errors.push({
        code: "CATALOG_DUPLICATE_COLUMN",
        path: `/columns/${index}/name`,
        message: `物理列名 ${JSON.stringify(columnName)} 与 columns[${previous}] 重复`,
      });
    } else {
      seenColumns.set(columnName, index);
    }
  });

  function checkColumnReferences(names: unknown[], path: string, code: string) {
    names.forEach((name, index) => {
      if (typeof name === "string" && !seenColumns.has(name)) {
        errors.push({ code, path: `${path}/${index}`, message: `引用的物理列 ${JSON.stringify(name)} 不在本资产中` });
      }
    });
  }

  const partitioning = document.partitioning;
  if (isObject(partitioning) && Array.isArray(partitioning.keys)) {
    checkColumnReferences(partitioning.keys, "/partitioning/keys", "CATALOG_MISSING_PARTITION_COLUMN");
  }

  if (Array.isArray(document.grain_columns)) {
    const seenGroups = new Set<string>();
    document.grain_columns.forEach((group, groupIndex) => {
      if (!Array.isArray(group)) {
        return;
      }
      checkColumnReferences(group, `/grain_columns/${groupIndex}`, "CATALOG_MISSING_GRAIN_COLUMN");

      const groupKey = JSON.stringify([...group].sort());
      if (seenGroups.has(groupKey)) {
        errors.push({
          code: "CATALOG_DUPLICATE_GRAIN_GROUP",
          path: `/grain_columns/${groupIndex}`,
          message: "粒度列组合与前面的组合重复",
        });
      }
      seenGroups.add(groupKey);
    });
  }

  for (const reference of collectAssetReferences(document)) {
    if (reference.assetId === id) {
      errors.push({
        code: "CATALOG_SELF_REFERENCE",
        path: reference.path,
        message: `引用不得指向资产自身 (${id})`,
        relatedId: id,
      });
      continue;
    }

    if (!options.documentsById.has(reference.assetId)) {
      errors.push({
        code: "CATALOG_MISSING_REFERENCE",
        path: reference.path,
        message: `引用目标 ${reference.assetId} 不在目录中`,
        relatedId: reference.assetId,
      });
    }
  }

  if (id) {
    const cycle = findLineageCycle(id, options.documentsById, document);
    if (cycle) {
      errors.push({
        code: "CATALOG_LINEAGE_CYCLE",
        path: cycle.path,
        message: `血缘引用成环：${cycle.ids.join(" → ")}`,
        relatedId: cycle.relatedId,
      });
    }
  }

  // Unresolved upstream declarations (locator form) are exempt from the
  // existence check by design — the schema guarantees exactly one of
  // asset_id/locator is present, so items without a locator are resolved
  // references already handled above. When a locator matches a cataloged
  // asset (including the document itself), the reference must migrate to
  // the asset_id form; a resolved target must never masquerade as
  // "not yet cataloged".
  const upstream = document.upstream;
  if (Array.isArray(upstream)) {
    upstream.forEach((item, index) => {
      if (!isObject(item)) {
        return;
      }
      const locator = asString(item.locator);
      if (locator && (locator === id || options.entriesById.has(locator))) {
        errors.push({
          code: "CATALOG_LOCATOR_RESOLVED",
          path: `/upstream/${index}/locator`,
          message: `上游 ${locator} 已在目录中建档,请改用 asset_id 形态引用`,
          relatedId: locator,
        });
      }
    });
  }

  columnsOf(document).forEach((column, index) => {
    const fieldId = asString(column.field_id);
    if (fieldId && !options.fieldIds.has(fieldId)) {
      errors.push({
        code: "CATALOG_MISSING_FIELD",
        path: `/columns/${index}/field_id`,
        message: `列绑定的字段 ${fieldId} 不在字段目录中或不可用`,
        relatedId: fieldId,
      });
    }
    const metricId = asString(column.metric_id);
    if (metricId && !options.metricIds.has(metricId)) {
      errors.push({
        code: "CATALOG_MISSING_METRIC",
        path: `/columns/${index}/metric_id`,
        message: `列绑定的指标 ${metricId} 不在指标目录中或不可用`,
        relatedId: metricId,
      });
    }
  });

  return errors;
}
