import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { KnowledgeStorageError, type KnowledgeStore } from 'dsh-semantic-core';
import { evidenceParameter, rationaleParameter } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

const columnValue = { required: true, oneOf: [{ type: 'string' }, { type: 'boolean' }, { type: 'null' }] } as const;

export function assetUpdateTool(store: KnowledgeStore) {
  return defineTool({
    name: 'submit_asset_update',
    description: 'Submit changes to an existing asset for review in the Semantic Workbench. The owner policy determines whether a proposal can be automatically approved.',
    parameters: {
      asset_id: { type: 'string', required: true, description: 'The ID of an existing asset.' },
      proposal: {
        type: 'object', required: true, additionalProperties: true,
        description: 'Top-level editable dimensions only. Arrays replace the whole dimension. Use null to remove an optional dimension.',
      },
      rationale: rationaleParameter,
      evidence: evidenceParameter,
      column_patch: {
        type: 'array',
        description: 'Targeted attributes only. Supply proposal.columns with exactly these edits and keep column membership and order. Null represents an absent property.',
        items: { type: 'object', additionalProperties: false, properties: {
          name: { type: 'string', required: true }, property: { type: 'string', required: true },
          before: columnValue, after: columnValue,
        } },
      },
      request_id: { type: 'string', description: 'Stable request identifier to reuse only when retrying the same submission.' },
      replaces: { type: 'string', description: 'Explicit ID of a pending proposal from this session. Requires request_id.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          asset_id: { type: 'string', required: true },
          status: { type: 'string', required: true, enum: ['pending', 'applying', 'applied', 'rejected', 'withdrawn', 'superseded', 'automatic-applied'] },
          diagnostics: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{
        type: 'text', text: [`资产更新提案 ${value.id} · ${value.asset_id} · ${proposalBatchLabels[value.status]}`,
          ...(value.diagnostics ?? [])].join('\n'),
      }],
    },
    async execute({ asset_id, proposal, rationale, evidence, column_patch, request_id, replaces, ...extra }, exec) {
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error('submit_asset_update requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const { record, diagnostics } = store.submitAssistantAssetUpdate({ assetId: asset_id, proposal, rationale, evidence,
          columnPatch: column_patch, requestId: request_id, replaces, dshSessionId });
        return { id: record.id, asset_id: record.document.id,
          status: record.status === 'applied' && record.review?.automatic ? 'automatic-applied' as const : record.status,
          ...(diagnostics.length ? { diagnostics: diagnostics.map(({ code, path, message }) => [code, path, message].filter(Boolean).join(' ')) } : {}) };
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        throw new Error(error.diagnostics.map((item) =>
          ['code' in item ? item.code : undefined, item.path, item.message].filter(Boolean).join(' ')).join('\n'));
      }
    },
  });
}

export function withdrawAssetUpdateTool(store: KnowledgeStore) {
  return defineTool({
    name: 'withdraw_asset_update',
    description: 'Withdraw a pending asset update submitted by this DSH session.',
    parameters: {
      id: { type: 'string', required: true, description: 'ID of the pending asset update.' },
      note: { type: 'string', description: 'Optional reason for withdrawal.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { id: { type: 'string', required: true }, status: { type: 'string', required: true, const: 'withdrawn' } },
      },
      render: (_args, value) => [{ type: 'text', text: `Update proposal ${value.id} was withdrawn.` }],
    },
    async execute({ id, note, ...extra }, exec) {
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const sessionId = exec.agent?.session.id;
      if (!sessionId) throw new Error('withdraw_asset_update requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const record = store.withdrawAssetUpdate(id, { by: 'dsh-assistant', sessionId }, note);
        return { id: record.id, status: 'withdrawn' as const };
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        throw new Error(error.diagnostics.map((item) =>
          ['code' in item ? item.code : undefined, item.path, item.message].filter(Boolean).join(' ')).join('\n'));
      }
    },
  });
}
