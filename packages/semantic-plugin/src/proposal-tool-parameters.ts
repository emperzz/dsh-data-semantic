import { KnowledgeStorageError, type KnowledgeStore, type ChangeRecord, type ProposalDiagnostic, type ProposalWarning } from 'dsh-semantic-core';
import type { InferValue } from '@deepseek-ai/dsh-tools';
import { proposalName, type KnowledgeBinding } from '../../semantic-core/src/catalog/knowledge-references.ts';
import commonSchema from '../../semantic-core/schema/common.schema.json' with { type: 'json' };

export const rationaleParameter = {
  type: 'string', required: true, description: 'Non-blank reason and impact of this change.',
} as const;

export const beforeParameter = {
  type: 'object', additionalProperties: true,
  description: 'Required with ordinary proposal updates. Same keys as proposal, exact old values from get_knowledge (JSON null if absent). On conflict reread and recompute. Omit for column_patch and candidate_ref.',
} as const;

const columnValue = { required: true, oneOf: [{ type: 'null' }, { type: 'boolean' }, { type: 'string' }] } as const;

export const columnNameParameter = {
  type: 'string', required: true, description: 'Exact physical name including spaces and symbols. No table prefix or added SQL quotes.',
} as const;

export const assetParameter = {
  type: 'object', additionalProperties: true,
  description: 'Include id (database.table_name or table_name), kind, table_name, source_system and columns. Bind each column by field_id or metric_id. Copy physical names verbatim. Report unsupported names without renaming or dropping columns.',
} as const;

export const columnPatchParameter = {
  type: 'array',
  description: 'Existing columns only. Omit proposal. Each item requires {name, property, before, after}. Copy the exact current value into before (JSON null if absent). Set after to the verified new value.',
  items: { type: 'object', additionalProperties: false, properties: {
    name: columnNameParameter, property: { type: 'string', required: true },
    before: columnValue, after: columnValue,
  } },
} as const;

export const evidenceParameter = {
  type: 'array', description: 'Match evidence to each claim. A query can show observations or counterexamples. Business rules need independent support.',
  items: {
    type: 'object', additionalProperties: false,
    properties: {
      source: {
        type: 'string', required: true,
        enum: commonSchema.$defs.EvidenceSource.enum,
        description: 'Use user for information or clarification supplied directly by any user in the conversation.',
      },
      detail: { type: 'string', description: 'What the evidence supports.' },
      locator: { type: 'string', description: 'Where to find non-query evidence. Omit for query_log.' },
      query_ref: { type: 'string', description: 'Required for query_log only. Copy q_ and all 12 digits from the matching query_sqlite result in this session. The actual SQL and visible result are saved automatically. Explain conclusions and limits in detail.' },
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
  return verification ? [`verification ${JSON.stringify(verification)}`] : [];
}

// Only a confirmed mismatch survives later readback. Busy and unavailable
// results can still be checked against the catalog on the next turn.
export function changeMeta(id: string, document: { type: string; id: string }, operation: string,
  verification?: Record<string, unknown>) {
  return { id, document, operation, ...(verification?.read === 'receipt_mismatch' && { read: verification.read }) };
}

export const proposalReceiptProperties = {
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

export function proposalReceipt(store: KnowledgeStore, sessionId: string, record: ChangeRecord,
  diagnostics: ProposalDiagnostic[], warnings?: ProposalWarning[], bindings?: KnowledgeBinding[]) {
  const automatic = record.status === 'applied' && record.review?.automatic;
  const verification = automatic && boundedChecks(store.verifyKnowledgeChanges([record.id], {
    sessionId, expected: new Map([[record.id, { document: record.document, operation: record.operation, record }]]),
  }))[0];
  return {
    id: record.id,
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

export function bindingLines(item: { name?: string; bindings?: { type: string; id: string; name: string }[] }) {
  return [...(item.name ? [item.name] : []), ...(item.bindings ?? []).map(ref => `${ref.type} ${ref.name} (${ref.id})`)];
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
