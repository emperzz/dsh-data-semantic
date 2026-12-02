import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { KnowledgeStorageError, type KnowledgeStore } from 'dsh-semantic-core';

export function assetProposalTool(store: KnowledgeStore) {
  return defineTool({
    name: 'submit_asset_creation',
    description: 'Submit a complete new data asset for human review in the Semantic Workbench. The asset is published only after approval.',
    parameters: {
      asset: {
        type: 'object', required: true, additionalProperties: true,
        description: 'The complete asset document, including known optional metadata and all columns.',
        properties: {
          schema_version: { type: 'string', required: true, const: '4.1' },
          id: { type: 'string', required: true, description: 'Use database.table_name when database is present, otherwise table_name.' },
          kind: { type: 'string', required: true, enum: ['table', 'view'] },
          database: { type: 'string', description: 'Database name, if known. For analytics.orders, use analytics here.' },
          table_name: { type: 'string', required: true },
          source_system: { type: 'string', required: true },
          columns: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: true,
              properties: {
                name: { type: 'string', required: true },
                data_type: { type: 'string', required: true },
                field_id: { type: 'string', description: 'Existing field ID. Use either field_id or metric_id.' },
                metric_id: { type: 'string', description: 'Existing metric ID. Use either field_id or metric_id.' },
              },
            },
          },
        },
      },
      rationale: { type: 'string', required: true, description: 'Why the asset should be registered.' },
      evidence: {
        type: 'array', description: 'Available evidence for this candidate. Omit if unavailable.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            source: {
              type: 'string', required: true,
              enum: ['ddl', 'documentation', 'data_owner', 'query_log', 'agent_inference', 'ticket', 'other'],
            },
            detail: { type: 'string', description: 'What the evidence supports.' },
            locator: { type: 'string', description: 'Where to find the evidence.' },
          },
        },
      },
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
        type: 'text', text: `Proposal ${value.id} for ${value.asset_id} is pending human review in 语义工作台.`,
      }],
    },
    async execute({ asset, rationale, evidence, ...extra }, exec) {
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error('submit_asset_creation requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const record = store.submitAssetCreation({ asset, rationale, evidence, proposer: 'dsh-assistant', dshSessionId });
        return { id: record.id, asset_id: record.document.id, status: 'pending' as const };
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        throw new Error(error.diagnostics.map((item) =>
          ['code' in item ? item.code : undefined, item.path, item.message].filter(Boolean).join(' ')).join('\n'));
      }
    },
  });
}
