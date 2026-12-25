import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { SQLiteDiscovery, SQLiteMetadata, SQLiteRelation, SQLiteResult, SQLiteSource, SQLiteValue } from 'dsh-semantic-core';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSelection } from '../../semantic-plugin/src/browser-state.ts';
import { requestWorkbench, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { sqlitePath, type MaintenanceSummary } from '../../semantic-plugin/src/sqlite-api.ts';
import { defaultMaintenancePercent, maintenanceCount, validMaintenancePercent } from '../../semantic-eval/src/maintenance-percent.ts';

const emptySource: SQLiteSource = { kind: 'file', path: '' };

function post<Value>(data: object, signal?: AbortSignal) {
  return requestWorkbench<Value>(new URL(sqlitePath, document.baseURI), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal,
  });
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'SQLite 服务无法完成请求。';
}

function MaintenancePreview({ candidate, percent, totals }: {
  candidate: string; percent: number; totals: Record<string, number>;
}) {
  const rows = Object.entries(totals).filter(([name]) => candidate === '*' || name === candidate)
    .map(([name, total]) => ({ name, total, count: maintenanceCount(total, percent) }));
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const count = rows.reduce((sum, row) => sum + row.count, 0);
  return <div className="sw-column-table sw-maintenance-preview">
    <table aria-label="维护问答划分预览">
      <thead><tr><th scope="col">拟授权数据库</th><th scope="col">维护题</th><th scope="col">留出题</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.name}>
        <th scope="row">{row.name}</th><td>{row.count}</td><td>{row.total - row.count}</td>
      </tr>)}</tbody>
      <tfoot><tr><th scope="row">合计</th><td>{count}</td><td>{total - count}</td></tr></tfoot>
    </table>
  </div>;
}

