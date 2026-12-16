import { basename } from 'node:path';
import { defineTool, ToolArgsError, type InferArgs, type InferValue, type ParameterSchemaSpec } from '@deepseek-ai/dsh-tools';
import { CHANGE_DOCUMENT_TYPES, KnowledgeStorageError, type CatalogDiagnostic, type KnowledgeStore } from 'dsh-semantic-core';
import { withObjectId } from './knowledge-proposal-tool.ts';

const kind = { type: 'string', enum: CHANGE_DOCUMENT_TYPES, description: 'Knowledge object type.' } as const;
const requiredKind = { ...kind, required: true } as const;
const query = { type: 'string', required: true, description: 'ID, name, alias, keyword or registered physical column.' } as const;
const id = { type: 'string', required: true, description: 'Stable ID returned by a knowledge query.' } as const;
const limit = { type: 'integer', description: 'Maximum results from 1 to 50. Defaults to 20.' } as const;
const object = { type: 'object', additionalProperties: true } as const;
const settlement = ' If applying_changes is present, read each ID with get_knowledge_change. The files are not proof of settlement. Do not resubmit. The owner can resume the original decision in Changes.';

function diagnostic(item: CatalogDiagnostic) {
  const property = 'keyword' in item && item.keyword === 'propertyNames' ? item.params.propertyName : undefined;
  const path = typeof property === 'string' ?
    `${item.path === '/' ? '' : item.path}/${property.replace(/~/gu, '~0').replace(/\//gu, '~1')}` : item.path || '/';
  return {
    code: 'keyword' in item ? item.keyword : item.code,
    path,
    source: basename(item.source),
    kind: item.kind,
    message: 'keyword' in item && item.keyword === 'const' && path === '/schema_version'
      ? `schema_version must be the JSON string ${JSON.stringify(item.params.allowedValue)}`
      : item.message,
    ...('relatedId' in item && item.relatedId ? { relatedId: item.relatedId } : {}),
    ...('columnConflict' in item && item.columnConflict ? { columnConflict: item.columnConflict } : {}),
    ...('line' in item && item.line ? { line: item.line } : {}),
    ...('column' in item && item.column ? { column: item.column } : {}),
  };
}

function formatDiagnostic(item: CatalogDiagnostic) {
  const { code, path, source, message, line } = diagnostic(item);
  return [code, source, line ? `第 ${line} 行` : undefined, path, message].filter(Boolean).join(' ');
}

function readTool<const S extends ParameterSchemaSpec, R extends object>(
  name: string, title: string, description: string, parameters: S, read: (args: InferArgs<S>) => R,
  summary: (result: R, args: InferArgs<S>) => string, callKind: 'read' | 'search' = 'read',
) {
  return defineTool({
    name, description, parameters,
    presentCall: () => ({ card: 'generic', kind: callKind, title }),
    output: {
      schema: object,
      render: (args, result) => {
        const receipt = result as R & { applying_changes?: { id: string }[] };
        const warning = receipt.applying_changes
          ? `待结算变更 ${receipt.applying_changes.map(item => item.id).join('、')}。请用 get_knowledge_change 核对，由所有者从「变更」继续原记录。\n`
          : '';
        return [{ type: 'text', text: `${warning}${summary(receipt, args)}\n${JSON.stringify(receipt, null, 2)}` }];
      },
    },
    async execute(args, exec) {
      if (!exec.agent?.session.id) throw new Error(`${name} requires a DSH agent session`);
      exec.signal.throwIfAborted();
      const unexpected = Object.keys(args).filter((key) => !Object.hasOwn(parameters, key));
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      try {
        // The host checks that catalog data is lossless JSON at the output boundary.
        return read(args) as InferValue<typeof object>;
      } catch (error) {
        if (error instanceof RangeError) throw new ToolArgsError([error.message]);
        if (error instanceof KnowledgeStorageError) throw new Error(error.diagnostics.map(formatDiagnostic).join('\n'));
        throw error;
      }
    },
  });
}

type Preflight = ReturnType<KnowledgeStore['validateKnowledgeProposalCandidate']>;

