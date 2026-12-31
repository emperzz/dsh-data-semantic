import { basename } from 'node:path';
import { defineTool, ToolArgsError, type InferArgs, type InferValue, type ParameterSchemaSpec, type ToolRunContext } from '@deepseek-ai/dsh-tools';
import { CHANGE_DOCUMENT_TYPES, KnowledgeStorageError, type CatalogDiagnostic, type KnowledgeStore } from 'dsh-semantic-core';
import { readParameter, metricConstantExample, preflightImport, importFields, importMetrics, newDefinition, prepareEntry, withProposalSchema } from './proposal-input.ts';
import { readPresentation, readReceipt } from './read-reference.ts';
import { submissionReferences, type QueryEvidenceHost } from './query-evidence.ts';
import type { JsonObject } from '../../semantic-core/src/document.ts';
import { checkRepairBindings, repairImport, repairReference } from './import-repair.ts';
import { referencedReceipt } from './candidate-reference.ts';
import { assetParameter, beforeParameter, columnPatchParameter, compactBatchDiagnostics } from './proposal-tool-parameters.ts';
import { verificationReceipt, verificationSummary } from './change-verification.ts';
import { reviewReceipt } from './change-review.ts';

const kind = { type: 'string', enum: CHANGE_DOCUMENT_TYPES } as const;
const requiredKind = { ...kind, required: true } as const;
const query = { type: 'string', description: 'ID, name, alias, keyword or registered physical column.' } as const;
const id = { type: 'string', description: 'ID or official field/metric name. Resolve conflicts with id:ID or name:NAME.' } as const;
const limit = { type: 'integer', description: '1–50, default 20.' } as const;
const cursor = { type: 'string', description: 'Previous next_cursor.' } as const;
const object = { type: 'object', additionalProperties: true } as const;

const settlement = ' Check applying_changes by ID. Never resubmit.';
const continuation = ' Page with next_cursor, restart if stale. unresolved is global.';
const unresolvedHint = 'not_found 已确认该 ID 当前缺失，error 按诊断保留未知。无新线索就停止核对该 ID，不再查目录、搜索或历史。维护仍查开放变更。仅 too_large 改用 id 单读。';

