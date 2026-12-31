import type { ChangeDocumentRef, ChangeDocumentType } from "../changes/types.ts";
import type { JsonObject } from "../document.ts";
import { directReferences, type DocumentReference, type KnowledgeTarget } from "./document-references.ts";
import { discoveryLimit, type knowledgeSummary } from "./knowledge-discovery.ts";
import { pageCursor } from "./open-changes.ts";
import type { CatalogEntry } from "./scan.ts";
import type { CatalogDiagnostic } from "./types.ts";

export interface KnowledgePageQuery {
  sessionId: string;
  limit?: number;
  cursor?: string;
}

export type Expansion = "references" | "referenced_by";
export type KnowledgeView = "summary" | "full";
export type ExpansionQuery = KnowledgePageQuery & { recursive?: boolean; view?: KnowledgeView | "ids" };
type Location = Omit<DocumentReference, "target">;
type Via = Location & ({ from: KnowledgeTarget } | { to: KnowledgeTarget });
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
    if (items.length <= 1) throw new RangeError("Knowledge receipt exceeds 64 KiB. Coverage is incomplete. Narrow the scope.");
    items.length = Math.floor(items.length / 2);
  }
}

type Definition = ({ status: "ok"; diagnostics?: readonly CatalogDiagnostic[] } &
  ({ document: JsonObject } | ReturnType<typeof knowledgeSummary>)) | { status: "not_found" } |
  { status: "error"; diagnostics: readonly CatalogDiagnostic[] };

export function boundedDefinition(result: Definition, remaining: number) {
  if (!("document" in result)) return { result, bytes: 0 };
  const { document, ...metadata } = result;
  const bytes = Buffer.byteLength(JSON.stringify(document));
  if (bytes <= remaining) return { result, bytes };
  // Only the body exceeds this budget. Diagnostics still belong to the receipt and cursor.
  return { result: { ...metadata, status: "too_large" as const }, bytes: 0 };
}

export function incomingReferences(kind: ChangeDocumentType, load: (source: ChangeDocumentType) => readonly CatalogEntry[]) {
  const incoming = new Map<string, (Location & { from: KnowledgeTarget })[]>();
  const sources: ChangeDocumentType[] = kind === "domain" ? ["domain"] : kind === "asset" ? ["asset"] : ["asset", "metric"];
  for (const source of sources) {
    for (const { id, document } of load(source)) {
      const from = { kind: source, id };
      for (const { target, ...location } of directReferences(source, document)) {
        const k = key(target.kind, target.id);
        const list = incoming.get(k);
        const edge = { from, ...location };
        if (list) list.push(edge);
        else incoming.set(k, [edge]);
      }
    }
  }
  return incoming;
}

export function expandedRows(kind: ChangeDocumentType, ids: readonly string[], { recursive, view }: Pick<ExpansionQuery, "recursive" | "view">,
  incoming: ReturnType<typeof incomingReferences> | undefined,
  lookup: (target: KnowledgeTarget) => { result: Definition; entry?: CatalogEntry }) {
  const targets = new Map<string, KnowledgeTarget & { via: Via[] }>();
  function add(node: KnowledgeTarget, via?: Via) {
    const k = key(node.kind, node.id);
    let target = targets.get(k);
    if (!target) {
      target = { ...node, via: [] };
      targets.set(k, target);
    }
    if (via && view !== "ids") target.via.push(via);
  }

  // Map iteration visits appended targets once. Later parents can still add
  // reference locations to a previously visited target, including a root.
  for (const id of ids) add({ kind, id });
  const rows = [];
  for (const target of targets.values()) {
    const { result: definition, entry } = lookup(target);
    const { result, bytes } = boundedDefinition(definition, discoveryLimit.documentBytes);
    const document = entry?.schemaValid ? entry.document : undefined;
    const node = { kind: target.kind, id: target.id };
    // Omit locations before budgeting the page. A single shared field can have thousands of bindings.
    const item = view === "ids"
      ? { ...node, status: result.status, ...("diagnostics" in result && result.diagnostics && { diagnostics: result.diagnostics }) }
      : { ...target, ...(target.kind === "asset" && document && { column_count: (document.columns as unknown[]).length }), ...result };
    rows.push({ item, bytes, unresolved: item.status !== "ok" || !!item.diagnostics?.length,
      revision: document });
    if (!recursive && rows.length > ids.length) continue;
    if (incoming) {
      // A missing target can still have known references in published documents.
      for (const { from, ...location } of incoming.get(key(node.kind, node.id)) ?? []) {
        add(from, { to: node, ...location });
      }
    } else if (document) {
      for (const { target: next, ...location } of directReferences(node.kind, document)) {
        add(next, { from: node, ...location });
      }
    }
  }
  return rows;
}
