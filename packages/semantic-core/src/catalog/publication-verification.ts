import { isDeepStrictEqual } from "node:util";
import { isDeletionProposal, isMaintenanceRecord, maintenanceSnapshotMatches } from "../changes/document-maintenance.ts";
import { isLineageAttachment } from "../changes/lineage-attachment.ts";
import type { ChangeDocumentRef, ChangeDocumentType, ChangeRecord } from "../changes/types.ts";
import type { KnowledgeKind } from "../validation/candidate.ts";
import { changeTargets } from "./open-changes.ts";
import type { CatalogEntry } from "./scan.ts";
import type { CatalogCore } from "./store-core.ts";
import { asChange, assistant, knowledgeKinds, KnowledgeStorageError, proposalDiagnostics, withWriteLock } from "./store-shared.ts";
import type { CatalogDiagnostic } from "./types.ts";
import { inspectCatalog } from "./validate-catalog.ts";

export interface SubmissionExpectation {
  document?: ChangeDocumentRef;
  operation?: string;
  rationale: unknown;
  before?: unknown;
  evidence?: unknown;
  record?: ChangeRecord;
}

export interface SubmissionCheck {
  sessionId: string;
  expected: ReadonlyMap<string, SubmissionExpectation>;
}

interface Index {
  byId: Map<string, CatalogEntry[]>;
  diagnostics: CatalogDiagnostic[];
}

function failure(error: unknown) {
  const diagnostics = proposalDiagnostics(error);
  return { read: diagnostics[0]?.code === "KNOWLEDGE_NOT_FOUND" ? "not_found" : "error", diagnostics };
}

function laterThan(change: ChangeRecord, at: string, changeId: string) {
  const elapsed = Date.parse(change.apply?.at ?? change.created_at) - Date.parse(at);
  return elapsed > 0 || (elapsed === 0 && change.id > changeId);
}

function historyLink(updates: ChangeRecord[], at: string, approved: object, current: object) {
  let previous = approved;
  const later: string[] = [];
  for (const update of updates) {
    if (!update.apply || Date.parse(update.apply.at) <= Date.parse(at)) continue;
    if (!isDeepStrictEqual(update.apply.before, previous)) return;
    later.push(update.id);
    previous = update.apply.after;
  }
  if (later.length && isDeepStrictEqual(previous, current)) return later;
}

export function publicationSnapshot(core: CatalogCore) {
  // Release the managed writer lock before checking the immutable in-memory copy.
  const baseline = withWriteLock(core.root, () => core.proposalBaseline());
  const indexes = new Map<KnowledgeKind, Index>();
  const { diagnostics } = inspectCatalog(core.root, core.bundle, {
    baseline, discovery: "change", onScan: (kind, _, byId) => indexes.set(kind, { byId, diagnostics: [] }),
  });
  const shared = diagnostics.filter(d => d.kind === "catalog" || ("code" in d && d.code === "CATALOG_READ_DIRECTORY"));
  if (shared.length) throw new KnowledgeStorageError(shared);
  for (const kind of knowledgeKinds) {
    // Missing current files are member results, not failures to read the decision.
    indexes.get(kind)!.diagnostics = diagnostics.filter(d => d.kind === kind &&
      !("code" in d && d.code === "CHANGE_UNKNOWN_DOCUMENT"));
  }
  return indexes;
}

