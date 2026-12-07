import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { JsonObject } from '../../semantic-core/src/document.ts';
import { formatJsonPointer, parseJsonPointer } from '../../semantic-core/src/model-path.ts';
import { assetModel, resolveAssetPath } from './asset-metadata.ts';
import { fieldModel, resolveFieldPath } from './field-metadata.ts';
import type { ChangeDocumentType } from '../../semantic-core/src/changes/types.ts';
import { compareSnapshots, locateSnapshotPath, type ReviewChange } from './review-diff.ts';
import type { WorkbenchDiagnostic } from './proposal-reviews.tsx';

const changeKinds = { added: '新增', removed: '删除', modified: '修改' };
const otherGroup = { id: 'other', label: '其他字段', description: undefined };
const metadata = {
  asset: { model: assetModel, resolve: resolveAssetPath },
  field: { model: fieldModel, resolve: resolveFieldPath },
  domain: undefined,
  metric: undefined,
};
const documentLabels = { asset: '资产', field: '字段', domain: '领域卡', metric: '指标' };
const scalarFields: Partial<Record<ChangeDocumentType, Record<string, string>>> = {
  domain: { id: 'ID', schema_version: '契约版本', title: '标题', summary: '摘要', status: '状态', aliases: '别名',
    domain: '业务域', tags: '标签', related_cards: '关联卡片', owner: '负责人', body: '正文' },
  metric: { id: 'ID', schema_version: '契约版本', name: '指标名', aliases: '别名', description: '描述', type: '指标类型',
    calculation: '计算口径', expression: '表达式', function_id: '计算函数', operands: '参数', window: '窗口',
    order_by: '排序', direction: '方向', partition_by: '分区字段', where: '筛选条件', conjunction: '组合条件',
    conditions: '条件', operator: '运算符', field_id: '逻辑字段', parent_metric_ids: '父指标',
    formula: '计算公式', kind: '节点类型', metric_id: '引用指标', left: '左操作数', right: '右操作数',
    value: '值', literal: '筛选值', literals: '筛选值列表' },
};

function segmentLabel(type: ChangeDocumentType, segment: string) {
  return scalarFields[type]?.[segment] ?? segment;
}

function describePath(pointer: string, type: ChangeDocumentType, columnName?: string): string {
  let previous: ReturnType<typeof resolveAssetPath>;
  const segments = parseJsonPointer(pointer) ?? [];
  const labels = segments.map((segment, index) => {
    const match = metadata[type]?.resolve(formatJsonPointer(segments.slice(0, index + 1)));
    const label = match?.field !== previous?.field ? match?.field.label ?? segment : segmentLabel(type, segment);
    previous = match;
    return index === 1 && columnName !== undefined ? columnName : label;
  });
  return labels.join(' · ') || '完整文档';
}

function groupChanges(changes: ReviewChange[], type: ChangeDocumentType) {
  const source = metadata[type];
  const groups = new Map<string, { label: string; description?: string; rows: ReviewChange[] }>();
  for (const change of changes) {
    const top = parseJsonPointer(change.path)?.[0];
    const group = source ? source.resolve(change.path)?.group ?? otherGroup
      : { id: top ?? otherGroup.id, label: top ? segmentLabel(type, top) : otherGroup.label, description: undefined };
    let entry = groups.get(group.id);
    if (!entry) {
      entry = { label: group.label, description: group.description, rows: [] };
      groups.set(group.id, entry);
    }
    entry.rows.push(change);
  }
  if (source) {
    return [...source.model.groups, otherGroup].flatMap(({ id }) => {
      const group = groups.get(id);
      return group ? [{ id, ...group }] : [];
    });
  }
  return [...groups].map(([id, group]) => ({ id, ...group }));
}

function kindOf({ before, after }: ReviewChange) {
  return before === undefined ? 'added' : after === undefined ? 'removed' : 'modified';
}

function changeKey(change: ReviewChange) {
  return JSON.stringify([change.path, kindOf(change), change.columnName, change.columnOrder]);
}

