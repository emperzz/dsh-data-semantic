import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { type KnowledgeStore } from 'dsh-semantic-core';
import { evidenceParameter, proposalReceipt, proposalReceiptProperties, rationaleParameter, proposalToolError, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function assetImportTool(store: KnowledgeStore) {
  const version = (value: string) => ({ schema_version: { type: 'string', required: true, const: value } } as const);
  return defineTool({
    name: 'submit_asset_import',
    description: 'Submit a new asset with at least one new field and optional new metrics as one proposal for review. Use submit_asset_creation when all bindings already exist. Only supply new definitions used by this asset or its new metrics. The catalog resolves existing references and records their fingerprints.',
    parameters: {
      asset: { type: 'object', required: true, additionalProperties: true,
        properties: version('4.1'),
        description: 'Complete 4.1 asset definition with columns bound through field_id or metric_id.' },
      fields: { type: 'array', required: true,
        description: 'Complete 4.1 definitions of at least one new field.',
        items: { type: 'object', additionalProperties: true, properties: version('4.1') } },
      metrics: { type: 'array', required: true,
        description: 'Complete 3.0 definitions of the new metrics. Use [] for a field-only import.',
        items: { type: 'object', additionalProperties: true, properties: version('3.0') } },
      rationale: rationaleParameter,
      evidence: evidenceParameter,
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          asset_id: { type: 'string', required: true },
          ...proposalReceiptProperties,
        },
      },
      render: (_args, value) => [{
        type: 'text', text: [`Asset import ${value.id} for ${value.asset_id} · ${proposalBatchLabels[value.status]}`, ...(value.diagnostics ?? []),
          ...warningLines(value.warnings)].join('\n'),
      }],
    },
    async execute({ asset, fields, metrics, rationale, evidence, ...extra }, exec) {
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error('submit_asset_import requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const { record, diagnostics, warnings } = store.submitAssistantAssetImport({ asset, fields, metrics, rationale, evidence, dshSessionId });
        return { ...proposalReceipt(record, diagnostics, warnings), asset_id: record.document.id };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  });
}
