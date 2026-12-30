import type { ChangeRecord, KnowledgeStore } from 'dsh-semantic-core';
import { batchTarget, type BatchSubmission } from '../../semantic-core/src/catalog/store-batch.ts';
import type { SubmissionExpectation } from '../../semantic-core/src/catalog/publication-verification.ts';
import { restoreReferences } from '../../semantic-core/src/catalog/knowledge-references.ts';
import { normalizeAliases, prepareEntry } from './proposal-input.ts';
import { approvalConflict, boundedChecks, compactBatchDiagnostics } from './proposal-tool-parameters.ts';
import type { submissionReferences } from './query-evidence.ts';

export type BatchChecks = Pick<Awaited<ReturnType<typeof submissionReferences>>, 'candidate' | 'authorize' | 'evidenceChecks'>
  & Pick<BatchSubmission, 'authorizeEntry'>;
export type BatchInput = {
  session: string; batchKey: string; entries: Record<string, unknown>[]; restricted: boolean;
};

export function executeBatch(store: KnowledgeStore, { session, batchKey, entries, restricted }: BatchInput,
  { candidate, authorize, authorizeEntry, evidenceChecks }: BatchChecks, checkCancelled: () => void) {
  checkCancelled();
  const keyed = entries.map(entry => {
    const ref = entry.candidate_ref ?? entry.read_ref;
    return entry.key === undefined && typeof ref === 'string' ? { ...entry, key: ref } : entry;
  });
  const inputs = new Map(keyed.map(entry => [entry.key, entry]));
  const targets = new Map<string, ReturnType<typeof batchTarget>>();
  const before = new Map<string, unknown>();
  const expand = (entry: Record<string, unknown>) => {
    const resolved = candidate(entry);
    const target = batchTarget(resolved.input);
    if (target.operation === 'delete') before.set(entry.key as string, restoreReferences(resolved.input, []).before);
    if (resolved.read && target.document) target.document.id = resolved.read[0].id;
    targets.set(entry.key as string, target);
    return resolved;
  };
  const approvals = new Map<string, ChangeRecord>();
  const batch = store.submitProposalBatch(session, batchKey,
    keyed.map(entry => entry.candidate_ref === undefined && entry.read_ref === undefined ? prepareEntry(entry, normalizeAliases) : entry), evidenceChecks, expand,
    { authorize, authorizeEntry, restricted, approvals, checkCancelled });
  const expected = new Map<string, SubmissionExpectation>();
  const seen = new Set<string>();
  const mismatched = new Set<string>();
  for (const { status, changeId, key, document, operation, bindings } of batch.items) {
    if (!changeId) continue;
    const input = inputs.get(key)!;
    // Replays skip acceptance. A missing event is not proof of a conflicting target.
    if ((input.candidate_ref !== undefined || input.read_ref !== undefined) && !targets.has(key)) {
      try { expand(input); } catch { /* no confirmed request target */ }
    }
    const target = targets.get(key) ?? batchTarget(bindings ? restoreReferences(input, bindings) : input);
    if (seen.has(changeId) || (target.document && (target.document.type !== document?.type ||
        target.document.id !== document.id || target.operation !== operation))) mismatched.add(changeId);
    seen.add(changeId);
    if (status === 'automatic-applied' && target.document) {
      expected.set(changeId, { ...target, rationale: input.rationale, before: before.get(key),
        evidence: input.evidence, record: approvals.get(changeId) });
    }
  }
  for (const id of mismatched) expected.delete(id);
  const checks = expected.size ? boundedChecks(store.verifyKnowledgeChanges([...expected.keys()], { sessionId: session, expected })) : [];
  const byId = new Map(checks.map(item => [item.id, item]));
  return { ...batch, items: compactBatchDiagnostics(batch.items).map(item => {
    const id = item.changeId;
    if (!id) return item;
    if (mismatched.has(id)) return { ...item, verification: { id, verified: false, read: 'receipt_mismatch',
      diagnostics: [{ code: 'RECEIPT_MISMATCH', message: '批次条目与变更 ID 或目标错配，请核对原请求和变更详情。' }] } };
    const verification = item.status === 'automatic-applied' && (approvalConflict(id, item.diagnostics) ?? byId.get(id) ??
      { id, verified: false, read: 'receipt_unavailable', detail_required: true });
    return verification ? { ...item, verification } : item;
  }) };
}
