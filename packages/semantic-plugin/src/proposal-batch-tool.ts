import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { type KnowledgeStore } from 'dsh-semantic-core';
import { normalizeAliases, prepareEntry } from './proposal-input.ts';
import { proposalToolError, proposalWarnings, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function proposalBatchTool(store: KnowledgeStore) {
  return defineTool({
    name: 'submit_proposal_batch',
    description: 'Submit independent proposals. Check each changeId. Retry recoverable failures with the original key and identical entries. For corrections use a new batch key and only the remaining items.',
    parameters: {
      batch_key: { type: 'string', required: true, description: 'Stable batch key scoped to this session.' },
      entries: {
        type: 'array', required: true,
        description: '1–50 independent entries. Each needs key, kind (asset, field, domain, metric), operation, non-blank rationale and any available evidence. For create, reuse the full preflight candidate with its id under its kind name. For update, give the target asset_id, field_id, domain_id or metric_id and proposal. For existing column attributes use asset_id and column_patch only.',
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
            ...warningLines(item.warnings),
            item.retryable ? '可重试' : undefined,
          ].filter(Boolean).join(' · ')),
          ...(batch.counts.failed ? ['修正内容后仅提交仍需处理的条目，使用新批次键。'] : []),
          `在「语义工作台 → 变更 → 批量提案」查看批次 ${batch.id}。回查变更请使用成功条目的变更 ID。`,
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
        return store.submitProposalBatch(session, batch_key, entries.map(entry => prepareEntry(entry, normalizeAliases)));
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  });
}