export function verifyPublications(core: CatalogCore, ids: readonly string[], submission: SubmissionCheck | undefined,
  lookup: (kind: KnowledgeKind, id: string, index: Index) => CatalogEntry, sessions?: ReadonlySet<string>) {
  let indexes: Map<KnowledgeKind, Index>;
  try {
    indexes = publicationSnapshot(core);
  } catch (error) {
    return { items: ids.map(id => ({ id, verified: false, ...failure(error) })), ...(sessions && { incomplete: true }) };
  }

  const changes = indexes.get("change")!;
  // Find accepted writes with missing receipts in the very same snapshot used for verification.
  const selected = sessions && new Set(ids);
  // Owner replacements retain the proposing session and origin; only the assistant's own records are its writes.
  const submitted = (record: ChangeRecord) => record.origin === "agent" && record.proposer === assistant &&
    !!record.dsh_session_id && !!sessions?.has(record.dsh_session_id);
  const key = ({ type, id }: ChangeDocumentRef) => type + ":" + id;
  const applying = new Map<string, string[]>();
  const boundaries = new Map<string, ChangeRecord[]>();
  const latest = new Map<string, ChangeRecord>();
  const updates = new Map<string, ChangeRecord[]>();
  const invalid = new Set(changes.diagnostics.flatMap(d =>
    "code" in d && d.code === "CHANGE_NOT_SETTLED" ? [] : [d.source]));
  for (const entries of changes.byId.values()) for (const entry of entries) {
    const record = asChange(entry);
    if (selected && entry.id && submitted(record)) selected.add(entry.id);
    // Damaged intents still prevent confirming a known target as settled.
    if (record.status === "applying" && record.document?.id) {
      for (const target of entry.schemaValid ? changeTargets(record) : [record.document]) {
        applying.set(key(target), [...(applying.get(key(target)) ?? []), record.id]);
      }
    }
    if (entries.length !== 1 || !entry.schemaValid || invalid.has(entry.source) || record.status !== "applied") continue;
    // A later creation (including an import member or rename destination) may
    // itself have gone missing. Its absence cannot confirm the old deletion.
    for (const target of changeTargets(record)) {
      const identity = key(target);
      const previous = latest.get(identity);
      if (!previous || laterThan(record, previous.apply?.at ?? previous.created_at, previous.id)) latest.set(identity, record);
    }
    if (record.operation === "delete" || isMaintenanceRecord(record)) {
      const from = key({ type: record.document.type, id: String(record.apply?.before?.id ?? record.document.id) });
      boundaries.set(from, [...(boundaries.get(from) ?? []), record]);
    } else if (record.operation === "update" && record.apply?.before && !isLineageAttachment(record)) {
      const id = key(record.document);
      const list = updates.get(id) ?? [];
      list.push(record);
      updates.set(id, list);
    }
  }
  for (const list of updates.values()) list.sort((a, b) => Date.parse(a.apply!.at) - Date.parse(b.apply!.at));

  function compare(type: ChangeDocumentType, approved: { id?: unknown }, at: string, changeId: string, deletion = false) {
    const id = String(approved.id);
    const target = key({ type, id });
    const unsettled = applying.get(target);
    const member = { type, id, ...(unsettled && { applying: unsettled }) };
    const last = latest.get(target);
    if (deletion && last && laterThan(last, at, changeId)) {
      return { ...member, comparison: "identity_changed", detail_required: true, later: [last.id] };
    }
    const moved = boundaries.get(target)?.filter(change => laterThan(change, at, changeId));
    if (moved?.length) return { ...member, comparison: "identity_changed", detail_required: true,
      later: moved.map(change => change.id) };
    try {
      const { document } = lookup(type, id, indexes.get(type)!);
      if (deletion) return { ...member, comparison: "identity_changed", detail_required: true };
      if (isDeepStrictEqual(document, approved)) return { ...member, comparison: "match" };
      const later = historyLink(updates.get(target) ?? [], at, approved, document);
      return { ...member, comparison: "different", ...(later && { later }) };
    } catch (error) {
      const { read, diagnostics } = failure(error);
      if (deletion && read === "not_found") return { ...member, comparison: "deleted" };
      return { ...member, comparison: read, diagnostics };
    }
  }

  function check(id: string) {
    const record = asChange(lookup("change", id, changes));
    const { status, document, operation, dsh_session_id, rationale, evidence, review, apply, superseded_by } = record;
    const summary = { id, read: "ok", status, document, operation, verified: false,
      ...(sessions && { targets: changeTargets(record), submitted: submitted(record) }),
      ...(dsh_session_id && { dsh_session_id }), ...(superseded_by && { superseded_by }),
      ...(review && { review }), ...(rationale && { rationale }), ...(evidence && { evidence }) };
    const mismatch = () => ({ ...summary, read: "receipt_mismatch",
      diagnostics: [{ code: "RECEIPT_MISMATCH", message: "持久化变更与提交回执不符。" }] });
    const deletion = isDeletionProposal(record);
    if (!deletion && (isMaintenanceRecord(record) || isLineageAttachment(record) || operation === "delete")) {
      return { ...(submission ? mismatch() : summary), detail_required: true };
    }
    if (status !== "applied" && status !== "applying") return submission ? mismatch() : summary;
    if (!apply || (deletion ? !isMaintenanceRecord(record) || !maintenanceSnapshotMatches(record) : apply.after.id !== document.id) ||
        (record.origin === "agent" &&
        (!review || review.at !== apply.at || review.outcome === "rejected" || (review.automatic && !review.policy)))) {
      return { ...summary, detail_required: true, diagnostics: [{ code: "INVALID_DECISION", message: "无法确认批准决定与快照。" }] };
    }
    const approved = deletion ? [compare(document.type, apply.before!, apply.at, id, true)] : [
      compare(document.type, apply.after, apply.at, id),
      ...(apply.fields_after ?? []).map(field => compare("field", field, apply.at, id)),
      ...(apply.metrics_after ?? []).map(metric => compare("metric", metric, apply.at, id)),
    ];
    const verified = status === "applied" && approved.every(item =>
      item.comparison === (deletion ? "deleted" : "match") && !item.applying);
    if (submission) {
      const expected = submission.expected.get(id);
      if (dsh_session_id !== submission.sessionId || !expected || !isDeepStrictEqual(document, expected.document) ||
          operation !== expected.operation || rationale !== expected.rationale || status !== "applied" || !review?.automatic ||
          (deletion && (!isDeepStrictEqual(apply.before, expected.before) ||
            !isDeepStrictEqual(evidence?.map(({ query, ...input }) => input), expected.evidence))) ||
          (expected.record && !isDeepStrictEqual(record, expected.record))) {
        return { ...mismatch(), approved };
      }
      // No repeated rationale, evidence or policy metadata on the normal submission path.
      return { id, read: "ok", status, automatic: true, approved, verified };
    }
    return { ...summary, approved, verified };
  }

  const items = (selected ? [...selected] : ids).map(id => {
    try { return check(id); }
    catch (error) { return { id, verified: false, ...failure(error) }; }
  });
  return { items, ...(sessions && { incomplete: invalid.size > 0 }) };
}
