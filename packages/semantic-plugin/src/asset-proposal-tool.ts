import { candidateParameter } from './proposal-input.ts';
import { singleSubmission, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { type KnowledgeStore } from 'dsh-semantic-core';
import { assetReceiptSchema, evidenceParameter, changeMeta, proposalReceipt, verificationLines, rationaleParameter, proposalToolError, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function assetProposalTool(store: KnowledgeStore, queries?: QueryEvidenceHost) {
  return defineTool({
    name: 'submit_asset_creation',
    description: 'For published dependencies, preflight the new asset, check warnings and bindings, then submit its candidate_ref.',
    parameters: {
      asset: {
        type: 'object', additionalProperties: true,
        description: 'The complete asset document, including known optional metadata and all columns.',
        properties: {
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
      candidate_ref: candidateParameter,
      rationale: rationaleParameter,
      evidence: evidenceParameter,
    },
    output: {
      schema: assetReceiptSchema,
      presentationMeta: (_args, value) => ({
        changes: [changeMeta(value.id, { type: 'asset', id: value.asset_id }, 'create', value.verification)],
      }),
      render: (_args, value) => [{
        type: 'text', text: [`Proposal ${value.id} for ${value.asset_id} · ${proposalBatchLabels[value.status]}`, ...verificationLines(value.verification), ...(value.diagnostics ?? []),
          ...warningLines(value.warnings)].join('\n'),
      }],
    },
    async execute(request, exec) {
      const { input, queryEvidence: resolve } = await singleSubmission(queries, exec, request);
      const { asset, rationale, evidence, ...extra } = input;
      if (!asset) throw new ToolArgsError(['Use an asset creation candidate_ref or asset']);
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error('submit_asset_creation requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const { record, diagnostics, warnings } = store.submitAssistantAssetCreation({ asset, rationale, evidence, dshSessionId }, resolve);
        return { ...proposalReceipt(store, dshSessionId, record, diagnostics, warnings), asset_id: record.document.id };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  });
}
