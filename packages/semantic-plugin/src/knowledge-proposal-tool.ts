import { singleSubmission, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { PROPOSAL_KEYS, type KnowledgeProposalKind, type KnowledgeStore } from 'dsh-semantic-core';
import { readParameter, candidateParameter, createProperties, definitionPayload, withProposalSchema } from './proposal-input.ts';
import { beforeParameter, evidenceParameter, bindingLines, changeMeta, proposalReceipt, verificationLines, proposalReceiptProperties, rationaleParameter, proposalToolError, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';
import { fieldVocabulary } from './field-metadata.ts';

export function knowledgeProposalTool(store: KnowledgeStore, kind: KnowledgeProposalKind, queries?: QueryEvidenceHost) {
  const name = `submit_${kind}_proposal`;
  const documentId = kind === 'field' ? 'field_id' : 'domain_id';
  const label = kind === 'field' ? 'logical field' : 'domain knowledge card';
  const proposalKeys = PROPOSAL_KEYS[kind];
  const documentParameter = {
    type: 'object', additionalProperties: true,
    description: kind === 'field'
      ? `For create, the complete ${label} definition. ${fieldVocabulary}`
      : `For create, the complete ${label} definition. Allowed keys: id, ${proposalKeys.join(', ')}.`,
    properties: createProperties,
  } as const;
  const idParameter = { type: 'string', description: kind === 'field' ? 'Existing field name or ID.' : 'Domain knowledge card ID.' } as const;
  return withProposalSchema(defineTool({
    name,
    description: `Submit a ${label}. Choose {read_ref,proposal} or {candidate_ref} plus rationale and evidence. Other keys only without refs.`,
    parameters: {
      operation: { type: 'string', enum: ['create', 'update'] },
      ...({ [kind]: documentParameter } as Partial<Record<KnowledgeProposalKind, typeof documentParameter>>),
      ...({ [documentId]: idParameter } as Partial<Record<typeof documentId, typeof idParameter>>),
      proposal: {
        type: 'object', additionalProperties: true,
        description: `Top-level changes, null removes. Keys: ${proposalKeys.join(', ')}.`,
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
          document_id: { type: 'string', required: true },
          ...proposalReceiptProperties,
        },
      },
      presentationMeta: (_args, value) => ({
        changes: [changeMeta(value.id, { type: kind, id: value.document_id }, value.operation, value.verification)],
      }),
      render: (_args, value) => [{
        type: 'text', text: [`Proposal ${value.id} for ${value.document_id} · ${proposalBatchLabels[value.status]}`, ...bindingLines(value), ...verificationLines(value.verification), ...(value.diagnostics ?? []),
          ...warningLines(value.warnings)].join('\n'),
      }],
    },
    async execute(request, exec) {
      const { input, queryEvidence: resolve, check } = await singleSubmission(queries, exec, request);
      const { operation, rationale, evidence, ...args } = input;
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error(`${name} requires a DSH agent session`);
      exec.signal.throwIfAborted();
      const draft = { kind, rationale, evidence, proposer: 'dsh-assistant', dshSessionId, ...definitionPayload(kind, operation, args) };
      try {
        const { record, diagnostics, warnings, bindings } = store.submitAssistantKnowledgeProposal(draft, resolve, check);
        return { ...proposalReceipt(store, dshSessionId, record, diagnostics, warnings, bindings), document_id: record.document.id };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  }));
}
