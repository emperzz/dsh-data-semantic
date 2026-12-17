import { KnowledgeStorageError, type ChangeRecord, type ProposalDiagnostic, type ProposalWarning } from 'dsh-semantic-core';
import commonSchema from '../../semantic-core/schema/common.schema.json' with { type: 'json' };

export const rationaleParameter = {
  type: 'string', required: true, description: 'Why this change should be made.',
} as const;

const columnValue = { required: true, oneOf: [{ type: 'null' }, { type: 'boolean' }, { type: 'string' }] } as const;

export const columnPatchParameter = {
  type: 'array',
  description: 'Existing asset columns only. Omit proposal. Use the exact current value for before. An absent value is JSON null without quotes.',
  items: { type: 'object', additionalProperties: false, properties: {
    name: { type: 'string', required: true }, property: { type: 'string', required: true },
    before: columnValue, after: columnValue,
  } },
} as const;

export const evidenceParameter = {
  type: 'array', description: 'Available evidence for this candidate. Omit if unavailable.',
  items: {
    type: 'object', additionalProperties: false,
    properties: {
      source: {
        type: 'string', required: true,
        enum: commonSchema.$defs.EvidenceSource.enum,
        description: 'Use user for information or clarification supplied directly by any user in the conversation.',
      },
      detail: { type: 'string', description: 'What the evidence supports.' },
      locator: { type: 'string', description: 'Where to find the evidence.' },
    },
  },
} as const;

export const proposalWarnings = {
  type: 'array', items: { type: 'object', additionalProperties: false, properties: {
    code: { type: 'string', required: true }, kind: { type: 'string', required: true },
    candidateId: { type: 'string', required: true }, relatedId: { type: 'string', required: true },
    changeId: { type: 'string' }, status: { type: 'string', required: true },
    similarity: { type: 'number', required: true }, message: { type: 'string', required: true },
  } },
} as const;

export function warningLines(warnings?: { code: string; message: string }[]) {
  return warnings?.map(({ code, message }) => `提示 ${code} ${message}`) ?? [];
}

export const proposalReceiptProperties = {
  status: { type: 'string', required: true, enum: ['pending', 'applying', 'applied', 'rejected', 'withdrawn', 'superseded', 'automatic-applied'] },
  diagnostics: { type: 'array', items: { type: 'string' } },
  warnings: proposalWarnings,
} as const;

export function proposalReceipt(record: ChangeRecord, diagnostics: ProposalDiagnostic[], warnings?: ProposalWarning[]) {
  return {
    id: record.id,
    ...(warnings?.length && { warnings }),
    status: record.status === 'applied' && record.review?.automatic ? 'automatic-applied' as const : record.status,
    ...(diagnostics.length ? {
      diagnostics: diagnostics.map(({ code, path, message }) => [code, path, message].filter(Boolean).join(' ')),
    } : {}),
  };
}

export function proposalToolError(error: unknown) {
  if (!(error instanceof KnowledgeStorageError)) return error;
  return new Error([...error.diagnostics.map((item) =>
    ['code' in item ? item.code : undefined, item.path, item.message].filter(Boolean).join(' ')),
    ...warningLines(error.warnings)].join('\n'));
}
