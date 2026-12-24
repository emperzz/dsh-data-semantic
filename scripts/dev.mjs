import { randomUUID } from 'node:crypto';
import { access, link, mkdir, readFile, realpath, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { checkEvaluationHome, checkFormalPaths, runtime } from '../packages/semantic-plugin/src/evaluation-environment.ts';

const root = resolve(import.meta.dirname, '..');
const host = '127.0.0.1';
const cli = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const profile = 'semantic-workbench-fullpage';
const plugin = 'dsh-semantic-fullpage';

async function initializeManifest(path, contents) {
  const pending = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(pending, JSON.stringify(contents, null, 2) + '\n', { flag: 'wx' });
    // Publish a complete manifest without replacing an existing profile.
    await link(pending, path);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  } finally {
    try { await unlink(pending); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

async function prepareProfile(home, evaluation) {
  const dir = join(home, 'profiles', profile);
  const bundleDir = await realpath(join(root, 'node_modules', plugin));
  const bundleLink = join(dir, 'node_modules', plugin);
  await mkdir(dirname(bundleLink), { recursive: true });
  try {
    await symlink(bundleDir, bundleLink, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (relative(bundleDir, await realpath(bundleLink)) !== '') {
      throw new Error(`The existing bundle at ${bundleLink} belongs to a different checkout`);
    }
  }

  const manifest = join(dir, 'package.json');
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', plugin];
  await initializeManifest(manifest, {
    name: `dsh-profile-${profile}`,
    private: true,
    dependencies: { [plugin]: `file:${bundleDir.replaceAll('\\', '/')}` },
    dsh: { profile: { bundles } },
  });
  const configured = JSON.parse(await readFile(manifest, 'utf8')).dsh?.profile?.bundles;
  if (!Array.isArray(configured) || bundles.some((bundle) => !configured.includes(bundle)) ||
      (evaluation && JSON.stringify(configured) !== JSON.stringify(bundles))) {
    throw new Error(`Required bundles are missing from ${manifest}`);
  }
}

export async function runWorkbench(evaluation = false) {
  const { values } = parseArgs({ options: {
    port: { type: 'string', default: evaluation ? '0' : '3080' },
    'dump-config': { type: 'boolean' },
    version: { type: 'boolean' },
  } });
  const port = Number(values.port);
  if (!/^\d+$/u.test(values.port) || port > 65535) {
    throw new Error('--port must be an integer from 0 to 65535');
  }

  const home = evaluation ? process.cwd() : resolve(root, process.env.SEMANTIC_DSH_HOME || '.dsh');
  const catalog = evaluation ? join(home, 'knowledge') : resolve(root, process.env.SEMANTIC_CATALOG_ROOT || join(home, 'knowledge'));
  if (evaluation) process.env.SEMANTIC_EVAL_DATASET = checkEvaluationHome(home);
  else checkFormalPaths(home, catalog, join(root, '.semantic-evaluations', 'datasets'));
  process.env.DSH_HOME = home;
  process.env.SEMANTIC_CATALOG_ROOT = catalog;
  process.env.DSH_TELEMETRY_DISABLED = '1';
  process.chdir(evaluation ? home : root);

  let args = ['--version'];
  if (!values.version) {
    if (!values['dump-config']) {
      for (const [packageName, entry] of [['dsh-semantic-plugin', 'host.js'], [plugin, 'client.js']]) {
        try {
          await access(join(root, 'node_modules', packageName, 'lib', entry));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          throw new Error('Missing semantic workbench build. Run npm ci and npm run build first.');
        }
      }
    }
    await prepareProfile(home, evaluation);
    args = ['--profile', profile, '--patch', join(root, 'scripts', evaluation ? 'evaluation.patch.yml' : 'dev.patch.yml')];
    if (values['dump-config']) {
      args.push('--dump-config');
    } else {
      args.push('--host', host, '--port', String(port), '--no-open');
      if (!evaluation) runtime.semanticLauncher = (await import('./evaluation.mjs')).launcher;
    }
  }

  // Run DSH in this process so its shutdown handler owns the listener directly.
  process.argv = [process.execPath, cli, ...args];
  const { runCli } = await import(pathToFileURL(cli).href);
  await runCli();
}

if (import.meta.main) runWorkbench().catch((error) => {
  console.error(`[semantic-workbench] ${error.message}`);
  process.exitCode = 1;
});
