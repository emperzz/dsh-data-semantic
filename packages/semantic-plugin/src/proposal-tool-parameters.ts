import { KnowledgeStorageError, type KnowledgeStore, type ProposalDiagnostic } from 'dsh-semantic-core';
import type { InferValue } from '@deepseek-ai/dsh-tools';
import { proposalName } from '../../semantic-core/src/catalog/knowledge-references.ts';
import type { AutomaticReviewSubmit } from '../../semantic-core/src/catalog/store-core.ts';
import commonSchema from '../../semantic-core/schema/common.schema.json' with { type: 'json' };

export const rationaleParameter = {
  type: 'string', required: true, description: 'Reason and impact.',
} as const;

export const beforeParameter = {
  type: 'object', additionalProperties: true,
  description: 'Explicit target: old values, null if absent.',
} as const;

const columnValue = { required: true, oneOf: [{ type: 'null' }, { type: 'boolean' }, { type: 'string' }] } as const;

export const columnNameParameter = {
  type: 'string', required: true, description: 'Exact physical name, no SQL quoting.',
} as const;

export const assetParameter = {
  type: 'object', additionalProperties: true,
  description: 'id=[database.]table_name, kind, table_name, source_system, columns. Bind every column by field_id or metric_id. Preserve physical names or report limitations.',
} as const;

export const columnPatchParameter = {
  type: 'array',
  description: 'Without read_ref include before (null if absent).',
  items: { type: 'object', additionalProperties: false, properties: {
    name: columnNameParameter, property: { type: 'string', required: true },
    before: { oneOf: columnValue.oneOf }, after: columnValue,
  } },
} as const;

export const evidenceParameter = {
  type: 'array', description: 'Support each claim. SQL alone cannot prove policy.',
  items: {
    type: 'object', additionalProperties: false,
    properties: {
      source: {
        type: 'string', required: true,
        enum: commonSchema.$defs.EvidenceSource.enum,
        description: 'user = explicit user statement.',
      },
      detail: { type: 'string' },
      locator: { type: 'string', description: 'Non-query sources only.' },
      query_ref: { type: 'string', description: 'query_log only: copy same-session q_ + 12 digits.' },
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

// Reserve space for every fallback before adding variable-size evidence and members.
export function boundedChecks({ items }: ReturnType<KnowledgeStore['verifyKnowledgeChanges']>) {
  const fallback = items.map(({ id, read }) => ({ id, verified: false,
    read: read === 'receipt_mismatch' ? read : 'too_large', detail_required: true }));
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  let remaining = 64 * 1024 - 256 - bytes({ items: fallback });
  return items.map((item, index) => {
    const extra = bytes(item) - bytes(fallback[index]);
    if (extra > remaining) return fallback[index];
    remaining -= extra;
    return item as InferValue<typeof proposalReceiptProperties.verification> & { id: string; verified: boolean };
  });
}

export function verificationLines(verification?: Record<string, unknown>) {
  if (!verification) return [];
  // Each submission line already identifies its change. Preserve any mismatch.
  const { id, ...check } = verification;
  return [`verification ${JSON.stringify(check.verified ? check : verification)}`];
}

// Only a confirmed mismatch survives later readback. Busy and unavailable
// results can still be checked against the catalog on the next turn.
export function changeMeta(id: string, document: { type: string; id: string }, operation: string,
  verification?: Record<string, unknown>) {
  return { id, document, operation, ...(verification?.read === 'receipt_mismatch' && { read: verification.read }) };
}

export const proposalReceiptProperties = {
  operation: { type: 'string', required: true },
  name: { type: 'string' },
  bindings: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
    type: { type: 'string', required: true }, id: { type: 'string', required: true },
    name: { type: 'string', required: true }, deletion: { type: 'string' },
  } } },
  verification: { type: 'object', additionalProperties: true },
  status: { type: 'string', required: true, enum: ['pending', 'applying', 'applied', 'rejected', 'withdrawn', 'superseded', 'automatic-applied'] },
  diagnostics: { type: 'array', items: { type: 'string' } },
  warnings: proposalWarnings,
} as const;

export const assetReceiptSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    asset_id: { type: 'string', required: true },
    ...proposalReceiptProperties,
  },
} as const;

// A different decision found after a pending-record conflict is not our approval.
export function approvalConflict(id: string, diagnostics: ProposalDiagnostic[]) {
  if (diagnostics.some(issue => issue.code === 'AUTO_REVIEW_CONFLICT')) {
    return { id, verified: false, read: 'receipt_mismatch',
      diagnostics: [{ code: 'RECEIPT_MISMATCH', message: '持久化变更与提交回执不符。' }] };
  }
}

export function proposalReceipt(store: KnowledgeStore, sessionId: string, rationale: string,
  { record, diagnostics, warnings, bindings }: ReturnType<AutomaticReviewSubmit>) {
  const automatic = record.status === 'applied' && record.review?.automatic;
  const verification = automatic && (approvalConflict(record.id, diagnostics) ?? boundedChecks(store.verifyKnowledgeChanges([record.id], {
    sessionId, expected: new Map([[record.id, { document: record.document, operation: record.operation, rationale, record }]]),
  }))[0]);
  return {
    id: record.id, operation: record.operation,
    ...proposalName(record),
    ...(bindings?.length && { bindings }),
    ...(verification && { verification }),
    ...(warnings?.length && { warnings }),
    status: automatic ? 'automatic-applied' as const : record.status,
    ...(diagnostics.length ? {
      diagnostics: diagnostics.map(({ code, path, message }) => [code, path, message].filter(Boolean).join(' ')),
    } : {}),
  };
}

export function bindingLines(item: { name?: string; document?: { id: string; type: string }; bindings?: { type: string; id: string; name: string }[] }) {
  const bindings = item.bindings ?? [];
  const name = item.name && !bindings.some(ref => ref.name === item.name && ref.id === item.document?.id && ref.type === item.document.type)
    ? [item.name] : [];
  return [...name, ...bindings.map(ref => `${ref.type} ${ref.name} (${ref.id})`)];
}

// Keep the first copy of a shared directory failure in this receipt. Keep the
// key and failure on every affected item, including partial batches.
export function compactBatchDiagnostics<T extends { diagnostics: ProposalDiagnostic[] }>(items: T[]) {
  const first = new Map<string, number>();
  return items.map((item, index) => {
    if (!item.diagnostics.length) return item;
    return { ...item, diagnostics: item.diagnostics.map(issue => {
      if (issue.code !== 'CATALOG_UNVERIFIED') return issue;
      const position = first.get(issue.message);
      if (position) return { ...issue, message: '目录未核实，详见本批第 ' + position + ' 项。' };
      first.set(issue.message, index + 1);
      return issue;
    }) };
  });
}

export function proposalToolError(error: unknown) {
  if (!(error instanceof KnowledgeStorageError)) return error;
  return new Error([...error.diagnostics.map((item) =>
    ['code' in item ? item.code : undefined, item.path, item.message].filter(Boolean).join(' ')),
    ...warningLines(error.warnings)].join('\n'));
}
