import { singleSubmission, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { PROPOSAL_KEYS, type KnowledgeProposalKind, type KnowledgeStore } from 'dsh-semantic-core';
import { readParameter, candidateParameter, createProperties, definitionPayload, withProposalSchema } from './proposal-input.ts';
import { beforeParameter, evidenceParameter, bindingLines, changeMeta, proposalReceipt, verificationLines, proposalReceiptProperties, rationaleParameter, proposalToolError, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';
import { fieldVocabulary } from './field-metadata.ts';

const requiredId = { type: 'string', required: true } as const;
const metricParameter = {
  type: 'object', additionalProperties: true,
  properties: {
    ...createProperties,
    name: { type: 'string', required: true },
    type: { type: 'string', required: true, enum: ['atomic', 'derived', 'composite'] },
    parent_metric_ids: { type: 'array', items: { type: 'string' }, description: 'Derived only. Published parent names or IDs.' },
    where: {
      type: 'object', additionalProperties: false, description: 'Derived filter group. Keep arrays.',
      properties: {
        conjunction: { type: 'string', required: true, enum: ['AND', 'OR'] },
        conditions: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
      },
    },
  },
} as const;

export function knowledgeProposalTool(store: KnowledgeStore, kind: KnowledgeProposalKind | 'metric', queries?: QueryEvidenceHost) {
  const name = `submit_${kind}_proposal`;
  const documentId = `${kind}_id` as const;
  const receiptKey = kind === 'metric' ? 'metric_id' : 'document_id';
  const label = kind === 'field' ? 'logical field' : 'domain knowledge card';
  const proposalKeys = PROPOSAL_KEYS[kind];
  const documentParameter = kind === 'metric' ? metricParameter : {
    type: 'object', additionalProperties: true,
    description: kind === 'field'
      ? `For create, the complete ${label} definition. ${fieldVocabulary}`
      : `For create, the complete ${label} definition. Allowed keys: id, ${proposalKeys.join(', ')}.`,
    properties: createProperties,
  } as const;
  const idParameter = { type: 'string', description: kind === 'metric' ? 'For update, the existing metric name or ID.'
    : kind === 'field' ? 'Existing field name or ID.' : 'Domain knowledge card ID.' } as const;
  return withProposalSchema(defineTool({
    name,
    description: kind === 'metric' ? 'Metric: read_ref + proposal or candidate_ref. Add rationale and evidence.'
      : `Submit a ${label}: read_ref + proposal or candidate_ref. Add rationale and evidence.`,
    parameters: {
      operation: { type: 'string', enum: ['create', 'update'] },
      ...({ [kind]: documentParameter } as Partial<Record<typeof kind, typeof documentParameter>>),
      ...({ [documentId]: idParameter } as Partial<Record<typeof documentId, typeof idParameter>>),
      proposal: {
        type: 'object', additionalProperties: true,
        description: kind === 'metric' ? 'Top-level changes, null removes.'
          : `Top-level changes, null removes. Keys: ${proposalKeys.join(', ')}.`,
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
          id: requiredId,
          ...({ [receiptKey]: requiredId } as Partial<Record<typeof receiptKey, typeof requiredId>>),
          ...proposalReceiptProperties,
        },
      },
      presentationMeta: (_args, value) => ({
        changes: [changeMeta(value.id, { type: kind, id: value[receiptKey]! }, value.operation, value.verification)],
      }),
      render: (_args, value) => [{
        type: 'text', text: [`Proposal ${value.id} for ${value[receiptKey]!} · ${proposalBatchLabels[value.status]}`, ...bindingLines(value), ...verificationLines(value.verification), ...(value.diagnostics ?? []),
          ...warningLines(value.warnings)].join('\n'),
      }],
    },
    async execute(request, exec) {
      const { input, evidenceChecks, check } = await singleSubmission(queries, exec, request);
      const { operation, rationale, evidence, ...args } = input;
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error(`${name} requires a DSH agent session`);
      exec.signal.throwIfAborted();
      const metadata = { rationale, evidence, proposer: 'dsh-assistant', dshSessionId };
      const payload = definitionPayload(kind, operation, args);
      try {
        const result = kind === 'metric'
          ? store.submitAssistantMetricProposal(payload.operation === 'create'
            ? { ...metadata, operation: payload.operation, metric: payload.document }
            : { ...metadata, operation: payload.operation, metricId: payload.documentId, proposal: payload.proposal, before: payload.before },
          evidenceChecks, check)
          : store.submitAssistantKnowledgeProposal({ kind, ...metadata, ...payload }, evidenceChecks, check);
        const id = result.record.document.id;
        return { ...proposalReceipt(store, dshSessionId, rationale, result), [receiptKey]: id };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  }));
}
