import { submissionReferences, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { type KnowledgeStore } from 'dsh-semantic-core';
import { batchTarget } from '../../semantic-core/src/catalog/store-batch.ts';
import { normalizeAliases, prepareEntry, withProposalSchema } from './proposal-input.ts';
import { boundedChecks, proposalReceiptProperties, verificationLines, proposalToolError, proposalWarnings, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function proposalBatchTool(store: KnowledgeStore, queries?: QueryEvidenceHost) {
  return withProposalSchema(defineTool({
    name: 'submit_proposal_batch',
    description: 'Submit independent proposals. Check each changeId and verification. Verified automatic publications need no additional read. Retry recoverable failures with the original key and identical entries. For corrections use a new batch key and only the remaining items.',
    parameters: {
      batch_key: { type: 'string', required: true, description: 'Stable batch key scoped to this session.' },
      entries: {
        type: 'array', required: true,
        description: '1–50 independent entries. Each needs key, non-blank rationale and any available evidence. For each query_log use {source:"query_log",query_ref,detail} from one success, omit locator. Simple counts are attached automatically. Prefer {key,candidate_ref,rationale,evidence} from a successful entries preflight, matching key exactly. Omit kind, operation and content in this form. Direct: kind + operation + full document with id for create, or target *_id + proposal or asset column_patch for update.',
        items: {
          type: 'object', additionalProperties: true,
          properties: { key: { type: 'string', required: true, description: 'Unique stable item key within the batch.' } },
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
      render: (_args, batch) => [{
        type: 'text',
        text: [
          `批量提案 ${batch.requestId} · ${Object.entries(batch.counts).map(([status, count]) =>
            `${proposalBatchLabels[status as keyof typeof proposalBatchLabels]} ${count} 条`).join(' / ')}`,
          ...batch.items.map((item) => [
            `• ${item.key}`, item.document?.id, proposalBatchLabels[item.status as keyof typeof proposalBatchLabels], item.changeId,
            ...item.diagnostics.map(({ code, path, message }) => [code, path, message].filter(Boolean).join(' ')),
            ...warningLines(item.warnings), ...verificationLines(item.verification),
            item.retryable ? '可重试' : undefined,
          ].filter(Boolean).join(' · ')),
          ...(batch.counts.failed ? ['修正内容后仅提交仍需处理的条目，使用新批次键。'] : []),
          `在「语义工作台 → 变更 → 批量提案」查看批次 ${batch.id}。verified=true 无需重复读取，其他项按变更 ID 核实。`,
        ].join('\n'),
      }],
    },
    async execute({ batch_key, entries, ...extra }, exec) {
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const session = exec.agent?.session.id;
      if (!session) throw new Error('submit_proposal_batch requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const { queryEvidence, candidate } = await submissionReferences(queries, exec, entries);
        exec.signal.throwIfAborted();
        const inputs = new Map(entries.map(entry => [entry.key, entry]));
        const targets = new Map<string, ReturnType<typeof batchTarget>>();
        const expand = (entry: Record<string, unknown>) => {
          const resolved = candidate(entry);
          targets.set(entry.key as string, batchTarget(resolved));
          return resolved;
        };
        const batch = store.submitProposalBatch(session, batch_key,
          entries.map(entry => entry.candidate_ref === undefined ? prepareEntry(entry, normalizeAliases) : entry), queryEvidence, expand);
        const expected = new Map<string, ReturnType<typeof batchTarget>>();
        for (const { status, changeId, key } of batch.items) {
          if (status === 'automatic-applied' && changeId) {
            const input = inputs.get(key)!;
            // Replays skip acceptance. A lost event must not manufacture a verified target.
            if (input.candidate_ref !== undefined && !targets.has(key)) {
              try { expand(input); } catch { /* keep the original decision, mark unverified */ }
            }
            expected.set(changeId, expected.has(changeId) ? {} : targets.get(key) ?? batchTarget(input));
          }
        }
        if (!expected.size) return batch;
        const checks = boundedChecks(store.verifyKnowledgeChanges([...expected.keys()], { sessionId: session, expected }));
        const byId = new Map(checks.map(item => [item.id, item]));
        return { ...batch, items: batch.items.map(item => {
          const verification = item.changeId && byId.get(item.changeId);
          return verification ? { ...item, verification } : item;
        }) };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  }));
}
