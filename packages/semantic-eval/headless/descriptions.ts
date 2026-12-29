import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DescriptionMaterial, DescriptionRecord } from '../src/descriptions.ts';

export const descriptionMount = '/bird-descriptions.json';
export type DescriptionBinding = { file: string; sha256: string };
const contentFields = ['column_name', 'column_description', 'data_format', 'value_description'] as const;

export function hasDescription(row: DescriptionRecord) {
  return contentFields.some(key => row[key].trim());
}

export function loadDescriptions({ file, sha256 }: DescriptionBinding): DescriptionMaterial {
  const bytes = readFileSync(file);
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('description_digest');
  return JSON.parse(bytes.toString('utf8'));
}

export function writeDocuments(directory: string, material: DescriptionMaterial, selected?: string) {
  mkdirSync(directory, { recursive: true });
  const index: string[] = [];
  const paths = ['index.md'];
  let usable = false;
  for (const [i, database] of material.databases.entries()) {
    const db = database.id.split(':').at(-1)!.split('/')[0];
    if (selected && db !== selected) continue;
    const folder = 'db-' + i;
    mkdirSync(join(directory, folder));
    index.push('# ' + db);
    if (database.overview) {
      index.push(database.overview);
      usable = true;
    }
    for (const [j, table] of database.tables.entries()) {
      const name = folder + '/table-' + j + '.md';
      const lines = ['# ' + db + '.' + table.name];
      for (const row of table.records.filter(hasDescription)) {
        usable = true;
        lines.push('## ' + row.column);
        for (const key of contentFields) {
          const value = row[key];
          if (value.trim()) lines.push(material.kind === 'bird-dev' ? key + ': ' + value : value);
        }
        lines.push('Source: ' + row.source + ' · ' + row.record);
      }
      writeFileSync(join(directory, name), lines.join('\n\n'), { flag: 'wx', mode: 0o444 });
      index.push(table.name + ' — ' + name);
      paths.push(name);
    }
  }
  if (!usable) index.unshift('当前范围没有可核实的业务说明。');
  writeFileSync(join(directory, 'index.md'), index.join('\n\n'), { flag: 'wx', mode: 0o444 });
  return paths;
}
