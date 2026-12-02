import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { loadModelManifest } from '../semantic-core/src/model-manifest.ts';
import { getSchemaBundle } from '../semantic-core/src/validation/load-schema.ts';
import { computeModelCoverage } from '../semantic-core/src/validation/model-coverage.ts';

const sourceModel = fileURLToPath(new URL('../semantic-core/schema/model.json', import.meta.url));

export async function buildClient(modelPath = sourceModel) {
  let model;
  try {
    model = loadModelManifest(modelPath);
  } catch (error) {
    throw new Error(`Cannot build asset metadata from ${modelPath}: ${error.message}`, { cause: error });
  }
  const { coverage } = computeModelCoverage(getSchemaBundle(), model);
  if (coverage.unmapped.length || coverage.stale.length) {
    const problems = [
      coverage.unmapped.length && `missing fields: ${coverage.unmapped.join(', ')}`,
      coverage.stale.length && `unknown fields: ${coverage.stale.join(', ')}`,
    ].filter(Boolean);
    throw new Error(`Cannot build asset metadata from ${modelPath}: ${problems.join('. ')}`);
  }

  const { name } = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
  await build({
    absWorkingDir: fileURLToPath(new URL('./', import.meta.url)),
    entryPoints: ['src/client.tsx'],
    outfile: 'lib/client.js',
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    jsx: 'automatic',
    define: { __SEMANTIC_ASSET_MODEL__: JSON.stringify(model) },
    loader: { '.css': 'text' },
    external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-primitives'],
    banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(name)}, factory: (require) => { const module = { exports: {} };` },
    footer: { js: 'return module.exports; } });' },
  });
}

if (import.meta.main) await buildClient();
