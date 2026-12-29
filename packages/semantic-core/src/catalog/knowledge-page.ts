import type { ChangeDocumentRef, ChangeDocumentType } from "../changes/types.ts";
import type { JsonObject } from "../document.ts";
import { collectMetricFieldReferences, collectMetricReferences, type MetricDocument } from "../metrics/metric.ts";
import { discoveryLimit } from "./knowledge-discovery.ts";
import { pageCursor } from "./open-changes.ts";
import type { CatalogEntry } from "./scan.ts";
import type { CatalogDiagnostic } from "./types.ts";

export interface KnowledgePageQuery {
  sessionId: string;
  limit?: number;
  cursor?: string;
}

export type Expansion = "bindings" | "dependencies";
type Target = { kind: ChangeDocumentType; id: string };
type Location = { asset_id: string; column: string } | { metric_id: string; path: string };
type Applying = { id: string; status: "applying"; matched_documents: ChangeDocumentRef[] };
type Row<T> = { item: T; bytes?: number; revision?: JsonObject; unresolved?: boolean };

function key(kind: ChangeDocumentType, id: string) {
  return kind + ":" + id;
}

export function knowledgePage<T extends { kind: ChangeDocumentType; id?: string }, S extends object>(
  scope: S, rows: Row<T>[], root: string, { sessionId, limit, cursor }: KnowledgePageQuery & { limit: number },
  hints: (targets: ChangeDocumentRef[]) => { applying_changes?: Applying[] },
) {
  const changes = hints(rows.flatMap(({ item: { kind, id } }) => id ? [{ type: kind, id }] : [])).applying_changes ?? [];
  const pending = new Set(changes.flatMap(change => change.matched_documents.map(ref => key(ref.type, ref.id))));
  const unresolved = rows.filter(row => row.unresolved || !row.item.id || pending.has(key(row.item.kind, row.item.id))).length;
  const total = rows.length;
  const { offset, token } = pageCursor(rows, [root, sessionId, scope, changes], cursor, row => row);
  const items: T[] = [];
  let remaining: number = discoveryLimit.documentBytes;
  for (const row of rows.slice(offset, offset + limit)) {
    const size = row.bytes ?? 0;
    if (size > remaining) break;
    remaining -= size;
    items.push(row.item);
  }

  // References, diagnostics and settlement hints also count toward the receipt.
  // Shorten the page, never an individual item's definition or references.
  for (;;) {
    const shown = new Set(items.flatMap(item => item.id ? [key(item.kind, item.id)] : []));
    const applying_changes = changes.flatMap(change => {
      const matched_documents = change.matched_documents.filter(ref => shown.has(key(ref.type, ref.id)));
      return matched_documents.length ? [{ ...change, matched_documents }] : [];
    });
    const end = offset + items.length;
    const page = { scope, total, unresolved, truncated: end < total, next_cursor: end < total ? token(end) : null,
      items, ...(applying_changes.length && { applying_changes }) };
    if (Buffer.byteLength(JSON.stringify(page)) <= 64 * 1024) return page;
    if (items.length <= 1) throw new RangeError("Knowledge receipt exceeds 64 KiB. Narrow the roots or read a single id without expand.");
    items.length = Math.floor(items.length / 2);
  }
}

type Definition = { status: "ok"; document: JsonObject; diagnostics?: readonly CatalogDiagnostic[] } | { status: "not_found" } |
  { status: "error"; diagnostics: readonly CatalogDiagnostic[] };

export function expandedRows(kind: "asset" | "metric", ids: readonly string[], expand: Expansion,
  lookup: (target: Target) => { result: Definition; entry?: CatalogEntry }) {
  const targets = new Map<string, Target & { via: Location[] }>();
  function add(kind: ChangeDocumentType, id: string, via?: Location) {
    const k = key(kind, id);
    let target = targets.get(k);
    if (!target) {
      target = { kind, id, via: [] };
      targets.set(k, target);
    }
    if (via) target.via.push(via);
  }

  // Map iteration visits appended targets once. Later parents can still add
  // reference locations to a previously visited target, including a root.
  for (const id of ids) add(kind, id);
  const rows = [];
  for (const target of targets.values()) {
    const { result, entry } = lookup(target);
    const bytes = result.status === "ok" ? Buffer.byteLength(JSON.stringify(result.document)) : 0;
    const tooLarge = bytes > discoveryLimit.documentBytes;
    const document = entry?.schemaValid ? entry.document : undefined;
    const columns = target.kind === "asset" && document
      ? document.columns as { name: string; field_id?: string; metric_id?: string }[] : undefined;
    const item = { ...target, ...(columns && { column_count: columns.length }),
      ...(tooLarge ? { status: "too_large" as const } : result) };
    rows.push({ item, bytes: tooLarge ? 0 : bytes, unresolved: item.status !== "ok" || !!item.diagnostics?.length,
      revision: document });
    if (!document) continue;
    if (columns) {
      for (const column of columns) {
        const via = { asset_id: target.id, column: column.name };
        if (column.field_id) add("field", column.field_id, via);
        if (column.metric_id) add("metric", column.metric_id, via);
      }
    } else if (target.kind === "metric" && expand === "dependencies") {
      const metric = document as unknown as MetricDocument;
      for (const { metricId, path } of collectMetricReferences(metric)) add("metric", metricId, { metric_id: target.id, path });
      for (const { fieldId, path } of collectMetricFieldReferences(metric)) add("field", fieldId, { metric_id: target.id, path });
    }
  }
  return rows;
}
