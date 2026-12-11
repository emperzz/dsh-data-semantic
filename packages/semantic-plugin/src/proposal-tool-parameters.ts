import { KnowledgeStorageError, type ChangeRecord, type ProposalDiagnostic } from 'dsh-semantic-core';

export const rationaleParameter = {
  type: 'string', required: true, description: 'Why this change should be made.',
} as const;

export const evidenceParameter = {
  type: 'array', description: 'Available evidence for this candidate. Omit if unavailable.',
  items: {
    type: 'object', additionalProperties: false,
    properties: {
      source: {
        type: 'string', required: true,
        enum: ['ddl', 'documentation', 'data_owner', 'query_log', 'agent_inference', 'ticket', 'other'],
      },
      detail: { type: 'string', description: 'What the evidence supports.' },
      locator: { type: 'string', description: 'Where to find the evidence.' },
    },
  },
} as const;

export const proposalReceiptProperties = {
  status: { type: 'string', required: true, enum: ['pending', 'applying', 'applied', 'rejected', 'withdrawn', 'superseded', 'automatic-applied'] },
  diagnostics: { type: 'array', items: { type: 'string' } },
} as const;

export function proposalReceipt(record: ChangeRecord, diagnostics: ProposalDiagnostic[]) {
  return {
    id: record.id,
    status: record.status === 'applied' && record.review?.automatic ? 'automatic-applied' as const : record.status,
    ...(diagnostics.length ? {
      diagnostics: diagnostics.map(({ code, path, message }) => [code, path, message].filter(Boolean).join(' ')),
    } : {}),
  };
}

export function proposalToolError(error: unknown) {
  if (!(error instanceof KnowledgeStorageError)) return error;
  return new Error(error.diagnostics.map((item) =>
    ['code' in item ? item.code : undefined, item.path, item.message].filter(Boolean).join(' ')).join('\n'));
}