function pageSummary({ total, items, unresolved, truncated }: {
  total: number; items: unknown[]; unresolved: number; truncated: boolean;
}) {
  return `本页 ${items.length} 项，范围内共 ${total} 项。` +
    (truncated ? '还有后页，请用 next_cursor 继续查询。' : '') +
    (unresolved ? `全范围有 ${unresolved} 项未解决。保留可读项，待结算按变更核实。${unresolvedHint}` : '');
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

function boundedReceipt<T extends object>(receipt: T) {
  if (Buffer.byteLength(JSON.stringify(receipt)) > 64 * 1024) throw new RangeError('Use a smaller page or ids batch, or a single id');
  return receipt;
}

function knowledgeItem<T extends object>(item: T) {
  return 'diagnostics' in item && Array.isArray(item.diagnostics)
    ? { ...item, diagnostics: item.diagnostics.map(diagnostic) } : item;
}

function knowledgeReceipt<T extends { items: object[] }>(batch: T) {
  return boundedReceipt({ ...batch, items: batch.items.map(knowledgeItem) });
}

function idReceipt({ items: rows, ...page }: ReturnType<KnowledgeStore['expandKnowledge']>) {
  const pending = new Set(page.applying_changes?.flatMap(change =>
    change.matched_documents.map(ref => ref.type + ':' + ref.id)));
  const items: string[] = [], exceptions = [];
  for (const row of rows) {
    if (row.status !== 'ok' || row.diagnostics?.length) {
      exceptions.push(knowledgeItem(row));
      continue;
    }
    const key = row.kind + ':' + row.id;
    if (!pending.has(key)) items.push(key);
  }
  return boundedReceipt({ ...page, items, ...(exceptions.length && { exceptions }) });
}

function formatDiagnostic(item: CatalogDiagnostic) {
  const { code, path, source, message, line } = diagnostic(item);
  return [code, source, line ? `第 ${line} 行` : undefined, path, message].filter(Boolean).join(' ');
}

function searchHit({ bindings, ...hit }: ReturnType<KnowledgeStore['searchKnowledge']>['matches'][number]) {
  return { ...hit, ...(bindings && { bindings: bindings.map(({ fieldId, ...binding }) =>
    binding.fieldName ? binding : { ...binding, fieldId }) }) };
}

function readTool<const S extends ParameterSchemaSpec, R extends object>(
  name: string, title: string, description: string, parameters: S, read: (args: InferArgs<S>, exec: ToolRunContext) => R | Promise<R>,
  summary: (result: R, args: InferArgs<S>) => string, { search, references }: { search?: boolean; references?: boolean } = {},
) {
  return defineTool({
    name, description, parameters,
    presentCall: () => ({ card: 'generic', kind: search ? 'search' : 'read', title }),
    output: {
      schema: object,
      // Summary reads have no update baseline. DSH requires JSON even for absent metadata.
      ...(references && { presentationMeta: (_args: unknown, result: InferValue<typeof object>) => result.read_meta ?? null }),
      render: (args, result) => {
        const { read_meta, ...visible } = result;
        const receipt = visible as R & { applying_changes?: { id: string }[] };
        const warning = receipt.applying_changes
          ? `待结算变更 ${receipt.applying_changes.map(item => item.id).join('、')}。文件落盘不能证明已结算，请勿重提。用 get_knowledge_change 逐条核对，由所有者从「变更」继续原记录。`
          : '';
        return [{ type: 'text', text: [warning, summary(receipt, args),
          JSON.stringify(references ? readPresentation(visible) : receipt)].filter(Boolean).join('\n') }];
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
        return await read(args, exec) as InferValue<typeof object>;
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
  return { ...result, diagnostics: diagnostics.map(item => {
    const issue = diagnostic(item);
    if (item.kind === 'metric' && 'keyword' in item && item.keyword === 'type' && item.receivedType === 'number'
      && (/^\/formula(?:\/(?:left|right))*\/value$/u.test(item.instancePath)
        || /^\/calculation\/expression(?:\/operands\/\d+)+\/value$/u.test(item.instancePath))) {
      issue.message = `收到 number ${item.received}，常量 value 应为十进制字符串。正数可显式写正号，例如 ${metricConstantExample}。保留原值和完整计算结构。`;
    }
    return issue;
  }) };
}

function importReceipt(store: KnowledgeStore, { pack, labels, diagnostics }: ReturnType<typeof preflightImport>, include?: boolean) {
  if (diagnostics.length) return { ok: false, diagnostics };
  const result = preflightReceipt(store.validateAssetImportCandidate(pack, include));
  for (const issue of result.diagnostics) {
    if (issue.code !== 'ASSET_IMPORT_UNUSED_MEMBER') continue;
    const label = [...labels].find(([, member]) => member.id === issue.relatedId)?.[0] ?? issue.relatedId;
    issue.message = '资产列未直接或间接引用 ' + label + '。核对绑定，独立成员用 remove 移出后另行处理。';
  }
  if (!labels.size) return result;
  // A warning can refer to a generated ID even when no candidate was returned.
  const ids = new Set(result.diagnostics.map(item => item.relatedId));
  for (const item of result.warnings ?? []) ids.add(item.candidateId);
  const matches = [...labels].filter(([, ref]) => result.ok || ids.has(ref.id));
  return matches.length ? { ...result, local_ids: Object.fromEntries(matches.map(([key, ref]) => [key, ref.id])) } : result;
}

export function metricMatchReceipt(store: KnowledgeStore, draft: unknown, editingId?: string, assistant = false) {
  const { diagnostics, ...match } = store.matchMetricDraft(draft, editingId, assistant);
  return { ...match, diagnostics: diagnostics.map(diagnostic) };
}

const fieldStatus = { exact: '精确命中，需核实语义', candidates: '需要核对候选', no_match: '无匹配' } as const;
const matchReason = { id: 'ID', name: '名称', alias: '别名', binding: '字段绑定', summary: '摘要' } as const;

export function knowledgeDiscoveryTools(store: KnowledgeStore, host?: QueryEvidenceHost) {
  return [
    readTool('match_metric', '匹配派生指标口径',
      'Compare a derived scope. Use published names or IDs in parent_metric_ids, where.field_id and editing_id. Include editing_id to exclude the metric and its dependents. Returns identical metrics, broader scopes and optional bindings.' + settlement,
      { draft: { ...object, required: true, description: 'Only parent_metric_ids and optional where. Omit name, type and id.' },
        editing_id: id },
      ({ draft, editing_id }) => metricMatchReceipt(store, draft, editing_id, true),
      ({ status, identical, parents }) => status === 'unresolved' ? '当前草稿口径无法解析。'
        : identical.length ? `同口径指标 · ${identical.map(({ id }) => id).join('、')}`
        : parents.length ? `找到 ${parents.length} 个可证明的上级指标。` : '未找到同口径指标或可证明的上级。', { search: true }),
    readTool('list_knowledge', '盘点已登记知识',
      'Inventory summaries. For specific targets use search_knowledge or get_knowledge.' + continuation + settlement,
      { kind: requiredKind, database: { type: 'string', description: 'Assets only. Exact logical database name. Omit for all.' }, limit, cursor },
      ({ kind, ...page }, exec) => {
        const result = store.listKnowledge(kind, { ...page, sessionId: exec.agent!.session.id });
        return knowledgeReceipt({ ...result, items: result.items.map(({ kind, ...item }) => item) });
      },
      page => page.unresolved ? '按诊断和待结算记录核实未解决项。' : '', { search: true }),
    readTool('search_knowledge', '检索已登记知识',
      'Verify scope and column roles with get_knowledge even for exact hits. For multiple columns use kind=field and queries instead of query and limit.' + settlement,
      { kind: requiredKind, query, limit,
        queries: { type: 'array', description: '1–20 field names, aliases or columns. Unique key per query.',
          items: { type: 'object', additionalProperties: false, properties: {
            key: { type: 'string', required: true }, query: { ...query, required: true },
            limit: { type: 'integer', description: '1–10 candidates per query, default 5.' },
          } } } },
      ({ kind, query, limit, queries }) => {
        if (queries !== undefined) {
          if (kind !== 'field' || query !== undefined || limit !== undefined) {
            throw new RangeError('Use queries with kind=field only. Put query and optional limit inside each item.');
          }
          const { items, ...result } = store.resolveKnowledgeFields(queries);
          return { ...result, items: items.map(item => ({ ...item, candidates: item.candidates.map(searchHit) })) };
        }
        if (query === undefined) throw new RangeError('Provide query or use queries with kind=field');
        const { matches, ...result } = store.searchKnowledge(kind, query, limit);
        return { ...result, matches: matches.map(searchHit) };
      },
      result => {
        if ('items' in result) return host ? '' : result.items.map(({ key, status }) => key + ' · ' + fieldStatus[status]).join('\n');
        if (host) return result.matches.length ? '' : '未找到匹配的已发布知识，勿据此断定无定义。';
        const { matches, truncated } = result;
        return matches.length ? [
          truncated ? `仅列出前 ${matches.length} 条知识记录。` : `找到 ${matches.length} 条知识记录。`,
          ...matches.slice(0, 5).map(({ kind, id, match, bindings }) => {
            const binding = match.by === 'binding' ? bindings?.[0] : undefined;
            const column = binding && (kind === 'asset' ? binding.column : `${binding.assetId}.${binding.column}`);
            return [id, matchReason[match.by], column].filter(Boolean).join(' · ');
          }),
        ].join('\n') : '本次检索未找到匹配的已发布知识。可按已有表名、列绑定或来源术语核对，勿凭此断定无定义。';
      }, { search: true }),
    readTool('get_knowledge', '读取已登记定义',
      'One id or 1–20 distinct ids. Use full definitions for meaning or same-session read_ref. Nested references may use names. via.from or via.to identifies the other end by ID. path belongs to the referrer. not_found means missing, error unknown. Read too_large singly without expand.' + continuation + settlement,
      { kind: requiredKind, id, ids: { type: 'array', items: { type: 'string' } },
        expand: { type: 'string', enum: ['references', 'referenced_by'],
          description: 'references follows outgoing links, referenced_by finds uses. Includes roots.' },
        recursive: { type: 'boolean', description: 'Only with expand. Follow all levels instead of one.' },
        view: { type: 'string', enum: ['summary', 'full', 'ids'],
          description: 'Default full, summary with expand. With expand, ids lists settled kind:id for selection only. Check exceptions and applying_changes. For calculations use references + recursive=true + full.' },
        limit: { type: 'integer', description: 'Only with expand. Page size 1–50, default 50.' }, cursor },
      (args, exec) => {
        const { kind, id, ids, expand, recursive, view = expand === undefined ? 'full' : 'summary', limit, cursor } = args;
        if ((id === undefined) === (ids === undefined)) throw new RangeError('Use exactly one of id or ids');
        if (expand === undefined && (recursive !== undefined || limit !== undefined || cursor !== undefined)) {
          throw new RangeError('Use recursive, limit and cursor only with expand');
        }
        // The headless evaluator has no proposal session or event resolver.
        const snapshot = host && view === 'full' ? store.beginKnowledgeRead() : undefined;
        if (expand === undefined) {
          if (view === 'ids') throw new RangeError('Use view=ids only with expand');
          const result = id !== undefined ? store.getPublishedKnowledge(kind, id, view, snapshot)
            : knowledgeReceipt(store.getPublishedKnowledgeBatch(kind, ids!, view, snapshot));
          return snapshot ? readReceipt(exec, args, result, snapshot) : result;
        }
        const batch = store.expandKnowledge(kind, ids ?? [id!], expand,
          { recursive, view, limit, cursor, sessionId: exec.agent!.session.id }, snapshot);
        if (view === 'ids') return idReceipt(batch);
        const result = knowledgeReceipt(batch);
        return snapshot ? readReceipt(exec, args, result, snapshot) : result;
      }, result => {
        if ('scope' in result) {
          if (!host && result.scope.view !== 'ids') return pageSummary(result);
          return result.unresolved ? unresolvedHint : '';
        }
        if (host) return 'items' in result && result.items.some(item => item.status !== 'ok') ? unresolvedHint : '';
        if (!('items' in result)) return `已读取 ${result.id}。`;
        const count = result.items.filter(item => item.status === 'ok').length;
        return `已读取 ${count}/${result.items.length} 份定义。` + (count < result.items.length ? unresolvedHint : '');
      }, { references: !!host }),
    readTool('list_knowledge_changes', '查询变更与对象历史',
      'Before maintenance check status=open and matched_documents. Follow next_cursor, restart if stale.',
      { kind, document_id: { type: 'string', description: 'Target or member ID. With kind=field or metric prefer its current official name. For rename history use the original ID.' },
        status: { type: 'string', enum: ['pending', 'applying', 'open', 'all'], description: 'Default pending. open includes applying. all requires both kind and document_id.' },
        limit, cursor },
      ({ kind, document_id, status, limit, cursor }) => {
        if (status === 'all') {
          if (!kind || !document_id) throw new RangeError('History requires kind and document_id');
          return store.listKnowledgeHistory(kind, document_id, limit, cursor);
        }
        return store.listPendingChanges({ kind, documentId: document_id, status, limit, cursor });
      },
      ({ changes }) => changes.some(item => item.status === 'applying')
        ? '存在待结算变更，请用 get_knowledge_change 核对原记录。' : '', { search: true }),
    readTool('get_knowledge_change', '读取变更详情',
      'Change IDs only. id for full audit and omitted details. ids + review for recorded diffs, rationale and evidence. verify compares approved members and later revisions. Only verified=true confirms a current match. Never reuse deleted objects. Owner resumes applying.',
      { id: { type: 'string', description: 'One change ID.' },
        ids: { type: 'array', items: { type: 'string' }, description: '1–50 distinct change IDs. Requires view.' },
        view: { type: 'string', enum: ['verify', 'review'] } },
      ({ id, ids, view }) => {
        if (id === undefined && ids && view === 'verify') return verificationReceipt(store.verifyKnowledgeChanges(ids));
        if (id === undefined && ids && view === 'review') return reviewReceipt(store.reviewKnowledgeChanges(ids), diagnostic);
        if (id === undefined || ids !== undefined || view !== undefined) throw new RangeError('Use id alone or ids with view=verify or review');
        const { diagnostics, ...detail } = store.getKnowledgeChange(id);
        return { ...detail, diagnostics: diagnostics.map(diagnostic) };
      }, result => {
        if ('view' in result) return 'diff 按 basis 区分原提案 proposal 与决定快照 apply，approval_edits 为审批改动。依据来自原记录。省略项用 id 单查，现状用 verify。待结算勿引用。';
        if ('items' in result) return verificationSummary(result);
        return `变更 ${result.change.id} · ${result.change.document.id} · ${result.change.status}`;
      }),
    readTool('get_knowledge_schema', '读取知识契约',
      'For modeling, prefer kind alone (summary), view=example for a template or path for one constraint. Reserve view=full for cases requiring the entire schema and model.',
      { kind: requiredKind, view: { type: 'string', enum: ['summary', 'example', 'full'] },
        path: { type: 'string', description: 'JSON Pointer to a declared property or item, e.g. /columns/0. For conditional branches read the parent, e.g. /where. Omit view.' } },
      ({ kind, view, path }) => store.getKnowledgeSchema(kind, { view, path }),
      () => ''),
    withProposalSchema(readTool('validate_knowledge_candidate', '预检知识候选',
      'Batch: entries alone. Single create: kind, operation=create, document under kind. Omit non-asset id to allocate. Use alias arrays and string enum codes ("01"). Joint asset: column-reachable fields/metrics with IDs or @labels. Update: read_ref + proposal or column_patch. Keep supported business meaning, omit unverified claims in either direction. Check warnings and bindings.',
      {
        kind,
        operation: { type: 'string', enum: ['create', 'update'] },
        asset: assetParameter,
        fields: importFields, metrics: importMetrics,
        repair_ref: { type: 'string', description: 'Failed joint preflight only. Cumulative edits, no kind or operation.' },
        remove: { type: 'array', items: { type: 'string' }, description: 'Original IDs or @labels.' },
        asset_patch: { ...object, description: 'Top-level changes, null removes. Keep identity.' },
        field: object, domain: object, metric: object,
        asset_id: { type: 'string' }, field_id: { type: 'string' }, domain_id: { type: 'string' }, metric_id: { type: 'string' },
        proposal: { ...object, description: 'Top-level dimension patch. null removes an optional dimension.' },
        read_ref: readParameter, before: beforeParameter, column_patch: columnPatchParameter,
        entries: { type: 'array', description: '1–50 independent checks. Unique key required per item, even with read_ref. No rationale or evidence. Published dependencies only.',
          items: { ...object, properties: { key: { type: 'string', required: true } } } },
        include_candidate: { type: 'boolean', description: 'Omit by default. True only to inspect the normalized document.' },
      },
      async (args, exec) => {
        const { entries, include_candidate, ...input } = args;
        const { candidate, repairs } = await submissionReferences(host, exec,
          entries?.filter(entry => entry.read_ref !== undefined) ?? [input]);
        const patches = new Map<unknown, JsonObject>();
        const resolveRead = (source: JsonObject) => {
          const resolved = candidate(source);
          patches.set(source.key, resolved.input);
          return resolved;
        };
        if (entries !== undefined) {
          const extra = Object.keys(input);
          if (extra.length) throw new ToolArgsError(extra.map(key =>
            `/${key} 与批量预检混用。顶层只传 entries 和可选的 include_candidate，各项给 key，另附 read_ref 与新补丁或 kind、operation 与相应参数。联合包须整包另行预检。`));
          const candidates = entries.map(entry => prepareEntry(entry, newDefinition));
          const batch = store.validateKnowledgeProposalBatch(candidates, include_candidate, resolveRead);
          return { items: compactBatchDiagnostics(batch.items.map(({ key, ...item }, i) =>
            referencedReceipt(exec, 'batch', entries[i], patches.get(key) ?? candidates[i], { key, ...preflightReceipt(item) }))) };
        }
        if (input.repair_ref !== undefined || (input.read_ref === undefined && (input.fields !== undefined || input.metrics !== undefined))) {
          const repair = input.repair_ref !== undefined ? repairImport(input, repairs) : undefined;
          if (repair) for (const pack of [repair.original, repair.input]) {
            const denial = host?.guard?.(exec, pack);
            if (denial !== undefined) throw new ToolArgsError(['/repair_ref CANDIDATE_SCOPE ' + (denial || '当前授权不允许该联合包。')]);
          }
          const prepared = preflightImport(repair?.input ?? input);
          const receipt = importReceipt(store, prepared, include_candidate);
          if (!receipt.ok) {
            if (repair || !input.fields?.length || !('bindings' in receipt) || !receipt.bindings) return receipt;
            return { ...receipt, repair_ref: repairReference(exec.agent!.session.id, exec.callId, args, receipt) };
          }
          if (repair) {
            if (!('bindings' in receipt) || !receipt.bindings) throw new ToolArgsError(['/repair_ref 无法核实纠正后的绑定，请完整预检。']);
            checkRepairBindings(prepared.pack, repair.bindings, receipt.bindings);
          }
          return referencedReceipt(exec, 'import', input, prepared.pack, receipt);
        }
        const prepared = prepareEntry(input, newDefinition);
        const result = store.validateKnowledgeProposalCandidate(prepared, include_candidate, resolveRead);
        return referencedReceipt(exec, 'single', input, patches.get(undefined) ?? prepared, preflightReceipt(result));
      }, (result, args) => {
        const items = 'items' in result && result.items ? result.items : [result];
        if ('repair_ref' in result) return '本会话仅用 repair_ref 加累计改动整包预检。remove 移出成员，fields/metrics 按同类同 ID 整项替换，asset_patch 修改非身份属性。不能提交失败引用。';
        if (items.every(item => item.ok)) return '预检通过';
        if (args.repair_ref) return '仍未通过。对原包累计修正后预检，同错停止。';
        if (args.fields) return '无法安全复用，请核实标识与依赖，按诊断修正后完整预检。';
        return '预检有错误，按 diagnostics 路径修正失败项。';
      })),
  ];
}