function preflightReceipt({ diagnostics, ...result }: Preflight) {
  return { ...result, diagnostics: diagnostics.map(diagnostic) };
}

export function metricMatchReceipt(store: KnowledgeStore, draft: unknown, editingId?: string) {
  const { diagnostics, ...match } = store.matchMetricDraft(draft, editingId);
  return { ...match, diagnostics: diagnostics.map(diagnostic) };
}

const fieldStatus = { exact: '精确匹配', candidates: '需要核对候选', no_match: '无匹配' } as const;
const matchReason = { id: 'ID', name: '名称', alias: '别名', binding: '字段绑定', summary: '摘要' } as const;

export function knowledgeDiscoveryTools(store: KnowledgeStore) {
  return [
    readTool('match_metric', '匹配派生指标口径',
      'Compare a derived metric scope with registered metrics. Pass parent_metric_ids and optional where in draft. For an edit, include editing_id so the metric and its dependents are excluded. Returns identical IDs, provable broader scopes and optional bindings.' + settlement,
      { draft: { ...object, required: true, description: 'Only parent_metric_ids and optional where. Omit name, type and id.' },
        editing_id: { type: 'string', description: 'ID of the metric being edited.' } },
      ({ draft, editing_id }) => metricMatchReceipt(store, draft, editing_id),
      ({ status, identical, parents }) => status === 'unresolved' ? '当前草稿口径无法解析。'
        : identical.length ? `同口径指标 · ${identical.map(({ id }) => id).join('、')}`
        : parents.length ? `找到 ${parents.length} 个可证明的上级指标。` : '未找到同口径指标或可证明的上级。', 'search'),
    readTool('search_knowledge', '检索已登记知识',
      'Search assets, fields, domain cards or metrics on disk. Returns ranked IDs, reasons and available asset-column binding evidence. Use get_knowledge for definitions. Even if empty, check list_pending_changes with status=open before maintenance.' + settlement,
      { kind: requiredKind, query, limit },
      ({ kind, query, limit }) => store.searchKnowledge(kind, query, limit),
      ({ matches }) => matches.length ? [
        `找到 ${matches.length} 条知识记录。`,
        ...matches.slice(0, 5).map(({ kind, id, match, bindings }) => {
          const binding = match.by === 'binding' ? bindings?.[0] : undefined;
          const column = binding && (kind === 'asset' ? binding.column : `${binding.assetId}.${binding.column}`);
          return [id, matchReason[match.by], column].filter(Boolean).join(' · ');
        }),
      ].join('\n') : '未找到匹配的已发布知识。', 'search'),
    readTool('get_knowledge', '读取已登记定义', 'Read the current definition on disk and stable ID for an asset, field, domain card or metric.' + settlement,
      { kind: requiredKind, id }, ({ kind, id }) => store.getPublishedKnowledge(kind, id), ({ id }) => `已读取 ${id}。`),
    readTool('resolve_knowledge_fields', '批量解析字段',
      'Resolve 1–20 field queries in input order. Each query can use a field ID, name, alias or registered physical column. Use binding evidence to compare ambiguous candidates before proposing a binding.' + settlement,
      { queries: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        key: { type: 'string', required: true, description: 'Unique correlation key.' }, query,
        limit: { type: 'integer', description: 'Candidates per query from 1 to 10. Defaults to 5.' },
      } } } },
      ({ queries }) => store.resolveKnowledgeFields(queries),
      ({ items }) => items.map(({ key, status }) => `${key} · ${fieldStatus[status]}`).join('\n'), 'search'),
    readTool('list_pending_changes', '查询待审与待结算变更',
      'Before maintenance use status=open to find pending and applying changes, even when a document is missing or already on disk. Includes package members, lineage participants and both rename IDs. Inspect matched_documents and use get_knowledge_change by change ID. While truncated, pass next_cursor as cursor with the same filters or narrow the query. Restart without cursor if stale.',
      { kind, document_id: { type: 'string', description: 'Target or member knowledge object ID.' },
        status: { type: 'string', enum: ['pending', 'applying', 'open'], description: 'Defaults to pending only. Applying is unsettled, open includes both.' },
        limit, cursor: { type: 'string', description: 'Opaque next_cursor from the previous page.' } },
      ({ kind, document_id, status, limit, cursor }) => store.listPendingChanges({ kind, documentId: document_id, status, limit, cursor }),
      ({ changes, total, truncated }, { status }) =>
        (status === 'open' ? '待审与待结算变更' : status === 'applying' ? '待结算变更' : '仅查待审变更') +
        `，本页 ${changes.length} 条，符合条件共 ${total} 条。` +
        (truncated ? '还有后页，请用 next_cursor 继续查询或缩小范围。' : '') +
        (changes.some(item => item.status === 'applying') ? '存在待结算变更，请用 get_knowledge_change 核对原记录。' : ''), 'search'),
    readTool('get_knowledge_change', '读取变更详情', 'Read a change by ID, including status, original session if available, candidate, saved decision and diagnostics. For applying compare saved snapshots with get_knowledge for each target. Only the owner can resume in Changes.',
      { id: { ...id, description: 'Change ID returned by listing or submitting changes.' } },
      ({ id }) => {
        const { diagnostics, ...detail } = store.getKnowledgeChange(id);
        return { ...detail, diagnostics: diagnostics.map(diagnostic) };
      }, ({ change }) => `变更 ${change.id} · ${change.document.id} · ${change.status}`),
    readTool('get_knowledge_schema', '读取知识契约', 'Read the current JSON Schema, referenced schemas, applicable model manifest and a synthetic example. Resolve references from this response by $id.',
      { kind: requiredKind }, ({ kind }) => store.getKnowledgeSchema(kind), ({ kind, version }) => `已读取 ${kind} 契约 ${version}。`),
    readTool('validate_knowledge_candidate', '预检知识候选',
      'Check one independent create or update, or 1–50 independent entries against the same published catalog. Each batch item has a unique key and the same kind, operation and candidate fields as a single check. Use the kind-named document for create, or the kind-specific ID and proposal patch for update. This read-only check returns diagnostics and optionally the computed candidate. Use the existing submit tool after correcting errors.',
      {
        kind,
        operation: { type: 'string', enum: ['create', 'update'] },
        asset: object,
        field: { ...object, description: 'For create use schema_version "4.1" (JSON string, never number). Omit id for single-field allocation.' },
        domain: object, metric: object,
        asset_id: { type: 'string' }, field_id: { type: 'string' }, domain_id: { type: 'string' }, metric_id: { type: 'string' },
        proposal: { ...object, description: 'Top-level dimension patch. null removes an optional dimension.' },
        column_patch: { type: 'array', items: object, description: 'Optional asset update intents with name, property, before and after. Include complete proposal.columns.' },
        entries: { type: 'array', items: { ...object, properties: { key: { type: 'string', required: true } } } },
        include_candidate: { type: 'boolean', description: 'Include each successful computed candidate. Defaults to false.' },
      },
      ({ entries, include_candidate, ...single }) => {
        if (entries === undefined) {
          const { kind, operation } = single;
          const candidate = operation === 'create' && (kind === 'field' || kind === 'domain') && single[kind] !== undefined ?
            { ...single, [kind]: withObjectId(single[kind]) } : single;
          return preflightReceipt(store.validateKnowledgeProposalCandidate(candidate, include_candidate));
        }
        if (Object.keys(single).length) throw new ToolArgsError(['entries cannot be combined with single-candidate arguments']);
        return { items: store.validateKnowledgeProposalBatch(entries, include_candidate).items.map(({ key, ...item }) =>
          ({ key, ...preflightReceipt(item) })) };
      }, (result) => {
        const items = 'items' in result ? result.items : [result];
        return items.map((item) => [
          'key' in item ? item.key : undefined,
          item.ok ? '预检通过' : '预检有错误',
          ...item.diagnostics.map(({ code, path, message }) => [code, path, message].join(' ')),
        ].filter(Boolean).join(' · ')).join('\n');
      }),
  ];
}
