import { basename } from 'node:path';
import { defineTool, ToolArgsError, type InferArgs, type InferValue, type ParameterSchemaSpec, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import { CHANGE_DOCUMENT_TYPES, KnowledgeStorageError, type CatalogDiagnostic, type KnowledgeStore } from 'dsh-semantic-core';
import { preflightImport, importFields, importMetrics, newDefinition, prepareEntry, withProposalSchema } from './proposal-input.ts';
import { referencedReceipt } from './candidate-reference.ts';
import { beforeParameter, boundedChecks, columnPatchParameter, compactBatchDiagnostics } from './proposal-tool-parameters.ts';

const kind = { type: 'string', enum: CHANGE_DOCUMENT_TYPES, description: 'Knowledge object type.' } as const;
const requiredKind = { ...kind, required: true } as const;
const query = { type: 'string', required: true, description: 'ID, name, alias, keyword or registered physical column.' } as const;
const id = { type: 'string', description: 'Stable ID returned by a knowledge query.' } as const;
const limit = { type: 'integer', description: 'Maximum results from 1 to 50. Defaults to 20.' } as const;
const cursor = { type: 'string', description: 'Opaque next_cursor from the previous page.' } as const;
const object = { type: 'object', additionalProperties: true } as const;
const definition = { ...object, description: 'For create, omit id to allocate one. Use a string array for aliases.' } as const;
const settlement = ' Check applying_changes by ID with get_knowledge_change. Do not resubmit.';
const continuation = ' While truncated, pass next_cursor as cursor with the same inputs. Restart without cursor if stale. unresolved counts problems across all pages.';

function pageSummary({ total, items, unresolved, truncated }: {
  total: number; items: unknown[]; unresolved: number; truncated: boolean;
}) {
  return `本页 ${items.length} 项，范围内共 ${total} 项。` +
    (truncated ? '还有后页，请用 next_cursor 继续查询。' : '') +
    (unresolved ? `全范围有 ${unresolved} 项未解决。保留可读项。not_found 表示缺失，error 或 diagnostics 按诊断报告，勿反复检索或绕查文件。too_large 用 id 单读，待结算按变更核实。` : '');
}

function diagnostic(item: CatalogDiagnostic) {
  const property = 'keyword' in item && item.keyword === 'propertyNames' ? item.params.propertyName : undefined;
  const path = typeof property === 'string' ?
    `${item.path === '/' ? '' : item.path}/${property.replace(/~/gu, '~0').replace(/\//gu, '~1')}` : item.path || '/';
  return {
    code: 'keyword' in item ? item.keyword : item.code,
    path,
    source: basename(item.source),
    kind: item.kind,
    message: item.message,
    ...('relatedId' in item && item.relatedId ? { relatedId: item.relatedId } : {}),
    ...('columnConflict' in item && item.columnConflict ? { columnConflict: item.columnConflict } : {}),
    ...('line' in item && item.line ? { line: item.line } : {}),
    ...('column' in item && item.column ? { column: item.column } : {}),
  };
}

function knowledgeReceipt<T extends { items: object[] }>(batch: T) {
  const items = batch.items.map(item => 'diagnostics' in item && Array.isArray(item.diagnostics)
    ? { ...item, diagnostics: item.diagnostics.map(diagnostic) } : item);
  const receipt = { ...batch, items };
  if (Buffer.byteLength(JSON.stringify(receipt)) > 64 * 1024) throw new RangeError('Use a smaller page or ids batch, or a single id');
  return receipt;
}

function formatDiagnostic(item: CatalogDiagnostic) {
  const { code, path, source, message, line } = diagnostic(item);
  return [code, source, line ? `第 ${line} 行` : undefined, path, message].filter(Boolean).join(' ');
}

function readTool<const S extends ParameterSchemaSpec, R extends object>(
  name: string, title: string, description: string, parameters: S, read: (args: InferArgs<S>, exec: ToolRunContext) => R,
  summary: (result: R, args: InferArgs<S>) => string, { search }: { search?: boolean } = {},
) {
  return defineTool({
    name, description, parameters,
    presentCall: () => ({ card: 'generic', kind: search ? 'search' : 'read', title }),
    output: {
      schema: object,
      render: (args, result) => {
        const receipt = result as R & { applying_changes?: { id: string }[] };
        const warning = receipt.applying_changes
          ? `待结算变更 ${receipt.applying_changes.map(item => item.id).join('、')}。文件落盘不能证明已结算，请勿重提。用 get_knowledge_change 逐条核对，由所有者从「变更」继续原记录。\n`
          : '';
        return [{ type: 'text', text: `${warning}${summary(receipt, args)}\n${JSON.stringify(receipt)}` }];
      },
    },
    async execute(args, exec) {
      if (!exec.agent?.session.id) throw new Error(`${name} requires a DSH agent session`);
      exec.signal.throwIfAborted();
      const unexpected = Object.keys(args).filter((key) => !Object.hasOwn(parameters, key));
      if (unexpected.length) throw new ToolArgsError(unexpected.map(key => name === 'validate_knowledge_candidate'
        ? `/${key} 不适用于只读预检，请移除。理由和证据只在正式提交时提供。` : `unexpected argument ${key}`));
      try {
        // The host checks that catalog data is lossless JSON at the output boundary.
        return read(args, exec) as InferValue<typeof object>;
      } catch (error) {
        if (error instanceof RangeError) throw new ToolArgsError([error.message]);
        if (error instanceof KnowledgeStorageError) throw new Error(error.diagnostics.map(formatDiagnostic).join('\n'));
        throw error;
      }
    },
  });
}

type Preflight = ReturnType<KnowledgeStore['validateKnowledgeProposalCandidate' | 'validateAssetImportCandidate']>;

function preflightReceipt({ diagnostics, ...result }: Preflight) {
  return { ...result, diagnostics: diagnostics.map(diagnostic) };
}

function importReceipt(store: KnowledgeStore, { pack, labels, diagnostics }: ReturnType<typeof preflightImport>, include?: boolean) {
  if (diagnostics.length) return { ok: false, diagnostics };
  const result = preflightReceipt(store.validateAssetImportCandidate(pack, include));
  if (!labels.size) return result;
  // A warning can refer to a generated ID even when no candidate was returned.
  const ids = new Set(result.diagnostics.map(item => item.relatedId));
  for (const item of result.warnings ?? []) ids.add(item.candidateId);
  const matches = [...labels].filter(([, ref]) => result.ok || ids.has(ref.id));
  return matches.length ? { ...result, local_ids: Object.fromEntries(matches.map(([key, ref]) => [key, ref.id])) } : result;
}

export function metricMatchReceipt(store: KnowledgeStore, draft: unknown, editingId?: string) {
  const { diagnostics, ...match } = store.matchMetricDraft(draft, editingId);
  return { ...match, diagnostics: diagnostics.map(diagnostic) };
}

const fieldStatus = { exact: '精确命中，需核实语义', candidates: '需要核对候选', no_match: '无匹配' } as const;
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
        : parents.length ? `找到 ${parents.length} 个可证明的上级指标。` : '未找到同口径指标或可证明的上级。', { search: true }),
    readTool('list_knowledge', '盘点已登记知识',
      'Inventory on-disk objects by kind without keywords. For one database use kind=asset with database. Summaries only. For definitions use get_knowledge.' + continuation + settlement,
      { kind: requiredKind, database: { type: 'string', description: 'Assets only. Exact logical database name. Omit for all.' }, limit, cursor },
      ({ kind, ...page }, exec) => knowledgeReceipt(store.listKnowledge(kind, { ...page, sessionId: exec.agent!.session.id })),
      pageSummary, { search: true }),
    readTool('search_knowledge', '检索已登记知识',
      'Search one term. Batch field names and aliases with resolve_knowledge_fields. Exact is a search hit only. Before maintenance check list_pending_changes with status=open even if empty.' + settlement,
      { kind: requiredKind, query, limit },
      ({ kind, query, limit }) => store.searchKnowledge(kind, query, limit),
      ({ matches, truncated }) => matches.length ? [
        truncated ? `仅列出前 ${matches.length} 条知识记录。` : `找到 ${matches.length} 条知识记录。`,
        ...matches.slice(0, 5).map(({ kind, id, match, bindings }) => {
          const binding = match.by === 'binding' ? bindings?.[0] : undefined;
          const column = binding && (kind === 'asset' ? binding.column : `${binding.assetId}.${binding.column}`);
          return [id, matchReason[match.by], column].filter(Boolean).join(' · ');
        }),
      ].join('\n') : '未找到匹配的已发布知识。', { search: true }),
    readTool('get_knowledge', '读取已登记定义',
      'Read by kind and id or 1–20 distinct ids. To follow references use expand directly. Its pages include roots and deduplicated dependencies with via locations. Reuse complete ok documents while current. Check not_found, error and too_large (read id without expand).' + continuation + settlement,
      { kind: requiredKind, id, ids: { type: 'array', items: { type: 'string' } },
        expand: { type: 'string', enum: ['bindings', 'dependencies'],
          description: 'bindings: asset columns to fields and metrics. dependencies: from assets or metrics, also follow all metric parents, formulas, filters and calculation inputs.' },
        limit: { type: 'integer', description: 'Only with expand. Page size 1–50, default 50.' }, cursor },
      ({ kind, id, ids, expand, limit, cursor }, exec) => {
        if ((id === undefined) === (ids === undefined)) throw new RangeError('Use exactly one of id or ids');
        if (expand === undefined) {
          if (limit !== undefined || cursor !== undefined) throw new RangeError('Use limit and cursor only with expand');
          if (id !== undefined) return store.getPublishedKnowledge(kind, id);
        }
        const targets = ids ?? [id!];
        const batch = expand === undefined ? store.getPublishedKnowledgeBatch(kind, targets)
          : store.expandKnowledge(kind, targets, expand, { limit, cursor, sessionId: exec.agent!.session.id });
        return knowledgeReceipt(batch);
      }, result => 'scope' in result ? pageSummary(result)
        : 'items' in result ? `已读取 ${result.items.filter(item => item.status === 'ok').length}/${result.items.length} 份定义。`
        : `已读取 ${result.id}。`),
    readTool('resolve_knowledge_fields', '批量解析字段',
      'Batch 1–20 field queries in order. Exact means a search hit only. Compare get_knowledge(ids), binding notes and source evidence before reuse.' + settlement,
      { queries: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        key: { type: 'string', required: true, description: 'Unique correlation key.' }, query,
        limit: { type: 'integer', description: 'Candidates per query from 1 to 10. Defaults to 5.' },
      } } } },
      ({ queries }) => store.resolveKnowledgeFields(queries),
      ({ items }) => items.map(({ key, status }) => `${key} · ${fieldStatus[status]}`).join('\n'), { search: true }),
    readTool('list_knowledge_history', '查询知识对象变更历史',
      'Trace one object across sessions, newest first. Pass next_cursor as cursor while truncated. Use get_knowledge_change by change ID for full evidence. Evidence belongs to the whole change, including joint imports. Do not submit query_ref from another session.',
      { kind: requiredKind, document_id: { ...id, required: true }, limit, cursor },
      ({ kind, document_id, limit, cursor }) => store.listKnowledgeHistory(kind, document_id, limit, cursor),
      ({ changes, total, truncated }) => `变更历史，本页 ${changes.length} 条，共 ${total} 条。` +
        (truncated ? '还有后页，请用 next_cursor 继续查询。' : ''), { search: true }),
    readTool('list_pending_changes', '查询待审与待结算变更',
      'Before maintenance use status=open to find pending and applying changes, even when a document is missing or already on disk. Includes package members, lineage participants and both rename IDs. Inspect matched_documents and use get_knowledge_change by change ID. While truncated, pass next_cursor as cursor with the same filters or narrow the query. Restart without cursor if stale.',
      { kind, document_id: { type: 'string', description: 'Target or member knowledge object ID.' },
        status: { type: 'string', enum: ['pending', 'applying', 'open'], description: 'Defaults to pending only. Applying is unsettled, open includes both.' },
        limit, cursor },
      ({ kind, document_id, status, limit, cursor }) => store.listPendingChanges({ kind, documentId: document_id, status, limit, cursor }),
      ({ changes, total, truncated }, { status }) =>
        (status === 'open' ? '待审与待结算变更' : status === 'applying' ? '待结算变更' : '仅查待审变更') +
        `，本页 ${changes.length} 条，符合条件共 ${total} 条。` +
        (truncated ? '还有后页，请用 next_cursor 继续查询或缩小范围。' : '') +
        (changes.some(item => item.status === 'applying') ? '存在待结算变更，请用 get_knowledge_change 核对原记录。' : ''), { search: true }),
    readTool('get_knowledge_change', '读取变更详情',
      'Use id for full detail. Or ids (1–50 distinct) with view=verify for ordered checks of decisions and current documents. Only applied + verified=true confirms a match. For too_large, detail_required, edits or unexpected differences read id and get_knowledge. Only the owner can resume applying.',
      { id, ids: { type: 'array', items: { type: 'string' } }, view: { type: 'string', enum: ['verify'] } },
      ({ id, ids, view }) => {
        if (id === undefined && ids && view === 'verify') return { items: boundedChecks(store.verifyKnowledgeChanges(ids)) };
        if (id === undefined || ids !== undefined || view !== undefined) throw new RangeError('Use id alone or ids with view=verify');
        const { diagnostics, ...detail } = store.getKnowledgeChange(id);
        return { ...detail, diagnostics: diagnostics.map(diagnostic) };
      }, result => result.items
        ? `批准内容与现状一致且已结算 ${result.items.filter(item => item.verified).length}/${result.items.length}。未核实项按 id 查详情，勿重提。`
        : `变更 ${result.change.id} · ${result.change.document.id} · ${result.change.status}`),
    readTool('get_knowledge_schema', '读取知识契约',
      'Kind alone gives a modeling summary. Request path for constraints or view for an example or full JSON Schema, references and model.',
      { kind: requiredKind, view: { type: 'string', enum: ['summary', 'example', 'full'] },
        path: { type: 'string', description: 'JSON Pointer to a declared property or item, e.g. /columns/0. For conditional branches read the parent, e.g. /where. Omit view.' } },
      ({ kind, view, path }) => store.getKnowledgeSchema(kind, { view, path }),
      ({ kind }) => `已读取 ${kind} 契约。`),
    withProposalSchema(readTool('validate_knowledge_candidate', '预检知识候选',
      'Read-only. Preflight creates and joint imports. Submit verified ordinary updates directly unless inspecting the projection. Single or each independent entry requires kind + operation. For create put the document under its kind. For update send *_id and proposal + before or asset column_patch. Joint import only: asset + fields + metrics, with real IDs or unique @labels for new members and their bindings. Check warnings, IDs and bindings, then submit the same-session candidate_ref with rationale and evidence. Never split an import.',
      {
        kind,
        operation: { type: 'string', enum: ['create', 'update'] },
        asset: object,
        fields: importFields, metrics: importMetrics,
        field: definition, domain: definition, metric: definition,
        asset_id: { type: 'string' }, field_id: { type: 'string' }, domain_id: { type: 'string' }, metric_id: { type: 'string' },
        proposal: { ...object, description: 'Top-level dimension patch. null removes an optional dimension.' },
        before: beforeParameter, column_patch: columnPatchParameter,
        entries: { type: 'array', description: '1–50 independent items with unique key and single-check parameters. Published dependencies only. No other top-level arguments except include_candidate.',
          items: { ...object, properties: { key: { type: 'string', required: true } } } },
        include_candidate: { type: 'boolean', description: 'Optional full projection for inspection. Omit for references, assigned IDs, warnings and diagnostics.' },
      },
      (args, exec) => {
        const { entries, include_candidate, ...input } = args;
        if (entries !== undefined) {
          const extra = Object.keys(input);
          if (extra.length) throw new ToolArgsError(extra.map(key =>
            `/${key} 与批量预检混用。顶层只传 entries 和可选的 include_candidate，各项单独给 key、kind 和 operation。联合包须整包另行预检。`));
          const candidates = entries.map(entry => prepareEntry(entry, newDefinition));
          const batch = store.validateKnowledgeProposalBatch(candidates, include_candidate);
          return { items: compactBatchDiagnostics(batch.items.map(({ key, ...item }, i) =>
            referencedReceipt(exec, 'batch', entries[i], candidates[i], { key, ...preflightReceipt(item) }))) };
        }
        const { fields, metrics, ...single } = input;
        if (fields !== undefined || metrics !== undefined) {
          const { asset, ...extra } = single;
          if (Object.keys(extra).length) {
            throw new ToolArgsError(Object.keys(extra).map(key => `/${key} 不适用于联合预检。请传 asset、fields、metrics 和可选的 include_candidate。`));
          }
          if (!asset || !fields || !metrics) throw new ToolArgsError(['Joint imports require asset, fields and metrics (use [] for no metrics)']);
          const prepared = preflightImport(asset, fields, metrics);
          return referencedReceipt(exec, 'import', input, prepared.pack, importReceipt(store, prepared, include_candidate));
        }
        const prepared = prepareEntry(single, newDefinition);
        return referencedReceipt(exec, 'single', input, prepared,
          preflightReceipt(store.validateKnowledgeProposalCandidate(prepared, include_candidate)));
      }, (result) => {
        const items = 'items' in result ? result.items : [result];
        return items.map((item) => [
          'key' in item ? item.key : undefined,
          item.ok ? '预检通过' : '预检有错误',
          ...item.diagnostics.map(({ code, path, message }) => [code, path, message].join(' ')),
        ].filter(Boolean).join(' · ')).join('\n');
      })),
  ];
}
