import { singleSubmission, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { PROPOSAL_KEYS, type KnowledgeProposalKind, type KnowledgeStore } from 'dsh-semantic-core';
import { candidateParameter, createProperties, definitionPayload, withProposalSchema } from './proposal-input.ts';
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
    description: `Update a ${label} directly with operation=update, ${documentId} and proposal + before. Preflight creates and check warnings. If preflighted, use candidate_ref instead of content.`,
    parameters: {
      operation: { type: 'string', required: true, enum: ['create', 'update'] },
      ...({ [kind]: documentParameter } as Partial<Record<KnowledgeProposalKind, typeof documentParameter>>),
      ...({ [documentId]: idParameter } as Partial<Record<typeof documentId, typeof idParameter>>),
      proposal: {
        type: 'object', additionalProperties: true,
        description: `For update, supply top-level changes only. Use null to remove optional fields. Omit id. Allowed keys: ${proposalKeys.join(', ')}.`,
      },
      before: beforeParameter,
      candidate_ref: candidateParameter,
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
      presentationMeta: (args, value) => ({
        changes: [changeMeta(value.id, { type: kind, id: value.document_id }, args.operation, value.verification)],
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
