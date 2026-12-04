import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { KnowledgeStorageError, type KnowledgeStore } from 'dsh-semantic-core';
import { proposalBatchLabels } from './review-api.ts';

export function proposalBatchTool(store: KnowledgeStore) {
  return defineTool({
    name: 'submit_proposal_batch',
    description: 'Submit independent proposals in one batch. Results report each item separately. Reuse the batch and item keys with identical input to retry recoverable failures.',
    parameters: {
      batch_key: { type: 'string', required: true, description: 'Stable batch key scoped to this session.' },
      entries: {
        type: 'array', required: true,
        description: '1–50 independent entries. Each entry needs key, kind (asset, field, domain, metric), operation (create or update), rationale and optional evidence. For create, include the full candidate under its kind name. For update, include the target asset_id, field_id, domain_id or metric_id and the top-level proposal patch. Asset updates may also include column_patch.',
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
                diagnostics: {
                  type: 'array', required: true,
                  items: { type: 'object', additionalProperties: false, properties: {
                    code: { type: 'string' }, path: { type: 'string' }, message: { type: 'string', required: true },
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
            item.retryable ? '可重试' : undefined,
          ].filter(Boolean).join(' · ')),
          `在「语义工作台 → 变更 → 批量提案」查看批次 ${batch.id}。`,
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
        return store.submitProposalBatch(session, batch_key, entries);
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        throw new Error(error.diagnostics.map((item) =>
          ['code' in item ? item.code : undefined, item.path, item.message].filter(Boolean).join(' ')).join('\n'));
      }
    },
  });
}
