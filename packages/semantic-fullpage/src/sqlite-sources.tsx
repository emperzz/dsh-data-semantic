import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { SQLiteDiscovery, SQLiteMetadata, SQLiteRelation, SQLiteResult, SQLiteSource, SQLiteValue } from 'dsh-semantic-core';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSelection } from '../../semantic-plugin/src/browser-state.ts';
import { requestWorkbench, useWorkbenchQuery } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { sqlitePath } from '../../semantic-plugin/src/sqlite-api.ts';

const emptySource: SQLiteSource = { kind: 'file', path: '' };

function post<Value>(data: object, signal?: AbortSignal) {
  return requestWorkbench<Value>(new URL(sqlitePath, document.baseURI), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal,
  });
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'SQLite 服务无法完成请求。';
}

export function SQLiteSourcesPane({ dataset }: { dataset?: string }) {
  const [revision, setRevision] = useState(0);
  const discovery = useWorkbenchQuery<SQLiteDiscovery & { candidates?: string[]; selected?: string }>(sqlitePath, revision, undefined, true);
  const [candidate, setCandidate] = useState('');
  const candidates = discovery.data?.candidates ?? [];
  useEffect(() => { setCandidate(discovery.data?.selected ?? ''); }, [discovery.data?.selected]);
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
      setDraft(await post<SQLiteSource>(dataset ? { operation: 'configure', candidate } : { operation: 'configure', source: draft }));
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
        {dataset ? <label className="sw-field">{dataset} 维护范围
          <select required value={candidate} disabled={saving || !candidates.length} onChange={event => setCandidate(event.target.value)}>
            <option value="">{candidates.length ? '选择授权的候选库' : dataset + ' 未就绪'}</option>
            {candidates.map(name => <option key={name} value={name}>{name}</option>)}
            {!!candidates.length && <option value="*">全部 {candidates.length} 个候选库</option>}
          </select>
        </label> : <><label className="sw-field">来源类型
          <select value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as SQLiteSource['kind'] })} disabled={saving}>
            <option value="file">单个文件</option><option value="directory">目录（递归发现）</option>
          </select>
        </label>
        <label className="sw-field">宿主绝对路径
          <input type="text" required value={draft.path} onChange={(event) => setDraft({ ...draft, path: event.target.value })}
            spellCheck={false} disabled={saving} aria-describedby="sw-sqlite-path-help" />
        </label></>}
        <Button size="sm" type="submit" variant="primary" disabled={saving || (!!dataset && (!candidate || !candidates.length))}>
          {saving ? '保存中…' : '保存数据源'}</Button>
        {dataset && !discovery.data?.source && <Button size="sm" type="button" variant="outline" onClick={refresh}>重新扫描</Button>}
      </form>
      <p id="sw-sqlite-path-help" className="sw-field-description">{dataset
        ? candidates.length ? '仅授权维护所需的库。更改后请新开会话，答题始终使用全部候选库。' + (dataset === 'KaggleDBQA' ? '维护助手查看结构时可同时读取所选库的业务说明。' : '') : '请先在正式工作台的「评测」中下载该数据集，再重新扫描。'
        : '填写运行 DSH 的机器上的路径，并使用读取期间保持稳定的 SQLite 快照。'}</p>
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
