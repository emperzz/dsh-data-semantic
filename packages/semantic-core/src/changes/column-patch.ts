import { isPlainObject } from "../document.ts";
import { isDeepStrictEqual } from "node:util";
import type { AssetColumnChange, ColumnConflict, ProposalMap, ScalarValue } from "./types.ts";

type ProjectionConflict = ColumnConflict & { path: string; patchIndex: number };

export function columnInputIssue({ path, name, property, patchIndex }: ProjectionConflict) {
  const at = `/column_patch/${patchIndex}`;
  return path === "/columns"
    ? { path: at + "/name", message: `目标列 ${name} 缺失或重复。请重读资产，确认列名唯一后再修改。` }
    : { path: at + "/before", message: `列 ${name} 的 ${property} 与原值不符。请重读资产并核对 before，属性缺省用 JSON null，字符串 "null" 仅表示文本。` };
}

export function projectAssetColumns(
  asset: ProposalMap, patch: readonly AssetColumnChange[],
): { candidate: ProposalMap; conflicts: ProjectionConflict[] } {
  const columns: unknown[] = Array.isArray(asset.columns) ? [...asset.columns] : [];
  const positions = positionsByName(columns);
  const conflicts: ProjectionConflict[] = [];
  for (const [patchIndex, change] of patch.entries()) {
    const { name, property, before, after } = change;
    const index = positions.get(name) ?? -1;
    const column = columns[index];
    const current = isPlainObject(column) && Object.hasOwn(column, property) ? column[property] as ScalarValue : null;
    if (!isPlainObject(column) || current !== before) {
      conflicts.push({ ...change, current, patchIndex, path: index < 0 ? "/columns" : `/columns/${index}/${property}` });
      continue;
    }
    const next = { ...column, [property]: after };
    if (after === null) delete next[property];
    columns[index] = next;
  }
  return { candidate: { ...asset, columns }, conflicts };
}

function positionsByName(columns: readonly unknown[]): Map<string, number> {
  const positions = new Map<string, number>();
  for (const [index, column] of columns.entries()) {
    if (isPlainObject(column) && typeof column.name === "string") {
      positions.set(column.name, positions.has(column.name) ? -1 : index);
    }
  }
  return positions;
}

function isColumnValue(value: unknown): boolean {
  return value === null || typeof value === "string" || typeof value === "boolean";
}

export function parseColumnPatch(patch: unknown): { changes: AssetColumnChange[] } | { path: string; message: string } {
  if (!Array.isArray(patch) || patch.length === 0) return { path: "/column_patch", message: "请传非空列补丁数组。" };
  for (const [i, entry] of patch.entries()) {
    const path = "/column_patch/" + i;
    const shape = { path, message: "每项只传 name、property、before 和 after。" };
    if (!isPlainObject(entry)) return shape;
    const { name, property, before, after } = entry;
    if (typeof name !== "string") return { path: path + "/name", message: "请填写已有列的精确列名。" };
    if (typeof property !== "string" || property === "name" || !/^[a-z][a-z0-9_]*$/.test(property)) {
      return { path: path + "/property", message: "请指定可修改的列属性，改列名需使用完整 proposal.columns。" };
    }
    if (!isColumnValue(before)) return { path: path + "/before", message: "请按原值填写字符串或布尔值，属性缺省用 JSON null。" };
    if (!isColumnValue(after)) return { path: path + "/after", message: "请给出修改后的字符串、布尔值或 JSON null。" };
    if (Object.keys(entry).length !== 4) return shape;
  }
  return { changes: patch };
}

/** Check persisted intent against the associated proposal, including raw scans. */
export function validColumnPatch(proposal: unknown, patch: unknown): boolean {
  if (!isPlainObject(proposal) || !Array.isArray(proposal.columns)) return false;
  const parsed = parseColumnPatch(patch);
  if (!("changes" in parsed)) return false;
  const columns: unknown[] = proposal.columns;
  const positions = positionsByName(columns);
  const targets = new Set<string>();
  return parsed.changes.every(({ name, property, before, after }) => {
    if (before === after) return false;
    const target = JSON.stringify([name, property]);
    const column = columns[positions.get(name) ?? -1];
    if (targets.has(target) || !isPlainObject(column) || !isDeepStrictEqual(column[property] ?? null, after)) {
      return false;
    }
    targets.add(target);
    return true;
  });
}
