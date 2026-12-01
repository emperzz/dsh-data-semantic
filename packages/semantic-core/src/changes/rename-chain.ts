import type { ChangeDocumentRef, ChangeRecord } from "./types.ts";

/** A rename recorded by an applied update: `apply.before.id → apply.after.id`. */
export interface RenameEdge {
  type: ChangeDocumentRef["type"];
  from: string;
  to: string;
  at: string;
  recordId: string;
}

interface DocumentReference {
  id: string;
  document: ChangeDocumentRef;
  created_at: string;
}

interface EdgeKey {
  time: number;
  recordId: string;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Extract a non-empty `id` from a document-shaped value. */
export function documentIdOf(document: unknown): string {
  const id = asObject(document)?.id;
  return typeof id === "string" ? id : "";
}

function compareKeys(left: EdgeKey, right: EdgeKey): number {
  if (left.time !== right.time) {
    return left.time - right.time;
  }
  if (left.recordId === right.recordId) {
    return 0;
  }
  return left.recordId < right.recordId ? -1 : 1;
}

function keyOf(edge: RenameEdge): EdgeKey {
  return { time: Date.parse(edge.at), recordId: edge.recordId };
}

/**
 * Extract rename edges from applied update records. Only settled records
 * count: a pending proposal must never influence how history is resolved.
 */
export function collectRenameEdges(records: ChangeRecord[]): RenameEdge[] {
  const edges: RenameEdge[] = [];

  for (const record of records) {
    if (record.status !== "applied" || record.operation !== "update") {
      continue;
    }
    const apply = record.apply;
    if (!apply) {
      continue;
    }
    const from = documentIdOf(apply.before);
    const to = documentIdOf(apply.after);
    if (!from || !to || from === to) {
      continue;
    }
    const at = typeof apply.at === "string" && apply.at.length > 0
      ? apply.at
      : record.created_at;
    if (Number.isNaN(Date.parse(at))) {
      continue;
    }
    edges.push({ type: record.document.type, from, to, at, recordId: record.id });
  }

  return edges;
}

/**
 * Resolve an id to its current value by following rename edges in
 * chronological order. The reference record and each used edge form a
 * `(time, record id)` key; the next edge must have a strictly greater key, so
 * same-millisecond chains resolve by ULID order while the walk still
 * terminates on a finite log. A rename back to an earlier id keeps working.
 */
export function resolveDocumentId(
  edges: RenameEdge[],
  type: ChangeDocumentRef["type"],
  id: string,
  referencedAt: string,
  referenceId = "",
): string {
  let threshold: EdgeKey = {
    time: Date.parse(referencedAt),
    recordId: referenceId,
  };
  if (Number.isNaN(threshold.time)) {
    return id;
  }

  let current = id;
  for (;;) {
    const next = edges
      .filter(
        (edge) =>
          edge.type === type &&
          edge.from === current &&
          compareKeys(keyOf(edge), threshold) > 0,
      )
      .sort((left, right) => compareKeys(keyOf(left), keyOf(right)))[0];
    if (!next) {
      return current;
    }
    current = next.to;
    threshold = keyOf(next);
  }
}

/** Whether a record belongs to the history of `documentId` today. */
export function recordBelongsToDocument(
  edges: RenameEdge[],
  record: DocumentReference,
  documentId: string,
): boolean {
  return (
    resolveDocumentId(
      edges,
      record.document.type,
      record.document.id,
      record.created_at,
      record.id,
    ) === documentId
  );
}

/** Find the deletion that ended a document's historical lifecycle. */
export function findHistoryDeletion(
  edges: RenameEdge[],
  deletions: ChangeRecord[],
  record: ChangeRecord,
): ChangeRecord | undefined {
  if (
    record.operation === "delete" ||
    record.status === "pending" ||
    record.status === "applying"
  ) {
    return undefined;
  }
  const historicalKey = {
    time: Math.max(Date.parse(record.created_at), Date.parse(record.apply?.at ?? record.created_at)),
    recordId: record.id,
  };
  if (!Number.isFinite(historicalKey.time)) return undefined;
  return deletions.find((deletion) => {
    if (deletion.document.type !== record.document.type) return false;
    const deletionKey = { time: Date.parse(deletion.created_at), recordId: deletion.id };
    if (!(compareKeys(historicalKey, deletionKey) < 0)) return false;
    const earlierEdges = edges.filter((edge) => compareKeys(keyOf(edge), deletionKey) < 0);
    return recordBelongsToDocument(earlierEdges, record, deletion.document.id);
  });
}
