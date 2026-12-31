import { isAssetImport, type CatalogDiagnostic, type ChangeDocumentType, type ChangeEvidence,
  type ChangeRecord, type KnowledgeStore } from 'dsh-semantic-core';
import { changeCandidate } from '../../semantic-core/src/catalog/proposal-comparison.ts';
import { projectAssetColumns } from '../../semantic-core/src/changes/column-patch.ts';
import type { JsonObject } from '../../semantic-core/src/document.ts';
import { inlineChangeItems } from './change-verification.ts';
import { compareSnapshots } from './review-diff.ts';

// DSH requires lossless JSON. A missing side is distinct from a literal null.
function diff(before: JsonObject, after: JsonObject, type: ChangeDocumentType) {
  return compareSnapshots(before, after, type).map(change =>
    Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)));
}

function modifications(change: ChangeRecord) {
  const { document, apply, operation, proposal_base, lineage_attachment } = change;
  if (lineage_attachment) {
    return { members: lineage_attachment.members.map(({ id, before, after }) =>
      ({ type: 'asset', id, diff: diff(before, after, 'asset') })) };
  }
  const before = apply?.before ?? proposal_base;
  if (operation === 'delete') return { diff: [{ path: '', before }] };
  const after = changeCandidate(change)!;
  const changes = operation === 'create' ? [{ path: '', after }] : diff(before!, after, document.type);
  const joint = isAssetImport(change);
  const members = joint ? { fields: apply?.fields_after ?? change.import_fields,
    metrics: apply?.metrics_after ?? change.import_metrics } : undefined;
  const result = { diff: changes, ...(members && { members }) };
  if (!apply || change.review?.outcome !== 'approved_with_edits') return result;

  // A column proposal is reprojected onto the approval baseline. Concurrent edits
  // already present there belong to neither the proposal nor the reviewer's edits.
  const proposed = change.column_patch ? projectAssetColumns(before!, change.column_patch).candidate
    : changeCandidate({ ...change, apply: undefined })!;
  const memberEdits = [];
  if (joint && members) {
    for (const type of ['field', 'metric'] as const) {
      const final = new Map(members[`${type}s`].map(member => [member.id, member]));
      for (const original of change[`import_${type}s`]) {
        const id = original.id;
        const approved = final.get(id);
        if (!approved) memberEdits.push({ type, id, removed: true });
        else {
          const edits = diff({ ...original }, { ...approved }, type);
          if (edits.length) memberEdits.push({ type, id, diff: edits });
        }
      }
    }
  }
  return { ...result, approval_edits: { diff: diff(proposed, after, document.type),
    ...(memberEdits.length && { members: memberEdits }) } };
}

function evidenceSummary({ query, ...evidence }: ChangeEvidence) {
  if (!query) return evidence;
  const { database_id, snapshot_id, sql, max_rows, returned_rows, truncated } = query;
  return { ...evidence, query: { database_id, snapshot_id, sql, returned_rows, truncated,
    ...(max_rows !== undefined && { max_rows }),
    ...(truncated && { truncation_reason: query.truncation_reason }) } };
}

export function reviewReceipt(records: ReturnType<KnowledgeStore['reviewKnowledgeChanges']>,
  diagnostic: (issue: CatalogDiagnostic) => object) {
  const rows = records.map(({ id, read, change, diagnostics }) => {
    const issues = diagnostics.length ? { diagnostics: diagnostics.map(diagnostic) } : {};
    if (!change) return diagnostics.length ? [
      { id, read, detail_required: true, omitted: ['diagnostics'] },
      { id, read, ...issues },
    ] : [{ id, read }];
    const { status, origin, operation, document, review, rationale, evidence, superseded_by, withdrawal } = change;
    const base = { id, read, status, origin, operation,
      basis: change.lineage_attachment ? 'lineage_attachment' : change.apply ? 'apply' : 'proposal',
      ...(review && { review: { outcome: review.outcome, automatic: !!review.automatic } }),
      ...(status === 'applying' && { detail_required: true }) };
    const target = { ...base, document, ...issues, ...(superseded_by && { superseded_by }) };
    const changes = modifications(change);
    const details = { ...target, ...changes };
    const reasons = { ...details, ...(rationale && { rationale }), ...(review?.note && { review_note: review.note }),
      ...(withdrawal?.note && { withdrawal_note: withdrawal.note }) };
    return [
      { ...base, detail_required: true, omitted: ['document', 'details'] },
      { ...target, detail_required: true, omitted: [...Object.keys(changes), 'reasons_and_evidence'] },
      { ...details, detail_required: true, omitted: ['reasons_and_evidence'] },
      ...(evidence?.length ? [
        { ...reasons, detail_required: true, omitted: ['evidence'] },
        { ...reasons, evidence: evidence.map(evidenceSummary),
          ...(evidence.some(item => item.query) && { omitted: ['query_results'], detail_required: true }) },
      ] : [reasons]),
    ];
  });
  return { view: 'review' as const, items: inlineChangeItems(rows) };
}
