import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const core = fileURLToPath(new URL('../semantic-core/', import.meta.url));
const schema = join(core, 'schema');
const schemaFiles = (await readdir(schema)).filter((file) => file.endsWith('.schema.json'));
await mkdir('lib/schema', { recursive: true });
await Promise.all(schemaFiles.map((file) => copyFile(join(schema, file), join('lib', 'schema', file))));

await build({
  entryPoints: ['src/host.ts'],
  outfile: 'lib/host.js',
  bundle: true,
  packages: 'external',
  alias: { 'dsh-semantic-core': join(core, 'src', 'index.ts') },
  platform: 'node',
  format: 'esm',
  target: 'node24',
});
