import { singleSubmission, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { type KnowledgeStore } from 'dsh-semantic-core';
import { readParameter, candidateParameter, createProperties, definitionPayload, withProposalSchema } from './proposal-input.ts';
import { beforeParameter, evidenceParameter, bindingLines, changeMeta, proposalReceipt, verificationLines, proposalReceiptProperties, rationaleParameter, proposalToolError, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function metricProposalTool(store: KnowledgeStore, queries?: QueryEvidenceHost) {
  return withProposalSchema(defineTool({
    name: 'submit_metric_proposal',
    description: 'Submit a metric. Choose {read_ref,proposal} or {candidate_ref} plus rationale and evidence. Other keys only without refs.',
    parameters: {
      operation: { type: 'string', enum: ['create', 'update'] },
      metric: {
        type: 'object', additionalProperties: true, description: 'For create, the complete metric definition.',
        properties: {
          ...createProperties,
          name: { type: 'string', required: true },
          type: { type: 'string', required: true, enum: ['atomic', 'derived', 'composite'] },
          parent_metric_ids: { type: 'array', items: { type: 'string' }, description: 'Derived only. Published parent names or IDs.' },
          where: {
            type: 'object', additionalProperties: false, description: 'Derived filter group. Preserve the preflight arrays, even for one item.',
            properties: {
              conjunction: { type: 'string', required: true, enum: ['AND', 'OR'] },
              conditions: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
            },
          },
        },
      },
      metric_id: { type: 'string', description: 'For update, the existing metric name or ID.' },
      proposal: {
        type: 'object', additionalProperties: true,
        description: 'Top-level changes, null removes.',
      },
      before: beforeParameter,
      candidate_ref: candidateParameter, read_ref: readParameter,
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
      presentationMeta: (_args, value) => ({
        changes: [changeMeta(value.id, { type: 'metric', id: value.metric_id }, value.operation, value.verification)],
      }),
      render: (_args, value) => [{
        type: 'text', text: [`Proposal ${value.id} for ${value.metric_id} · ${proposalBatchLabels[value.status]}`, ...bindingLines(value), ...verificationLines(value.verification), ...(value.diagnostics ?? []),
          ...warningLines(value.warnings)].join('\n'),
      }],
    },
    async execute(request, exec) {
      const { input, queryEvidence: resolve, check } = await singleSubmission(queries, exec, request);
      const { operation, rationale, evidence, ...args } = input;
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error('submit_metric_proposal requires a DSH agent session');
      exec.signal.throwIfAborted();
      const metadata = { rationale, evidence, proposer: 'dsh-assistant', dshSessionId };
      const payload = definitionPayload('metric', operation, args);
      const draft = payload.operation === 'create'
        ? { ...metadata, operation: payload.operation, metric: payload.document }
        : { ...metadata, operation: payload.operation, metricId: payload.documentId, proposal: payload.proposal, before: payload.before };
      try {
        const { record, diagnostics, warnings, bindings } = store.submitAssistantMetricProposal(draft, resolve, check);
        return { ...proposalReceipt(store, dshSessionId, record, diagnostics, warnings, bindings), metric_id: record.document.id };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  }));
}