export function SQLiteSourcesPane({ dataset }: { dataset?: string }) {
  const [revision, setRevision] = useState(0);
  const discovery = useWorkbenchQuery<SQLiteDiscovery & {
    candidates?: string[]; selected?: string; maintenance?: MaintenanceSummary;
  }>(sqlitePath, revision, undefined, true);
  const [candidate, setCandidate] = useState('');
  const [ratio, setRatio] = useState(String(defaultMaintenancePercent));
  const maintenance = discovery.data?.maintenance;
  const percent = ratio === '' ? NaN : Number(ratio);
  const invalid = !validMaintenancePercent(percent);
  const decreasing = maintenance && maintenance.exposed > 0 && percent < maintenance.percent;
  const candidates = discovery.data?.candidates ?? [];
  useEffect(() => {
    setCandidate(discovery.data?.selected ?? '');
    setRatio(String(maintenance?.percent ?? defaultMaintenancePercent));
  }, [discovery.data, maintenance]);
  const [draft, setDraft] = useState(emptySource);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ error?: string; status?: string }>({});
  const [saved, selectDatabase] = useSelection('sqlite-database');
  const sourcePath = discovery.data?.source?.path;
  const sourceKind = discovery.data?.source?.kind;
  const databases = discovery.data?.databases ?? [];
  const database = databases.find(({ id }) => id === saved) ?? databases[0];
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    if (sourcePath !== undefined && sourceKind !== undefined) setDraft({ kind: sourceKind, path: sourcePath });
  }, [sourcePath, sourceKind]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setFeedback({});
    try {
      if (dataset) await post({ operation: 'configure', candidate, percent });
      else setDraft(await post<SQLiteSource>({ operation: 'configure', source: draft }));
      setFeedback({ status: '已保存数据源。' });
      refresh();
    } catch (error) {
      setFeedback({ error: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  }

  return <section className="sw-page sw-sqlite" aria-label="SQLite 数据源">
    <header className="sw-page-title"><h2>SQLite 数据源</h2></header>
    <div className="sw-sqlite-source sw-index">
      <form className="sw-sqlite-form" onSubmit={save}>
        {dataset ? <><label className="sw-field">{dataset} 维护范围
          <select value={candidate} disabled={saving || discovery.refreshing || !candidates.length}
            onChange={event => { setCandidate(event.target.value); setFeedback({}); }}>
            <option value="">{discovery.data?.source ? '撤销数据库授权' : '不授权数据库，仅保存比例'}</option>
            {candidates.map(name => <option key={name} value={name}>{name}</option>)}
            {!!candidates.length && <option value="*">全部 {candidates.length} 个候选库</option>}
          </select>
        </label>
        <label className="sw-field sw-maintenance-percent">维护问答比例（%）
          <input type="number" required min={0} max={100} step={1} value={ratio}
            disabled={saving || discovery.refreshing || !maintenance} aria-describedby="sw-sqlite-path-help"
            onChange={event => { setRatio(event.target.value); setFeedback({}); }} />
        </label></> : <><label className="sw-field">来源类型
          <select value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as SQLiteSource['kind'] })} disabled={saving}>
            <option value="file">单个文件</option><option value="directory">目录（递归发现）</option>
          </select>
        </label>
        <label className="sw-field">宿主绝对路径
          <input type="text" required value={draft.path} onChange={(event) => setDraft({ ...draft, path: event.target.value })}
            spellCheck={false} disabled={saving} aria-describedby="sw-sqlite-path-help" />
        </label></>}
        <Button size="sm" type="submit" variant="primary" disabled={saving || (!!dataset &&
          (!maintenance || discovery.refreshing || !!discovery.error || invalid || decreasing || (!!candidate && !maintenance.totals)))}>
          {saving ? '保存中…' : '保存数据源'}</Button>
        {dataset && !discovery.data?.source && <Button size="sm" type="button" variant="outline" onClick={refresh}>重新扫描</Button>}
      </form>
      <p id="sw-sqlite-path-help" className="sw-field-description">{dataset
        ? !candidates.length ? '可先保存比例。请在正式工作台的「评测」中下载数据集，再重新扫描。'
          : !candidate ? '保存后不授权任何数据库、业务文档或维护问答。'
          : '保存后，维护和复核模型可查阅所选库及业务文档' + (percent > 0
            ? '，以及维护题的题干、参考 SQL' + (dataset === 'KaggleDBQA' ? '' : ' 和已有 evidence 提示') + '。'
            : '，不提供问答。') + '各库独立四舍五入。留出题不向维护端开放，答题仍使用全部候选库。'
        : '填写运行 DSH 的机器上的路径，并使用读取期间保持稳定的 SQLite 快照。'}</p>
      {maintenance && <>
        {candidate && !invalid && !decreasing && maintenance.totals &&
          <MaintenancePreview candidate={candidate} percent={percent} totals={maintenance.totals} />}
        <p className="sw-field-description">本环境累计开放 {maintenance.exposed} 题。保存授权即计入，换库或撤销不清除历史和已有知识。
          更改后请新开会话。已开放问答后，只能按原划分扩大比例。</p>
        {invalid && <p className="sw-error" role="alert">请输入 0 到 100 的整数。</p>}
        {decreasing && <p className="sw-error" role="alert">已开放过问答，比例不能低于 {maintenance.percent}%。降低比例需要干净环境。</p>}
        {maintenance.warning && <p className="sw-error" role="alert">{maintenance.warning}</p>}
      </>}
      {(feedback.error || discovery.error) && <p className="sw-error" role="alert">{feedback.error ?? discovery.error}</p>}
      {feedback.status && <p className="sw-field-description" role="status">{feedback.status}</p>}
      {discovery.data && !discovery.data.source && <p className="sw-loading">尚未配置 SQLite 数据源。</p>}
      {discovery.refreshing && <p className="sw-loading" role="status">正在发现 SQLite 数据库…</p>}
      {discovery.data?.warning && <p className="sw-error" role="alert">{discovery.data.warning}</p>}
      {discovery.data?.source && <div className="sw-sqlite-form sw-sqlite-databases">
        <label className="sw-field">目标数据库
          <select value={database?.id ?? ''} onChange={(event) => selectDatabase(event.target.value)}
            disabled={!database || discovery.refreshing || saving}>
            {!database && <option value="">未发现 SQLite 数据库</option>}
            {databases.map(({ id, path }) => <option value={id} key={id}>{path}</option>)}
          </select>
        </label>
        <Button size="sm" type="button" variant="outline" onClick={refresh} disabled={saving || discovery.refreshing}>重新扫描</Button>
      </div>}
    </div>
    {database && <SQLiteDatabasePane key={database.id} id={database.id} revision={revision} />}
  </section>;
}

