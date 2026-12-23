import { singleSubmission, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { type KnowledgeStore } from 'dsh-semantic-core';
import { candidateParameter, createProperties, newDefinition } from './proposal-input.ts';
import { evidenceParameter, proposalReceipt, verificationLines, proposalReceiptProperties, rationaleParameter, proposalToolError, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function metricProposalTool(store: KnowledgeStore, queries?: QueryEvidenceHost) {
  return defineTool({
    name: 'submit_metric_proposal',
    description: 'Propose an independent metric creation or update for review in the Semantic Workbench.',
    parameters: {
      operation: { type: 'string', required: true, enum: ['create', 'update'] },
      metric: {
        type: 'object', additionalProperties: true, description: 'For create, the complete metric definition.',
        properties: {
          ...createProperties,
          name: { type: 'string', required: true },
          type: { type: 'string', required: true, enum: ['atomic', 'derived', 'composite'] },
          parent_metric_ids: { type: 'array', items: { type: 'string' }, description: 'Derived only. Published parent IDs.' },
          where: {
            type: 'object', additionalProperties: false, description: 'Derived filter group. Preserve the preflight arrays, even for one item.',
            properties: {
              conjunction: { type: 'string', required: true, enum: ['AND', 'OR'] },
              conditions: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
            },
          },
        },
      },
      metric_id: { type: 'string', description: 'For update, the existing metric ID.' },
      proposal: {
        type: 'object', additionalProperties: true,
        description: 'For update, supply top-level changes only. Omit unchanged fields, use null to remove optional fields, and omit id.',
      },
      candidate_ref: candidateParameter,
      rationale: rationaleParameter,
      evidence: evidenceParameter,
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          metric_id: { type: 'string', required: true },
          ...proposalReceiptProperties,
        },
      },
      render: (_args, value) => [{
        type: 'text', text: [`Proposal ${value.id} for ${value.metric_id} · ${proposalBatchLabels[value.status]}`, ...verificationLines(value.verification), ...(value.diagnostics ?? []),
          ...warningLines(value.warnings)].join('\n'),
      }],
    },
    async execute(request, exec) {
      const { input, queryEvidence: resolve } = await singleSubmission(queries, exec, request);
      const { operation, metric, metric_id, proposal, rationale, evidence, ...extra } = input;
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error('submit_metric_proposal requires a DSH agent session');
      exec.signal.throwIfAborted();
      const metadata = { rationale, evidence, proposer: 'dsh-assistant', dshSessionId };
      const draft = operation === 'create' && metric !== undefined && metric_id === undefined && proposal === undefined
        ? { ...metadata, operation, metric: newDefinition(metric) }
        : operation === 'update' && metric === undefined && metric_id !== undefined && proposal !== undefined
          ? { ...metadata, operation, metricId: metric_id, proposal }
          : undefined;
      if (!draft) throw new ToolArgsError(['create requires metric only; update requires metric_id and proposal only']);
      try {
        const { record, diagnostics, warnings } = store.submitAssistantMetricProposal(draft, resolve);
        return { ...proposalReceipt(store, dshSessionId, record, diagnostics, warnings), metric_id: record.document.id };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  });
}
