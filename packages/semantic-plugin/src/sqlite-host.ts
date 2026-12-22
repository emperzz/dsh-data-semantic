import { defineTool, ToolArgsError, type InferArgs, type InferValue, type ParameterSchemaSpec } from '@deepseek-ai/dsh-tools';
import { SQLiteSourceError, type SQLiteSources, type SQLiteMetadata } from 'dsh-semantic-core';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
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
      const selected = dataset?.databases.find(name => join(dataset.dbRoot, name, name + '.sqlite') === discovery.source?.path);
      return json({ ...discovery, candidates: dataset?.databases ?? [],
        selected: dataset && discovery.source?.path === dataset.dbRoot ? '*' : selected });
    }
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return json({ message: '需要 JSON 请求。' }, 415);
    }
    const body: unknown = await request.json().catch(() => undefined);
    if (body && typeof body === 'object' && 'operation' in body) {
      if (evaluationHome && body.operation === 'configure' && 'candidate' in body && typeof body.candidate === 'string' &&
          Object.keys(body).length === 2) {
        const dataset = await candidates(evaluationHome);
        const name = body.candidate;
        if (!dataset || (name !== '*' && !dataset.databases.includes(name))) {
          throw new SQLiteSourceError(422, '评测候选库不可用，请重新扫描。');
        }
        return json(sources.configure(name === '*' ? { kind: 'directory', path: dataset.dbRoot }
          : { kind: 'file', path: join(dataset.dbRoot, name, name + '.sqlite') }));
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
const database_id = { type: 'string', required: true, description: 'Database ID returned by list_sqlite_databases.' } as const;

function sqliteTool<const S extends ParameterSchemaSpec>(name: string, title: string, description: string,
  parameters: S, read: (args: InferArgs<S>, signal: AbortSignal, exec: ToolRunContext) => Promise<object>) {
  return defineTool({
    name, description, parameters,
    presentCall: () => ({ card: 'generic', kind: 'read', title }),
    output: { schema: resultSchema, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    async execute(args, exec) {
      if (!exec.agent?.session.id) throw new Error(`${name} requires a DSH agent session`);
      exec.signal.throwIfAborted();
      const unexpected = Object.keys(args).filter((key) => !Object.hasOwn(parameters, key));
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      return await read(args, exec.signal, exec) as InferValue<typeof resultSchema>;
    },
  });
}

// The headless evaluation contract shares these tools and keeps its original schema.
export function sqliteTools(sources: SQLiteSources, { tableFilter = false, workbench = false, documentation }: {
  tableFilter?: boolean; workbench?: boolean;
  documentation?: (id: string, metadata: SQLiteMetadata, signal: AbortSignal) => Promise<object>;
} = {}) {
  const table = { type: 'string', description: 'Exact table or view name, case-sensitive.' } as const;
  return [
    sqliteTool('list_sqlite_databases', '发现 SQLite 数据库',
      'List discovered SQLite databases from the SQLite source configured by the operator. Use a returned ID to read or query one database.',
      {}, async (_args, signal) => {
        const { source, databases, warning } = await sources.list(signal);
        return { configured: source !== null, databases, ...(warning && { warning }) };
      }),
    sqliteTool('get_sqlite_schema', '读取 SQLite 结构',
      (tableFilter ? 'Pass table for one table or view. Omit it to discover or inspect the whole database in one call. ' : '') +
        'Read ordinary tables and views, declared column names and types, primary key positions, and foreign key mappings for one configured SQLite database.' +
        (documentation ? ' Includes filtered source documentation for the authorized database. Verify it against SQLite.' : ''),
      { database_id, ...(tableFilter && { table }) },
      async ({ database_id, table }, signal) => {
        const metadata = await sources.metadata(database_id, signal, table);
        return documentation ? { ...metadata, documentation: await documentation(database_id, metadata, signal) } : metadata;
      }),
    sqliteTool('query_sqlite', '查询 SQLite',
      'Run a single read-only SQLite SELECT, WITH, or VALUES on one configured database. Refer to the names from get_sqlite_schema and quote identifiers as needed. Returns ordered columns and rows. returned_rows counts the rows included in the response. If rows were omitted, truncated is true and truncation_reason is row_limit or byte_limit.' +
      (workbench ? ' Use the returned query_ref for query_log evidence, never copy SQL. Only visible rows count. truncated=false does not exclude a SQL LIMIT.' : ''),
      { database_id, sql: { type: 'string', required: true, description: 'One read-only SQLite query.' },
        max_rows: { type: 'integer', description: 'Maximum number of rows, from 1 to 500. Defaults to 100.' } },
      async (args, signal, exec) => {
        const { database_id, sql, max_rows } = args;
        if (!workbench) return sources.query(database_id, sql, { maxRows: max_rows, signal });
        const { queryReference } = await import('./query-evidence.ts');
        let snapshot_id = '';
        const result = await sources.query(database_id, sql, { maxRows: max_rows, signal, onSnapshot: id => { snapshot_id = id; } });
        const query_ref = queryReference(exec.agent!.session.id, exec.callId, args, snapshot_id, result);
        return { ...result, snapshot_id, query_ref };
      }),
  ];
}
