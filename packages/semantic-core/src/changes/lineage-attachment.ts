import { isDeepStrictEqual } from "node:util";
import type { CatalogDiagnostic } from "../catalog/types.ts";
import { isPlainObject, type JsonObject } from "../document.ts";
import { locatorPaths } from "./document-maintenance.ts";
import type { ChangeRecord } from "./types.ts";

export interface LineageSelection {
  id: string;
  path: string;
  revision: string;
}

export interface LineageRequest {
  id: string;
  upstreamId: string;
  upstreamRevision: string;
  selected: LineageSelection[];
}

interface LineageLocation extends Omit<LineageSelection, "revision"> {
  file: string;
  locator: string;
  upstreamId: string;
}

export interface LineageCandidates {
  id: string;
  upstreamRevision: string;
  members: (LineageLocation & { revision?: string; name?: string; problem?: string })[];
}

export interface LineageSnapshot extends LineageSelection {
  file: string;
  digest: string;
  before: JsonObject;
  after: JsonObject;
}

export interface LineageIntent {
  upstream_file: string;
  upstream_revision: string;
  upstream_digest: string;
  members: LineageSnapshot[];
}

export interface LineageRecord extends ChangeRecord {
  workflow: "lineage-attachment";
  document: { type: "asset"; id: string };
  operation: "update";
  origin: "human";
  status: "applying" | "applied";
  lineage_attachment: LineageIntent;
}

export interface LineagePreview {
  members: (LineageLocation & { status: "pending" | "published" | "conflict" | "applied" })[];
  diagnostics: CatalogDiagnostic[];
}

export interface LineageDetail extends LineagePreview {
  record: LineageRecord;
}

const revision = /^[a-f0-9]{64}$/u;
const pathPattern = /^\/upstream\/(0|[1-9][0-9]*)\/locator$/u;
const changeId = /^[0-9A-HJKMNP-TV-Z]{26}$/u;

export function isLineageAttachment(record: ChangeRecord): record is LineageRecord {
  return record.workflow === "lineage-attachment";
}

export function isLineageRequest(value: unknown): value is LineageRequest {
  if (!isPlainObject(value)) return false;
  const { id, upstreamId, upstreamRevision, selected } = value;
  return typeof id === "string" && changeId.test(id) && typeof upstreamId === "string" && Boolean(upstreamId.trim()) &&
    typeof upstreamRevision === "string" && revision.test(upstreamRevision) &&
    Array.isArray(selected) && selected.length > 0 && selected.every((item: unknown) => isPlainObject(item) &&
      typeof item.id === "string" && Boolean(item.id.trim()) && typeof item.path === "string" && pathPattern.test(item.path) &&
      typeof item.revision === "string" && revision.test(item.revision)) &&
    new Set(selected.map((item: LineageSelection) => item.id)).size === selected.length;
}

export function projectLineageMember(before: JsonObject, upstreamId: string, path: string): JsonObject | undefined {
  const paths = locatorPaths(before, upstreamId);
  if (before.id === upstreamId || paths.length !== 1 || paths[0] !== path || !Array.isArray(before.upstream) ||
      before.upstream.some((item: unknown) => isPlainObject(item) && item.asset_id === upstreamId)) return undefined;
  const index = Number(pathPattern.exec(path)?.[1]);
  const upstream = before.upstream.map((item: JsonObject, position: number) => {
    if (position !== index) return item;
    const { locator: _, ...attributes } = item;
    return { asset_id: upstreamId, ...attributes };
  });
  return { ...before, upstream };
}

export function lineageMemberMatches(member: LineageSnapshot, upstreamId: string): boolean {
  return member.id === member.before.id && isDeepStrictEqual(projectLineageMember(member.before, upstreamId, member.path), member.after);
}

export function firstDifferentPath(before: unknown, current: unknown): string {
  if (isDeepStrictEqual(before, current)) return "";
  if ((Array.isArray(before) && Array.isArray(current)) || (isPlainObject(before) && isPlainObject(current))) {
    const left = before as JsonObject;
    const right = current as JsonObject;
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (!isDeepStrictEqual(left[key], right[key])) {
        return "/" + key.replaceAll("~", "~0").replaceAll("/", "~1") + firstDifferentPath(left[key], right[key]);
      }
    }
  }
  return "";
}
