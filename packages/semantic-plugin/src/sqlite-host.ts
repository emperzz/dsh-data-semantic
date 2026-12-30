import { defineTool, ToolArgsError, type InferArgs, type InferValue, type ParameterSchemaSpec } from '@deepseek-ai/dsh-tools';
import { sqliteLimits, SQLiteSourceError, type SQLiteResult, type SQLiteSources } from 'dsh-semantic-core';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

// The answer image ships this file alone. Load workbench services only in host paths.
export async function sqliteRequest(request: Request, sources: SQLiteSources, evaluationHome?: string): Promise<Response> {
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
  const candidates = async (home: string) => (await import('./evaluation-datasets.ts')).managedDataset(home);
  try {
    if (request.method === 'GET') {
      const id = new URL(request.url).searchParams.get('id');
      if (id !== null) return json(await sources.metadata(id, request.signal));
      const discovery = await sources.list(request.signal);
      if (!evaluationHome) return json(discovery);
      const dataset = await candidates(evaluationHome);
      const { maintenanceSummary } = await import('./maintenance-documents.ts');
      const selected = dataset?.databases.find(name => join(dataset.dbRoot, name, name + '.sqlite') === discovery.source?.path);
      return json({ ...discovery, candidates: dataset?.databases ?? [], maintenance: maintenanceSummary(evaluationHome, dataset),
        selected: dataset && discovery.source?.path === dataset.dbRoot ? '*' : selected });
    }
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return json({ message: '需要 JSON 请求。' }, 415);
    }
    const body: unknown = await request.json().catch(() => undefined);
    if (body && typeof body === 'object' && 'operation' in body) {
      if (evaluationHome && body.operation === 'configure' && 'candidate' in body && typeof body.candidate === 'string' &&
          'percent' in body && Object.keys(body).length === 3) {
        const { configureDocuments } = await import('./maintenance-documents.ts');
        return json(await configureDocuments(evaluationHome, sources, body.candidate, body.percent));
      }
      if (!evaluationHome && body.operation === 'configure' && 'source' in body && Object.keys(body).length === 2) {
        return json(sources.configure(body.source));
      }
      if (body.operation === 'query' && 'id' in body && typeof body.id === 'string' && 'sql' in body &&
          typeof body.sql === 'string' && Object.keys(body).every((key) => ['operation', 'id', 'sql', 'maxRows'].includes(key))) {
        const maxRows = 'maxRows' in body ? body.maxRows : undefined;
        if (maxRows !== undefined && typeof maxRows !== 'number') return json({ message: 'SQLite 行数上限无效。' }, 400);
        return json(await sources.query(body.id, body.sql, { maxRows, signal: request.signal }));
      }
    }
    return json({ message: 'SQLite 请求无效。' }, 400);
  } catch (error) {
    if (error instanceof SQLiteSourceError) return json({ message: error.message }, error.status);
    return json({ message: 'SQLite 服务无法完成请求。' }, 500);
  }
}

const resultSchema = { type: 'object', additionalProperties: true } as const;
const discoveredId = { type: 'string', required: true, description: 'Database ID returned by list_sqlite_databases.' } as const;

type Session = NonNullable<ToolRunContext['agent']>['session'];
type Target = { id: string; ref: string; snapshot: string };
type Grant = { role?: string; targets: Target[]; scope: { database_ids?: string[] } };

export class SQLiteTargets {
  private readonly discoveries = new WeakMap<Session, { targets: Target[]; single: boolean }>();

  private readonly sources: SQLiteSources;
  private readonly batches: Map<string, Grant>;

  constructor(sources: SQLiteSources, batches = new Map<string, Grant>()) {
    this.sources = sources;
    this.batches = batches;
  }

  async list(session: Session, signal: AbortSignal) {
    this.discoveries.delete(session);
    const snapshots = new Map<string, string>();
    const { source, databases, warning } = await this.sources.list(signal, snapshots);
    const targets = databases.map(({ id }) => {
      const snapshot = snapshots.get(id)!;
      const hash = createHash('sha256').update(JSON.stringify([session.id, id, snapshot])).digest('hex');
      return { id, snapshot, ref: 'd_' + String(parseInt(hash.slice(0, 13), 16) % 1e12).padStart(12, '0') };
    });
    if (new Set(targets.map(t => t.ref)).size !== targets.length) throw new Error('数据库短标识冲突，无法定位。');
    const single = source?.kind === 'file' && !warning && targets.length === 1;
    this.discoveries.set(session, { targets, single });
    return { configured: !!source, databases: databases.map(({ path }, i) => ({ id: targets[i].ref, path })),
      ...(single && { single }), ...(warning && { warning }) };
  }

  resolve(session: Session, key?: string) {
    const batch = this.batches.get(session.id);
    if (batch && batch.role !== 'semantic-reviewer') {
      const target = key === undefined ? batch.targets.length === 1 && batch.targets[0]
        : batch.targets.find(t => t.ref === key || t.id === key);
      if (target && batch.scope.database_ids?.includes(target.id)) return target;
      throw new Error('database_id 不在本批授权范围，请使用交接中的完整数据库标识。');
    }
    const scope = this.discoveries.get(session);
    if (key === undefined && scope?.single) return scope.targets[0];
    if (key !== undefined) {
      const target = scope?.targets.find(t => t.ref === key || t.id === key);
      if (target) return target;
      // An explicit ID from an independent review or a published change can
      // identify a current source. Never bypass a session's pinned discovery.
      if (!scope && /^[a-f0-9]{32}:/u.test(key)) return { id: key, ref: key, snapshot: this.sources.currentSnapshotId(key) };
    }
    throw new Error('请用 list_sqlite_databases 重新发现并传入准确的 database_id。');
  }
}