function Value({ value }: { value: unknown }) {
  if (value === undefined) return <span>未设置</span>;
  if (typeof value === 'string') return value ? <span>{value}</span> : <code>""</code>;
  return <pre>{JSON.stringify(value, null, 2)}</pre>;
}

export function ReviewComparison({ type, before, after, resultLabel, documents, editor, feedback, focusFeedback = true,
  onLocateDiagnostic }: {
  type: ChangeDocumentType; before?: JsonObject; after: JsonObject; resultLabel: string;
  documents: ReactNode;
  editor?: ReactNode;
  feedback?: { message: string; diagnostics: WorkbenchDiagnostic[] };
  focusFeedback?: boolean;
  onLocateDiagnostic?: (path: string) => void;
}) {
  const groups = useMemo(() => groupChanges(compareSnapshots(before, after, type), type), [before, after, type]);
  const changes = useMemo(() => groups.flatMap(({ rows }) => rows), [groups]);
  const [selection, setSelection] = useState<{ path: string; key?: string }>();
  const groupHeadings = useRef(new Map<string, HTMLTableCellElement>());
  const inspection = useRef<HTMLElement>(null);
  const feedbackPanel = useRef<HTMLElement>(null);
  const selected = selection?.key ? changes.findIndex((change) => changeKey(change) === selection.key) : -1;
  const chosen = changes[selected];
  const removed = chosen && chosen.after === undefined;
  const location = selection && (!selection.key || chosen) ? locateSnapshotPath(after, selection.path, removed) : undefined;
  const diagnostics = feedback?.diagnostics ?? [];
  const scopes = new Map<string, WorkbenchDiagnostic[]>();
  for (const diagnostic of diagnostics) {
    const group = diagnostic.candidate && diagnostic.path ? metadata[type]?.resolve(diagnostic.path)?.group : undefined;
    const key = parseJsonPointer(diagnostic.path ?? '')?.[0];
    const scope = diagnostic.candidate
      ? (metadata[type] ? group?.label : key && (type === 'domain' ? segmentLabel(type, key) : key)) ?? '当前文档'
      : diagnostic.path && diagnostic.path !== '/' ? '目录' : '变更';
    const entries = scopes.get(scope) ?? [];
    entries.push(diagnostic);
    scopes.set(scope, entries);
  }

  useLayoutEffect(() => {
    if (!selection) return;
    inspection.current?.focus({ preventScroll: true });
    inspection.current?.scrollIntoView({ block: 'nearest' });
  }, [selection]);

  useLayoutEffect(() => {
    if (focusFeedback) {
      feedbackPanel.current?.focus({ preventScroll: true });
      feedbackPanel.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [feedback?.message, focusFeedback]);

  const pick = (change: ReviewChange) => setSelection({ path: change.path, key: changeKey(change) });
  const step = (direction: number) => {
    const next = selected === -1 ? (direction > 0 ? 0 : changes.length - 1)
      : (selected + direction + changes.length) % changes.length;
    pick(changes[next]);
  };
  const title = `${documentLabels[type]}前后差异`;
  const navigation = (label: string) => <div className="sw-diff-step" role="group" aria-label={label}>
    <button type="button" onClick={() => step(-1)}>上一处</button>
    <span aria-live="polite">{selected < 0 ? '—' : selected + 1} / {changes.length}</span>
    <button type="button" onClick={() => step(1)}>下一处</button>
  </div>;

  return <div className="sw-review-comparison">
    <div className="sw-review-grid">
      <div className="sw-review-main">
      <section aria-label={title} className="sw-diff">
        <header className="sw-diff-header">
          <h4>{title}</h4>
          {changes.length > 0 && navigation('差异导航')}
        </header>
        {groups.length === 0 ? <p>没有内容变化。</p> : <>
          <nav className="sw-diff-groups" aria-label="差异分区">
            {groups.map(({ id, label, rows }) => <button type="button" key={id} onClick={() => {
              const heading = groupHeadings.current.get(id);
              heading?.focus({ preventScroll: true });
              heading?.scrollIntoView({ block: 'nearest' });
            }}>{label} <span>{rows.length}</span></button>)}
          </nav>
          <table>
            <thead><tr><th scope="col">字段</th><th scope="col">修改前</th><th scope="col">修改后</th></tr></thead>
            {groups.map(({ id, label, description, rows }) => <tbody key={id}>
              <tr><th colSpan={3} scope="rowgroup" title={description} tabIndex={-1} ref={(element) => {
                if (element) groupHeadings.current.set(id, element);
                else groupHeadings.current.delete(id);
              }}>{label}</th></tr>
              {rows.map((change) => {
                const { path, columnName, columnOrder, before, after } = change;
                const kind = kindOf(change);
                const label = describePath(path, type, columnName) + (columnOrder ? '顺序' : '');
                const description = metadata[type]?.resolve(path)?.field.description;
                return <tr key={changeKey(change)}>
                  <th scope="row" title={description}>
                    <button type="button" className="sw-change-link" aria-pressed={chosen === change}
                      onClick={() => pick(change)}>{label}</button>
                    <span className="sw-diff-kind" data-kind={kind}>{changeKinds[kind]}</span>
                  </th>
                  <td data-diff-side={before === undefined ? undefined : 'deleted'}><Value value={before} /></td>
                  <td data-diff-side={after === undefined ? undefined : 'added'}><Value value={after} /></td>
                </tr>;
              })}
            </tbody>)}
          </table>
        </>}
      </section>
      {editor}
      </div>
      <aside className="sw-review-inspector" aria-label="审阅检查">
        <section className="sw-review-location" aria-label={`定位到${resultLabel}`} tabIndex={-1}
          ref={inspection} data-review-path={location?.path}>
          <h4>{resultLabel}</h4>
          {changes.length > 0 && <div className="sw-review-mobile-step">{navigation('定位导航')}</div>}
          {location && selection ? <>
            <p className="sw-review-text"><strong>{describePath(location.path, type,
              location.path === selection.path ? chosen?.columnName : undefined)}</strong>{' '}
              <code>{location.path || '/'}</code></p>
            {location.path !== selection.path && <p role="status" className="sw-review-text sw-review-subdued">
              <code>{selection.path}</code> {removed ? '处的原条目已删除' : '在当前快照中不可用'}，已定位到最近的上级位置。
            </p>}
            <Value value={location.value} />
          </> : <p className="sw-review-text sw-review-subdued">选择差异字段查看对应的只读内容。</p>}
        </section>
        {feedback && <section ref={feedbackPanel} className="sw-review-feedback" aria-label="审阅诊断" role="alert" tabIndex={-1}>
          <h4>审阅诊断</h4>
          {diagnostics.length === 0 ? <p className="sw-review-text">{feedback.message}</p> :
            [...scopes].map(([scope, entries]) => <div key={scope}>
              <strong>{scope}</strong>
              <ul className="sw-review-list">
                {entries.map(({ source, path, message, candidate, columnConflict }, index) => <li key={index} className="sw-review-text">
                  {!candidate && source && <code>{source}{' '}</code>}
                  {candidate && path && path !== '/' && parseJsonPointer(path) ? <button type="button" className="sw-change-link"
                    onClick={() => onLocateDiagnostic ? onLocateDiagnostic(path) : setSelection({ path })}>定位 {path}</button>
                    : path && path !== '/' && <code>{path}</code>}
                  {' '}{message}
                  {columnConflict && <dl className="sw-column-conflict">
                    <div><dt>预期</dt><dd><Value value={columnConflict.before ?? undefined} /></dd></div>
                    <div><dt>当前</dt><dd><Value value={columnConflict.current ?? undefined} /></dd></div>
                    <div><dt>提议</dt><dd><Value value={columnConflict.after ?? undefined} /></dd></div>
                  </dl>}
                </li>)}
              </ul>
            </div>)}
        </section>}
        {documents}
      </aside>
    </div>
  </div>;
}
