import { queryEvidence, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { type KnowledgeStore } from 'dsh-semantic-core';
import { importCandidate, importFields, importMetrics, withFieldEnumSchema } from './proposal-input.ts';
import { evidenceParameter, proposalReceipt, verificationLines, proposalReceiptProperties, rationaleParameter, proposalToolError, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function assetImportTool(store: KnowledgeStore, queries?: QueryEvidenceHost) {
  return withFieldEnumSchema(defineTool({
    name: 'submit_asset_import',
    description: 'Submit one new asset with its new fields and optional new metrics. Reuse asset, fields and metrics from the successful joint preflight candidate with real IDs, never @labels. Add rationale and available evidence. References are rechecked. For all existing bindings use submit_asset_creation.',
    parameters: {
      asset: { type: 'object', required: true, additionalProperties: true,
        description: 'Complete asset definition with columns bound through field_id or metric_id.' },
      fields: { ...importFields, required: true },
      metrics: { ...importMetrics, required: true },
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
        type: 'text', text: [`Asset import ${value.id} for ${value.asset_id} · ${proposalBatchLabels[value.status]}`, ...verificationLines(value.verification), ...(value.diagnostics ?? []),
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
        const resolve = await queryEvidence(queries, exec, [{ evidence }]);
        exec.signal.throwIfAborted();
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
