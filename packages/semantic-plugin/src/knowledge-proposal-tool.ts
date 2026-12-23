import { singleSubmission, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { PROPOSAL_KEYS, type KnowledgeProposalKind, type KnowledgeStore } from 'dsh-semantic-core';
import { candidateParameter, createProperties, newDefinition, normalizeFieldCodes, withProposalSchema } from './proposal-input.ts';
import { evidenceParameter, proposalReceipt, verificationLines, proposalReceiptProperties, rationaleParameter, proposalToolError, warningLines } from './proposal-tool-parameters.ts';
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
  const idParameter = { type: 'string', description: `For update, the existing ${label} ID.` } as const;
  const tool = defineTool({
    name,
    description: `Propose a ${label} creation or update for review in the Semantic Workbench.`,
    parameters: {
      operation: { type: 'string', required: true, enum: ['create', 'update'] },
      ...({ [kind]: documentParameter } as Partial<Record<KnowledgeProposalKind, typeof documentParameter>>),
      ...({ [documentId]: idParameter } as Partial<Record<typeof documentId, typeof idParameter>>),
      proposal: {
        type: 'object', additionalProperties: true,
        description: `For update, supply top-level changes only. Use null to remove optional fields. Omit id. Allowed keys: ${proposalKeys.join(', ')}.`,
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
          document_id: { type: 'string', required: true },
          ...proposalReceiptProperties,
        },
      },
      render: (_args, value) => [{
        type: 'text', text: [`Proposal ${value.id} for ${value.document_id} · ${proposalBatchLabels[value.status]}`, ...verificationLines(value.verification), ...(value.diagnostics ?? []),
          ...warningLines(value.warnings)].join('\n'),
      }],
    },
    async execute(request, exec) {
      const { input, queryEvidence: resolve } = await singleSubmission(queries, exec, request);
      const { operation, proposal, rationale, evidence, ...args } = input;
      const unexpected = Object.keys(args).filter((key) => key !== kind && key !== documentId);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error(`${name} requires a DSH agent session`);
      exec.signal.throwIfAborted();
      const document = args[kind];
      const target = args[documentId];
      const metadata = { kind, rationale, evidence, proposer: 'dsh-assistant', dshSessionId };
      const draft = operation === 'create' && document !== undefined && target === undefined && proposal === undefined
        ? { ...metadata, operation: 'create' as const, document: newDefinition(kind === 'field' ? normalizeFieldCodes(document) : document) }
        : operation === 'update' && document === undefined && typeof target === 'string' && proposal !== undefined
          ? { ...metadata, operation: 'update' as const, documentId: target, proposal: kind === 'field' ? normalizeFieldCodes(proposal) : proposal }
          : undefined;
      if (!draft) throw new ToolArgsError([`create requires ${kind} only; update requires ${documentId} and proposal only`]);
      try {
        const { record, diagnostics, warnings } = store.submitAssistantKnowledgeProposal(draft, resolve);
        return { ...proposalReceipt(store, dshSessionId, record, diagnostics, warnings), document_id: record.document.id };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  });
  return kind === 'field' ? withProposalSchema(tool) : tool;
}
