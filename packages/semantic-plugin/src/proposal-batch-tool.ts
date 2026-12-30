import { submissionReferences, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import type { ChangeRecord, KnowledgeStore } from 'dsh-semantic-core';
import { batchTarget } from '../../semantic-core/src/catalog/store-batch.ts';
import type { SubmissionExpectation } from '../../semantic-core/src/catalog/publication-verification.ts';
import { restoreReferences } from '../../semantic-core/src/catalog/knowledge-references.ts';
import { normalizeAliases, prepareEntry, withProposalSchema } from './proposal-input.ts';
import { approvalConflict, boundedChecks, bindingLines, changeMeta, compactBatchDiagnostics, proposalReceiptProperties, verificationLines, proposalToolError, proposalWarnings, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function proposalBatchTool(store: KnowledgeStore, queries?: QueryEvidenceHost) {
  return withProposalSchema(defineTool({
    name: 'submit_proposal_batch',
    description: 'Independent changes, published dependencies only. Verify each key before replay. New batch_key for corrections.',
    parameters: {
      batch_key: { type: 'string', required: true, description: 'Stable batch key scoped to this session.' },
      entries: {
        type: 'array', required: true,
        description: '1–50 independent items. Use candidate_ref, read_ref + one patch, or operation=delete + full read_ref + evidence for confirmed invalid knowledge. Copy read_ref verbatim. Stop if validity is unknown. No usage, missing samples and user guesses do not prove invalidity. No other operation, kind, target or before with refs. Same-session query_log: query_ref and detail only. SQL alone cannot prove policy.',
        items: {
          type: 'object', additionalProperties: true,
          properties: { key: { type: 'string', description: 'Unique key. Defaults to the reference.' } },
        },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          requestId: { type: 'string', required: true },
          sessionId: { type: 'string', required: true },
          createdAt: { type: 'string', required: true },
          counts: { type: 'object', required: true, additionalProperties: true },
          items: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                status: { type: 'string', required: true, enum: Object.keys(proposalBatchLabels) },
                changeId: { type: 'string' },
                document: { type: 'object', additionalProperties: false,
                  properties: { type: { type: 'string', required: true }, id: { type: 'string', required: true } } },
                operation: { type: 'string' },
                name: proposalReceiptProperties.name,
                bindings: proposalReceiptProperties.bindings,
                retryable: { type: 'boolean', required: true },
                warnings: proposalWarnings,
                verification: proposalReceiptProperties.verification,
                diagnostics: {
                  type: 'array', required: true,
                  items: { type: 'object', additionalProperties: false, properties: {
                    code: { type: 'string' }, path: { type: 'string' }, relatedId: { type: 'string' }, message: { type: 'string', required: true },
                  } },
                },
              },
            },
          },
        },
      },
      presentationMeta: (_args, { id, items }) => ({
        batch: id,
        changes: items.flatMap(({ changeId, key, document, operation, verification }) =>
          changeId && document && operation ? [{ key, ...changeMeta(changeId, document, operation, verification) }] : []),
        failed: items.filter(item => item.status === 'failed').length,
        unsubmitted: items.filter(item => item.status === 'unsubmitted').length,
      }),
      render: (_args, batch) => [{
        type: 'text',
        text: [
          `批量提案 ${batch.requestId} · ${Object.entries(batch.counts).map(([status, count]) =>
            `${proposalBatchLabels[status as keyof typeof proposalBatchLabels]} ${count} 条`).join(' / ')}`,
          ...batch.items.map((item) => [
            `• ${item.key}`, item.operation === 'delete' ? '删除' : undefined, item.document?.id,
            proposalBatchLabels[item.status as keyof typeof proposalBatchLabels], item.changeId,
            ...item.diagnostics.map(({ code, path, message }) => [code, path, message].filter(Boolean).join(' ')),
            ...bindingLines(item), ...warningLines(item.warnings), ...verificationLines(item.verification),
            item.retryable ? '可重试' : undefined,
          ].filter(Boolean).join(' · ')),
          ...(batch.counts.failed ? ['先核实受理情况。明确未受理的参数错误按路径修正，用新批次键只提交剩余项。可重试故障原样重放用原键和全部原条目。'] : []),
          `在「语义工作台 → 变更 → 批量提案」查看批次 ${batch.id}。verified=true 确认现状，删除项不可复用。其他已受理项按变更 ID 核实。`,
        ].join('\n'),
      }],
    },
    async execute({ batch_key, entries, ...extra }, exec) {
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map(key =>
        `/${key} 不适用于批量提交顶层。只传 batch_key 和 entries，单项参数放在各条目内。`));
      const session = exec.agent?.session.id;
      if (!session) throw new Error('submit_proposal_batch requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const { evidenceChecks, candidate, authorize } = await submissionReferences(queries, exec, entries);
        exec.signal.throwIfAborted();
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
        const batch = store.submitProposalBatch(session, batch_key,
          keyed.map(entry => entry.candidate_ref === undefined && entry.read_ref === undefined ? prepareEntry(entry, normalizeAliases) : entry), evidenceChecks, expand,
          { authorize, restricted: exec.agent?.session.header?.origin === 'subagent', approvals });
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
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  }));
}
