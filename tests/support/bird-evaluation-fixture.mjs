import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export async function birdFixture(t) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'bird-web-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbRoot = join(directory, 'source');
  for (let index = 0; index < 11; index++) {
    const db = 'db' + index;
    await mkdir(join(dbRoot, db), { recursive: true });
    const sqlite = new DatabaseSync(join(dbRoot, db, db + '.sqlite'));
    sqlite.exec('CREATE TABLE sample(value); INSERT INTO sample VALUES (' + index + ')');
    sqlite.close();
  }
  const ids = [37, 1];
  const dataset = join(directory, 'dev.json');
  await writeFile(dataset, JSON.stringify(ids.map((question_id) => ({
    question_id, db_id: 'db0', question: 'Compare <script>fixture</script> for ' + question_id,
    SQL: 'SELECT value FROM sample', evidence: 'private evidence', difficulty: question_id === 37 ? 'simple' : 'moderate',
  }))));
  return { directory, dbRoot, dataset, ids, run: join(directory, 'batch'),
    model: { protocol: 'dsh', provider: 'fixture-provider', name: 'fixture' },
    image: { tag: 'fixture-image', id: 'sha256:' + 'a'.repeat(64) } };
}

export function fixtureAnswer({ paths }, { sql = 'SELECT value FROM sample', database = 'db0/db0.sqlite' } = {}) {
  const args = { database_id: paths.find(({ path }) => path === database).id, sql };
  const text = JSON.stringify(args);
  return {
    status: 'completed', text, submission: args,
    evidence: { protocol: 'dsh', model_requests: 1, usage: { input_tokens: 0, cache_read_input_tokens: 0, requests_with_usage: 1 },
      upstream_response: 'SENTINEL-CREDENTIAL', privatePaths: 'C:\\private\\SENTINEL-PATH',
      tool_calls: [
        { name: 'list_sqlite_databases', status: 'completed' },
        { name: 'query_sqlite', call_id: 'query-1', status: 'completed',
          arguments: { ...args, authorization: 'SENTINEL-CREDENTIAL' } },
      ] },
  };
}
