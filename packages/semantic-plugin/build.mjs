import { copyFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { name } = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
const core = fileURLToPath(new URL('../semantic-core/', import.meta.url));
const schema = join(core, 'schema');
const schemaFiles = (await readdir(schema)).filter((file) => file.endsWith('.schema.json'));
await mkdir('lib/schema', { recursive: true });
await Promise.all(schemaFiles.map((file) => copyFile(join(schema, file), join('lib', 'schema', file))));

await Promise.all([
  build({
    entryPoints: ['src/host.ts'],
    outfile: 'lib/host.js',
    bundle: true,
    packages: 'external',
    alias: { 'dsh-semantic-core': join(core, 'src', 'index.ts') },
    platform: 'node',
    format: 'esm',
    target: 'node24',
  }),
  build({
    entryPoints: ['src/client.tsx'],
    outfile: 'lib/client.js',
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    jsx: 'automatic',
    loader: { '.css': 'text' },
    external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
    banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(name)}, factory: (require) => { const module = { exports: {} };` },
    footer: { js: 'return module.exports; } });' },
  }),
]);
