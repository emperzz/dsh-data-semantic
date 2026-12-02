import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { KnowledgeStorageError, type KnowledgeStore } from 'dsh-semantic-core';
import { evidenceParameter, rationaleParameter } from './proposal-tool-parameters.ts';

export function assetUpdateTool(store: KnowledgeStore) {
  return defineTool({
    name: 'submit_asset_update',
    description: 'Propose changes to an existing asset for human review in the Semantic Workbench.',
    parameters: {
      asset_id: { type: 'string', required: true, description: 'The ID of an existing asset.' },
      proposal: {
        type: 'object', required: true, additionalProperties: true,
        description: 'Top-level editable dimensions only. Arrays replace the whole dimension. Use null to remove an optional dimension.',
      },
      rationale: rationaleParameter,
      evidence: evidenceParameter,
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          asset_id: { type: 'string', required: true },
          status: { type: 'string', required: true, const: 'pending' },
        },
      },
      render: (_args, value) => [{
        type: 'text', text: `Update proposal ${value.id} for ${value.asset_id} is pending human review in 语义工作台.`,
      }],
    },
    async execute({ asset_id, proposal, rationale, evidence, ...extra }, exec) {
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error('submit_asset_update requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const record = store.submitAssetUpdate({ assetId: asset_id, proposal, rationale, evidence, proposer: 'dsh-assistant', dshSessionId });
        return { id: record.id, asset_id: record.document.id, status: 'pending' as const };
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        throw new Error(error.diagnostics.map((item) =>
          ['code' in item ? item.code : undefined, item.path, item.message].filter(Boolean).join(' ')).join('\n'));
      }
    },
  });
}
