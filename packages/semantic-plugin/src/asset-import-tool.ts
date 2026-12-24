import { singleSubmission, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { type KnowledgeStore } from 'dsh-semantic-core';
import { candidateParameter, importCandidate, importFields, importMetrics, withProposalSchema } from './proposal-input.ts';
import { assetReceiptSchema, evidenceParameter, changeMeta, proposalReceipt, verificationLines, rationaleParameter, proposalToolError, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function assetImportTool(store: KnowledgeStore, queries?: QueryEvidenceHost) {
  return withProposalSchema(defineTool({
    name: 'submit_asset_import',
    description: 'Preflight the new asset, fields and optional metrics together. Check warnings, IDs and bindings. Submit the whole candidate_ref without repeating members. For all existing bindings use submit_asset_creation.',
    parameters: {
      asset: { type: 'object', additionalProperties: true,
        description: 'Complete asset definition with columns bound through field_id or metric_id.' },
      fields: importFields,
      metrics: importMetrics,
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
        type: 'text', text: [`Asset import ${value.id} for ${value.asset_id} · ${proposalBatchLabels[value.status]}`, ...verificationLines(value.verification), ...(value.diagnostics ?? []),
          ...warningLines(value.warnings)].join('\n'),
      }],
    },
    async execute(request, exec) {
      const { input, queryEvidence: resolve } = await singleSubmission(queries, exec, request);
      const { asset, fields, metrics, rationale, evidence, ...extra } = input;
      if (!asset || !fields || !metrics) throw new ToolArgsError(['Use a joint candidate_ref or asset, fields and metrics']);
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error('submit_asset_import requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const { record, diagnostics, warnings } = store.submitAssistantAssetImport({
          ...importCandidate(asset, fields, metrics), rationale, evidence, dshSessionId,
        }, resolve);
        return { ...proposalReceipt(store, dshSessionId, record, diagnostics, warnings), asset_id: record.document.id };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  }));
}
