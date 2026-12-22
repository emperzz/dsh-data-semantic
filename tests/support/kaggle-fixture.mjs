import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inventory, datasets } from '../../packages/semantic-plugin/src/evaluation-datasets.ts';
import { kaggleDatabases } from '../../packages/semantic-eval/src/dataset.ts';

export function kaggleFiles() {
  const files = new Map([['DATASETS.md', 'sources'], ['LICENSE.md', 'license']]);
  const tables = [];
  for (const [index, db_id] of kaggleDatabases.entries()) {
    const test = index ? 23 : 24;
    const rows = Array.from({ length: test + (index ? 11 : 10) }, (_, i) => ({
      db_id, question: 'Read sample ' + index + '-' + i, query: 'SELECT value FROM sample', sql: { private: true },
    }));
    const base = 'examples/' + db_id;
    files.set(base + '.json', JSON.stringify(rows));
    files.set(base + '_test.json', JSON.stringify(rows.slice(0, test)));
    files.set(base + '_fewshot.json', JSON.stringify(rows.slice(test)));
    tables.push({ db_id, table_names_original: ['sample'], column_names_original: [[-1, '*'], [0, 'value']],
      db_overview: 'Overview ' + db_id, column_descriptions: ['*', 'Sample value'],
      column_names_manually_normalized_alternative: [[0, 'EXCLUDED_ALIAS']], value_enums: '' });
  }
  files.set('KaggleDBQA_tables.json', JSON.stringify(tables));
  return files;
}

export async function installKaggle(home) {
  const directory = join(dirname(home), 'datasets', 'kaggledbqa');
  const dataset = join(directory, 'examples');
  const dbRoot = join(directory, 'databases');
  await mkdir(dataset, { recursive: true });
  for (const [path, text] of kaggleFiles()) await writeFile(join(directory, path), text);
  for (const [index, name] of kaggleDatabases.entries()) {
    await mkdir(join(dbRoot, name), { recursive: true });
    const db = new DatabaseSync(join(dbRoot, name, name + '.sqlite'));
    db.exec('CREATE TABLE sample(value); INSERT INTO sample VALUES (' + index + ')');
    db.close();
  }
  const publish = () => writeFile(join(directory, '.ready.json'), JSON.stringify({
    id: 'kaggledbqa', version: datasets.kaggledbqa.version, questions: 185, files: inventory(directory),
  }));
  await publish();
  return { directory, dataset, dbRoot, publish };
}
