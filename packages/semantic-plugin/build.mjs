import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { knowledgeContractExamples } from '../semantic-core/src/validation/knowledge-contract.ts';

const core = fileURLToPath(new URL('../semantic-core/', import.meta.url));
const schema = join(core, 'schema');
const schemaFiles = (await readdir(schema)).filter((file) => file.endsWith('.schema.json'));
const resources = [...schemaFiles, 'model.json', 'field-model.json', ...Object.values(knowledgeContractExamples)];
await Promise.all(resources.map(async (file) => {
  const target = join('lib', 'schema', file);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(schema, file), target);
}));

await mkdir(join('lib', 'skills'), { recursive: true });
await Promise.all((await readdir('skills')).filter((file) => file.endsWith('.md')).map((file) =>
  copyFile(join('skills', file), join('lib', 'skills', file))));

await build({
  entryPoints: {
    host: 'src/host.ts',
    'proposal-batch-worker': 'src/proposal-batch-worker.ts',
    'evaluation-worker': 'src/evaluation-worker.ts',
    'evaluation-report-worker': 'src/evaluation-report-worker.ts',
    'sqlite-worker': join(core, 'src', 'sqlite', 'worker.ts'),
  },
  outdir: 'lib',
  bundle: true,
  packages: 'external',
  alias: { 'dsh-semantic-core': join(core, 'src', 'index.ts') },
  platform: 'node',
  format: 'esm',
  target: 'node24',
});
