import { defineTool, ToolArgsError, type InferArgs, type InferValue, type ParameterSchemaSpec } from '@deepseek-ai/dsh-tools';
import { sqliteLimits, SQLiteSourceError, type SQLiteResult, type SQLiteSources } from 'dsh-semantic-core';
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
const database_id = { type: 'string', required: true, description: 'Database ID returned by list_sqlite_databases.' } as const;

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
      render: (_args, { query_digest, ...result }) => [{
        type: 'text', text: evidence ? renderWorkbenchQuery(result as SQLiteResult) : JSON.stringify(result),
      }],
      ...(evidence && { presentationMeta: (_args: unknown, result: InferValue<typeof resultSchema>) => result.query_digest }),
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
export function sqliteTools(sources: SQLiteSources, { workbench = false }: { workbench?: boolean } = {}) {
  const table = { type: 'string', description: 'Exact table or view name, case-sensitive.' } as const;
  return [
    sqliteTool('list_sqlite_databases', '发现 SQLite 数据库',
      'List discovered SQLite databases from the SQLite source configured by the operator. Use a returned ID to read or query one database.',
      {}, async (_args, signal) => {
        const { source, databases, warning } = await sources.list(signal);
        return { configured: source !== null, databases, ...(warning && { warning }) };
      }),
    sqliteTool('get_sqlite_schema', '读取 SQLite 结构',
      'Pass table for one table or view. Omit it to discover or inspect the whole database in one call. ' +
        'Read ordinary tables and views, declared column names and types, primary key positions, and foreign key mappings for one configured SQLite database.',
      { database_id, table }, async ({ database_id, table }, signal) => sources.metadata(database_id, signal, table)),
    sqliteTool('query_sqlite', '查询 SQLite',
      'Run a single read-only SQLite SELECT, WITH, or VALUES on one configured database. Refer to the names from get_sqlite_schema and quote identifiers as needed. ' +
      (workbench ? 'For a complete single row with multiple columns, returns ordered pairs of [column,value] if they fit, otherwise columns and rows.' : 'Returns ordered columns and rows.') +
      ' returned_rows counts the rows included in the response. If rows were omitted, truncated is true and truncation_reason is row_limit or byte_limit.' +
      (workbench ? ' Skip routine profiling even on first import. Include only statistics, groups and details needed for the question. For a requested count, aggregate on the given condition and stop. Data cannot decide business policy. Copy query_ref (q_ and 12 digits) exactly for query_log evidence. Cited SQL and visible results are saved with the change. Select only needed data. truncated=false does not exclude a SQL LIMIT.' : ''),
      { database_id, sql: { type: 'string', required: true, description: 'One read-only SQLite query.' },
        max_rows: { type: 'integer', description: 'Maximum number of rows, from 1 to 500. Defaults to 100.' } },
      async (args, signal, exec) => {
        const { database_id, sql, max_rows } = args;
        if (!workbench) return sources.query(database_id, sql, { maxRows: max_rows, signal });
        const { queryReference } = await import('./query-evidence.ts');
        let snapshot_id = '';
        const result = await sources.query(database_id, sql, { maxRows: max_rows, signal, onSnapshot: id => { snapshot_id = id; } });
        const receipt = queryReference(exec.agent!.session.id, exec.callId, args, snapshot_id, result);
        return { ...result, snapshot_id, ...receipt };
      }, workbench),
  ];
}