function SQLiteDatabasePane({ id, revision }: { id: string; revision: number }) {
  const metadata = useWorkbenchQuery<SQLiteMetadata>(sqlitePath, revision, id);
  const [name, setName] = useState('');
  const relations = metadata.data?.relations ?? [];
  const relation = relations.find((item) => item.name === name) ?? relations[0];

  return <div className="sw-sqlite-database">
    <section className="sw-index" aria-label="数据库结构">
      <h3>数据库结构</h3>
      {metadata.error && <p className="sw-error" role="alert">{metadata.error}</p>}
      {!metadata.data && !metadata.error && <p className="sw-loading" role="status">正在读取结构…</p>}
      {metadata.data && !relation && <p className="sw-loading">没有可读取的表或视图。</p>}
      {relation && <>
        <label className="sw-field">表或视图
          <select value={relation.name} onChange={(event) => setName(event.target.value)}>
            {relations.map(({ name, kind }) => <option value={name} key={name}>{kind === 'table' ? '表' : '视图'} · {name}</option>)}
          </select>
        </label>
        {relation.error ? <p className="sw-error" role="alert">{relation.error}</p> : <SQLiteRelationDetail relation={relation} />}
      </>}
    </section>
    <SQLiteQuery id={id} />
  </div>;
}

function SQLiteRelationDetail({ relation }: { relation: SQLiteRelation }) {
  return <>
    <div className="sw-column-table sw-sqlite-table" tabIndex={0} role="region" aria-label="列结构">
      <table aria-label="列结构"><thead><tr>
        <th scope="col">列名</th><th scope="col">声明类型</th><th scope="col">约束与默认值</th>
      </tr></thead><tbody>{relation.columns.map((column) => <tr key={column.name}>
        <th scope="row"><code>{column.name}</code></th><td><code>{column.type || '—'}</code></td>
        <td>{column.primaryKeyPosition > 0 && <div>主键 {column.primaryKeyPosition}</div>}
          {column.notNull && <div>NOT NULL</div>}
          {column.generated && <div>{column.generated === 'virtual' ? '虚拟生成列' : '存储生成列'}</div>}
          {column.defaultValue !== null && <div>默认 <code>{column.defaultValue}</code></div>}
        </td>
      </tr>)}</tbody></table>
    </div>
    {relation.foreignKeys.length > 0 && <>
      <h4>外键</h4>
      <ul className="sw-sqlite-keys">{relation.foreignKeys.map((key) => <li key={key.id}>
        <code>{key.columns.map(({ from }) => from).join(', ')}</code> → <code>{key.table}</code>
        {key.columns.some(({ to }) => to !== null) ? <>（<code>{key.columns.map(({ to }) => to).join(', ')}</code>）</> : '（主键）'}
        <small>ON UPDATE {key.onUpdate} · ON DELETE {key.onDelete}</small>
      </li>)}</ul>
    </>}
  </>;
}

function SQLiteQuery({ id }: { id: string }) {
  const [sql, setSql] = useState('');
  const [state, setState] = useState<{ result?: SQLiteResult; error?: string; running?: boolean }>({});
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);

  async function execute(event: FormEvent) {
    event.preventDefault();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState({ running: true });
    try {
      const result = await post<SQLiteResult>({ operation: 'query', id, sql }, controller.signal);
      if (!controller.signal.aborted) setState({ result });
    } catch (error) {
      if (!controller.signal.aborted) setState({ error: errorMessage(error) });
    }
  }

  return <section className="sw-sheet sw-sqlite-console" aria-label="SQL 查询">
    <form className="sw-form" onSubmit={execute}>
      <label className="sw-field">只读 SQL
        <textarea required value={sql} rows={5} spellCheck={false} maxLength={20_000} placeholder="SELECT …"
          onChange={(event) => setSql(event.target.value)} />
      </label>
      <div className="sw-actions"><Button size="sm" type="submit" variant="primary" disabled={!sql.trim() || state.running}>
        {state.running ? '查询中…' : '运行查询'}
      </Button></div>
    </form>
    {state.error && <p className="sw-error" role="alert">{state.error}</p>}
    {state.result && <SQLiteResults result={state.result} />}
  </section>;
}

function cellText(cell: SQLiteValue) {
  if (cell === null) return 'NULL';
  if (typeof cell !== 'object') return String(cell);
  return cell.type === 'blob' ? `X'${cell.hex}'` : cell.value;
}

function SQLiteResults({ result }: { result: SQLiteResult }) {
  return <div className="sw-sqlite-results">
    <p role="status">{result.rows.length} 行{result.truncated && ' · 结果已截断'}</p>
    <div className="sw-column-table sw-sqlite-table" tabIndex={0} role="region" aria-label="查询结果">
      <table aria-label="查询结果"><thead><tr>{result.columns.map((column, index) =>
        <th key={index} scope="col"><code>{column}</code></th>)}</tr></thead>
        <tbody>{result.rows.map((row, index) => <tr key={index}>{row.map((cell, cellIndex) =>
          <td key={cellIndex} data-null={cell === null || undefined}>{cellText(cell)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  </div>;
}
