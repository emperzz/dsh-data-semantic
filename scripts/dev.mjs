import { randomUUID } from 'node:crypto';
import { access, link, mkdir, readFile, realpath, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const host = '127.0.0.1';
const cli = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
// The full-page profile owns its own shell; the panel profile keeps the native
// DSH Web shell and adds the semantic workbench as a side panel.
const profiles = {
  'semantic-workbench-fullpage': 'dsh-semantic-fullpage',
  'semantic-workbench-panel': 'dsh-semantic-plugin',
};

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

async function prepareProfile(home, profile, plugin) {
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
  if (!Array.isArray(configured) || bundles.some((bundle) => !configured.includes(bundle))) {
    throw new Error(`Required bundles are missing from ${manifest}`);
  }
}

try {
  const { values } = parseArgs({ options: {
    port: { type: 'string', default: '3080' },
    profile: { type: 'string', default: 'semantic-workbench-fullpage' },
    'dump-config': { type: 'boolean' },
    version: { type: 'boolean' },
  } });
  const port = Number(values.port);
  if (!/^\d+$/u.test(values.port) || port > 65535) {
    throw new Error('--port must be an integer from 0 to 65535');
  }
  const profile = values.profile;
  const plugin = profiles[profile];
  if (!plugin) {
    throw new Error(`Unknown profile ${profile}; expected one of ${Object.keys(profiles).join(', ')}`);
  }

  const home = resolve(root, process.env.SEMANTIC_DSH_HOME || '.dsh');
  process.env.DSH_HOME = home;
  process.env.SEMANTIC_CATALOG_ROOT = resolve(root, process.env.SEMANTIC_CATALOG_ROOT || join(home, 'knowledge'));
  process.env.DSH_TELEMETRY_DISABLED = '1';
  process.chdir(root);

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
    await prepareProfile(home, profile, plugin);
    args = ['--profile', profile, '--patch', join(root, 'scripts', 'dev.patch.yml')];
    if (values['dump-config']) {
      args.push('--dump-config');
    } else {
      args.push('--host', host, '--port', String(port), '--no-open');
    }
  }

  // Run DSH in this process so its shutdown handler owns the listener directly.
  process.argv = [process.execPath, cli, ...args];
  const { runCli } = await import(pathToFileURL(cli).href);
  await runCli();
} catch (error) {
  console.error(`[semantic-workbench] ${error.message}`);
  process.exitCode = 1;
}