function renderWorkbenchQuery(result: SQLiteResult) {
  if (!result.truncated && result.rows.length === 1 && result.columns.length > 1) {
    const { columns, rows, ...receipt } = result;
    const pairs = columns.map((name, i) => [name, rows[0][i]]);
    const text = JSON.stringify({ ...receipt, pairs });
    // Leave headroom under the pinned DSH inline text budget so pairing cannot force a spill.
    if (text.length <= 48 * 1024 && Buffer.byteLength(text) <= sqliteLimits.resultBytes) return text;
  }
  return JSON.stringify(result);
}

function sqliteTool<const S extends ParameterSchemaSpec>(name: string, title: string, description: string,
  parameters: S, read: (args: InferArgs<S>, signal: AbortSignal, exec: ToolRunContext) => Promise<object>, evidence = false) {
  return defineTool({
    name, description, parameters,
    presentCall: () => ({ card: 'generic', kind: 'read', title }),
    output: {
      schema: resultSchema,
      render: (_args, { query_meta, ...result }) => [{
        type: 'text', text: evidence ? renderWorkbenchQuery(result as SQLiteResult) : JSON.stringify(result),
      }],
      ...(evidence && { presentationMeta: (_args: unknown, result: InferValue<typeof resultSchema>) => result.query_meta }),
    },
    async execute(args, exec) {
      if (!exec.agent?.session.id) throw new Error(`${name} requires a DSH agent session`);
      exec.signal.throwIfAborted();
      const unexpected = Object.keys(args).filter((key) => !Object.hasOwn(parameters, key));
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      return await read(args, exec.signal, exec) as InferValue<typeof resultSchema>;
    },
  });
}

// Maintenance and answer sessions share the same physical schema contract.
export function sqliteTools(sources: SQLiteSources, { workbench = false, targets = new SQLiteTargets(sources) }:
  { workbench?: boolean; targets?: SQLiteTargets } = {}) {
  const database_id = workbench
    ? { type: 'string', description: 'Listed or delegated id. Omit only for single=true or one delegated database.' } as const
    : discoveredId;
  const target = (exec: ToolRunContext, key?: string) => {
    const { id, snapshot } = targets.resolve(exec.agent!.session, key);
    return { id, snapshot, onSnapshot(actual: string) {
      if (snapshot !== actual) throw new Error('SQLite 快照已变化，请重新发现或交接。');
    } };
  };
  const table = { type: 'string', description: 'Exact table or view name, case-sensitive.' } as const;
  return [
    sqliteTool('list_sqlite_databases', '发现 SQLite 数据库',
      workbench ? 'Check path and warning. Short IDs are session-local except formal builder grants. Reviewers rediscover here.' : 'List discovered SQLite databases from the SQLite source configured by the operator. Use a returned ID to read or query one database.',
      {}, async (_args, signal, exec) => {
        if (workbench) return targets.list(exec.agent!.session, signal);
        const { source, databases, warning } = await sources.list(signal);
        return { configured: source !== null, databases, ...(warning && { warning }) };
      }),
    sqliteTool('get_sqlite_schema', '读取 SQLite 结构',
      workbench ? 'Declared columns, keys and views. Pass the unqualified table name or omit to discover all.' :
      'Pass table for one table or view. Omit it to discover or inspect the whole database in one call. ' +
        'Read ordinary tables and views, declared column names and types, primary key positions, and foreign key mappings for one configured SQLite database.',
      { database_id, table }, async ({ database_id, table }, signal, exec) => {
        if (!workbench) return sources.metadata(database_id!, signal, table);
        const { id, onSnapshot } = target(exec, database_id);
        return sources.metadata(id, signal, table, onSnapshot);
      }),
    sqliteTool('query_sqlite', '查询 SQLite',
      workbench ? 'One read-only SELECT, WITH or VALUES. Include only statistics, groups and details needed. No routine profiling. ' +
        'A complete single row may use ordered [column,value] pairs. truncated=false allows SQL LIMIT. ' +
        'Copy query_ref for query_log. Cited SQL and visible results are saved.' :
      'Run a single read-only SQLite SELECT, WITH, or VALUES on one configured database. Refer to the names from get_sqlite_schema and quote identifiers as needed. ' +
      'Returns ordered columns and rows. returned_rows counts the rows included in the response. If rows were omitted, truncated is true and truncation_reason is row_limit or byte_limit.',
      { database_id, sql: { type: 'string', required: true, description: 'One read-only SQLite query.' },
        max_rows: { type: 'integer', description: 'Maximum number of rows, from 1 to 500. Defaults to 100.' } },
      async (args, signal, exec) => {
        const { database_id, sql, max_rows } = args;
        if (!workbench) return sources.query(database_id!, sql, { maxRows: max_rows, signal });
        const { queryReference } = await import('./query-evidence.ts');
        const { id, snapshot: snapshot_id, onSnapshot } = target(exec, database_id);
        const result = await sources.query(id, sql, { maxRows: max_rows, signal, onSnapshot });
        const receipt = queryReference(exec.agent!.session.id, exec.callId, args, id, snapshot_id, result);
        return { ...result, snapshot_id, ...receipt };
      }, workbench),
  ];
}
