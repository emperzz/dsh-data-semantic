import { isPlainObject } from "../document.ts";
import { isDeepStrictEqual } from "node:util";
import type { AssetColumnChange, ColumnConflict, ProposalMap, ScalarValue } from "./types.ts";

export function projectAssetColumns(
  asset: ProposalMap, patch: readonly AssetColumnChange[],
): { candidate: ProposalMap; conflicts: (ColumnConflict & { path: string })[] } {
  const columns: unknown[] = Array.isArray(asset.columns) ? [...asset.columns] : [];
  const positions = positionsByName(columns);
  const conflicts: (ColumnConflict & { path: string })[] = [];
  for (const change of patch) {
    const { name, property, before, after } = change;
    const index = positions.get(name) ?? -1;
    const column = columns[index];
    const current = isPlainObject(column) && Object.hasOwn(column, property) ? column[property] as ScalarValue : null;
    if (!isPlainObject(column) || current !== before) {
      conflicts.push({ ...change, current, path: index < 0 ? "/columns" : `/columns/${index}/${property}` });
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

export function isColumnPatch(patch: unknown): patch is AssetColumnChange[] {
  if (!Array.isArray(patch) || patch.length === 0) return false;
  for (const entry of patch) {
    if (!isPlainObject(entry) || Object.keys(entry).length !== 4) return false;
    const { name, property, before, after } = entry;
    if (typeof name !== "string" || typeof property !== "string" ||
        property === "name" || !/^[a-z][a-z0-9_]*$/.test(property) ||
        !isColumnValue(before) || !isColumnValue(after)) return false;
  }
  return true;
}

/** Check persisted intent against the associated proposal, including raw scans. */
export function validColumnPatch(proposal: unknown, patch: unknown): boolean {
  if (!isPlainObject(proposal) || !Array.isArray(proposal.columns) || !isColumnPatch(patch)) return false;
  const columns: unknown[] = proposal.columns;
  const positions = positionsByName(columns);
  const targets = new Set<string>();
  return patch.every(({ name, property, before, after }) => {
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
