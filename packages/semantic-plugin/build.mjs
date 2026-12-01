import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const { name } = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));

await Promise.all([
  build({
    entryPoints: ['src/host.ts'],
    outfile: 'lib/host.js',
    bundle: true,
    packages: 'external',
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
    external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
    banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(name)}, factory: (require) => { const module = { exports: {} };` },
    footer: { js: 'return module.exports; } });' },
  }),
]);
