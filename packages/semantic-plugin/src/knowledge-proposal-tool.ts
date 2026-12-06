import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { generateUlid, KnowledgeStorageError, PROPOSAL_KEYS, type KnowledgeProposalKind, type KnowledgeStore } from 'dsh-semantic-core';
import { evidenceParameter, proposalReceipt, proposalReceiptProperties, rationaleParameter } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';
import { fieldVocabulary } from './field-metadata.ts';

/**
 * The host allocates the object ID when a proposal does not carry one, so an
 * assistant never has to mint a ULID for a new field or card.
 */
export function withObjectId(document: unknown): unknown {
  if (typeof document !== 'object' || document === null) return document;
  const draft = document as Record<string, unknown>;
  if (typeof draft.id === 'string' && draft.id.trim()) return document;
  return { ...draft, id: generateUlid(Date.now()) };
}

export function knowledgeProposalTool(store: KnowledgeStore, kind: KnowledgeProposalKind) {
  const name = `submit_${kind}_proposal`;
  const documentId = kind === 'field' ? 'field_id' : 'domain_id';
  const label = kind === 'field' ? 'logical field' : 'domain knowledge card';
  const proposalKeys = PROPOSAL_KEYS[kind];
  const documentParameter = {
    type: 'object', additionalProperties: true,
    description: kind === 'field'
      ? `For create, the complete ${label} definition. ${fieldVocabulary}`
      : `For create, the complete ${label} definition. Allowed keys: ${proposalKeys.join(', ')}.`,
    properties: {
      schema_version: { type: 'string', required: true, const: kind === 'field' ? '4.1' : '1.0' },
      id: { type: 'string', description: 'The stable object ID. Omit it to let the host assign one.' },
    },
  } as const;
  const idParameter = { type: 'string', description: `For update, the existing ${label} ID.` } as const;
  return defineTool({
    name,
    description: `Propose a ${label} creation or update for review in the Semantic Workbench.`,
    parameters: {
      operation: { type: 'string', required: true, enum: ['create', 'update'] },
      ...({ [kind]: documentParameter } as Partial<Record<KnowledgeProposalKind, typeof documentParameter>>),
      ...({ [documentId]: idParameter } as Partial<Record<typeof documentId, typeof idParameter>>),
      proposal: {
        type: 'object', additionalProperties: true,
        description: `For update, supply top-level changes only. Use null to remove optional fields. Omit id and schema_version. Allowed keys: ${proposalKeys.join(', ')}.`,
      },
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
        type: 'text', text: [`Proposal ${value.id} for ${value.document_id} · ${proposalBatchLabels[value.status]}`, ...(value.diagnostics ?? [])].join('\n'),
      }],
    },
    async execute({ operation, proposal, rationale, evidence, ...args }, exec) {
      const unexpected = Object.keys(args).filter((key) => key !== kind && key !== documentId);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error(`${name} requires a DSH agent session`);
      exec.signal.throwIfAborted();
      const document = args[kind];
      const target = args[documentId];
      const metadata = { kind, rationale, evidence, proposer: 'dsh-assistant', dshSessionId };
      const draft = operation === 'create' && document !== undefined && target === undefined && proposal === undefined
        ? { ...metadata, operation: 'create' as const, document: withObjectId(document) }
        : operation === 'update' && document === undefined && typeof target === 'string' && proposal !== undefined
          ? { ...metadata, operation: 'update' as const, documentId: target, proposal }
          : undefined;
      if (!draft) throw new ToolArgsError([`create requires ${kind} only; update requires ${documentId} and proposal only`]);
      try {
        const { record, diagnostics } = store.submitAssistantKnowledgeProposal(draft);
        return { ...proposalReceipt(record, diagnostics), document_id: record.document.id };
      } catch (error) {
        if (!(error instanceof KnowledgeStorageError)) throw error;
        throw new Error(error.diagnostics.map((item) =>
          ['code' in item ? item.code : undefined, item.path, item.message].filter(Boolean).join(' ')).join('\n'));
      }
    },
  });
}
