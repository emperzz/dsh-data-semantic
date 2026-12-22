import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, open, readdir, readlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { createInterface } from 'node:readline';
import { SQLiteSources } from 'dsh-semantic-core';
import { profile } from './profile.mjs';
import { descriptionMount, descriptionTool, loadDescriptions } from './descriptions.ts';

const home = '/state/home';
const work = '/state/work';
const root = '/databases';
const maxRequestBytes = 8 * 1024 * 1024;
const emit = (data) => process.stdout.write(JSON.stringify(data) + '\n');

async function exportSession(sessionId) {
  const { Context } = await import('@deepseek-ai/cordis');
  const jsonl = await import('@deepseek-ai/dsh-session-persistence-jsonl');
  const ctx = new Context();
  const backend = ctx.plugin(jsonl, { root: home + '/sessions' });
  try {
    await backend;
    const handle = await ctx.sessionPersistence.open(sessionId, 'read');
    try {
      const { events } = await handle.read();
      const line = JSON.stringify({ type: 'native_session', sessionId, createdAt: handle.header.createdAt, events });
      if (events.length && Buffer.byteLength(line) <= 16 * 1024 * 1024) process.stdout.write(line + '\n');
    } finally { await handle.close(); }
  } finally { await backend.dispose(); }
}

async function blocked(path, flags, codes) {
  try {
    const handle = await open(path, flags);
    await handle.close();
    return false;
  } catch (error) {
    if (!codes.includes(error.code)) throw error;
    return true;
  }
}

async function probe(privatePaths, descriptions, semantic, candidates) {
  const uid = process.getuid();
  const gid = process.getgid();
  const loopbackOnly = Object.keys(networkInterfaces()).every((name) => name === 'lo');
  if (uid !== 65532 || gid !== 65532 || !loopbackOnly) throw new Error('identity');
  await mkdir(home);
  await mkdir(work);
  await writeFile(`${work}/access-probe`, 'ok', { flag: 'wx' });
  if (!(await blocked('/runtime/package.json', 'r+', ['EROFS', 'EACCES', 'EPERM']))) throw new Error('runtime_writable');

  const sqlite = new SQLiteSources(`${home}/probe-source.json`);
  sqlite.configure({ kind: 'directory', path: root });
  const { databases, warning } = await sqlite.list();
  if (warning || !Array.isArray(candidates) || !candidates.length || databases.length !== candidates.length ||
      !databases.every(db => candidates.includes(db.path)) || (await readdir(root)).length !== databases.length) {
    throw new Error('catalog');
  }
  for (const { path } of databases) {
    const [directory, filename] = path.split('/');
    const files = await readdir(`${root}/${directory}`);
    if (files.length !== 1 || files[0] !== filename ||
        !(await blocked(`${root}/${path}`, 'r+', ['EROFS', 'EACCES', 'EPERM']))) throw new Error('snapshot_layout_or_write');
  }

  const unreadable = {};
  let semanticTools = [];
  if (semantic) {
    const { loadSemantic, semanticMount, semanticToolNames } = await import('./semantic-material.ts');
    if (descriptions || semantic.file !== semanticMount ||
        !await blocked(semanticMount, 'r+', ['EROFS', 'EACCES', 'EPERM'])) throw new Error('semantic_layout_or_write');
    loadSemantic(semantic);
    semanticTools = semanticToolNames;
  }
  if (descriptions) {
    const material = loadDescriptions(descriptions);
    if (descriptions.file !== descriptionMount || !await blocked(descriptionMount, 'r+', ['EROFS', 'EACCES', 'EPERM']) ||
        material.databases.length !== databases.length || !databases.every(db => material.databases.some(d => d.id === db.id))) {
      throw new Error('description_layout_or_write');
    }
  }
  for (const [kind, paths] of Object.entries(privatePaths)) {
    for (const path of paths) {
      if (!(await blocked(path, 'r', ['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR']))) throw new Error('private_path_readable');
    }
    unreadable[kind] = paths.length;
  }
  emit({ type: 'probe', uid, gid, workspace_writable: true, runtime_read_only: true, home_fresh: true,
    ...(semantic && { semantic_read_only: true, material_version: semantic.version }),
    ...(descriptions && { descriptions_read_only: true, material_version: descriptions.version }),
    loopback_only: loopbackOnly, network_namespace: await readlink('/proc/self/ns/net'), snapshot_read_only: true, unreadable, databases });
  return semanticTools;
}

const incoming = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();

async function start(config) {
  const semanticTools = await probe(config.privatePaths, config.descriptions, config.semantic, config.candidates);
  let busy = false;
  const relay = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/dsh' || busy) {
      response.writeHead(403).end();
      return;
    }
    busy = true;
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > maxRequestBytes) throw new Error('request_limit');
        chunks.push(chunk);
      }
      emit({ type: 'request', body: Buffer.concat(chunks).toString('utf8') });
      const header = await incoming.next();
      if (header.done) throw new Error('relay_closed');
      const { status } = JSON.parse(header.value);
      if (status !== 200) {
        response.writeHead(status, { 'content-type': 'application/json' }).end('{"error":{"message":"Model gateway rejected the request"}}');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/x-ndjson' });
      for (;;) {
        const result = await incoming.next();
        if (result.done) throw new Error('relay_closed');
        const frame = JSON.parse(result.value);
        if (frame.done) break;
        if (frame.failed) throw new Error('upstream_stream_error');
        // Writes are drained by the model SDK or discarded after it disconnects.
        if (!response.destroyed && !response.write(Buffer.from(frame.data, 'base64'))) {
          await new Promise((resolve) => {
            function ready() {
              response.off('drain', ready);
              response.off('close', ready);
              resolve();
            }
            response.once('drain', ready);
            response.once('close', ready);
          });
        }
      }
      response.end();
    } catch {
      emit({ type: 'relay_error' });
      response.destroy();
    } finally {
      busy = false;
    }
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const patch = '/state/bird-patch.yml';
  await writeFile(patch, JSON.stringify(profile(config, relay.address().port)), { flag: 'wx' });
  const child = spawn(process.execPath, ['/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js', 'headless', '--patch', patch, '--json', '-'], {
    cwd: work,
    env: { PATH: process.env.PATH, HOME: home, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1',
      BIRD_QUERY_REF_KEY: config.queryRefKey,
      // The native loader can load the trusted image binaries in place without an executable temp directory.
      NARB_DISABLE_NATIVE_CACHE: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  child.stdin.end(config.question);
  // The provider and any user data can appear in raw diagnostics. Only structured status leaves the container.
  child.stderr.resume();
  const exit = once(child, 'close');
  let sessionId;
  const reads = new Map();
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event?.type === 'session') {
      sessionId = event.sessionId;
      emit({ type: 'session', sessionId });
    }
    if (event?.type === 'final') {
      const code = event.reason?.error?.code;
      emit({ type: 'final', sessionId: event.sessionId, reason: event.reason?.kind,
        code: typeof code === 'string' && /^[A-Z_0-9]{1,64}$/u.test(code) ? code : undefined, text: event.text });
    }
    if (event?.type === 'tool_call') {
      if (event.tool === descriptionTool) reads.set(event.callId, 'description');
      if (semanticTools.includes(event.tool)) reads.set(event.callId, 'semantic');
      emit({ type: 'tool_call', name: event.tool, callId: event.callId,
        ...((event.tool === 'submit_answer' || reads.has(event.callId)) && { input: event.input }) });
    }
    if (event?.type === 'tool_result') {
      const kind = reads.get(event.callId);
      reads.delete(event.callId);
      emit({ type: 'tool_result', callId: event.callId, status: event.status,
        ...(kind && event.status === 'completed' && { [kind]: event.result }) });
    }
  }
  const [code] = await exit;
  relay.closeAllConnections();
  relay.close();
  emit({ type: 'exit', code });
  if (sessionId) await exportSession(sessionId).catch(() => {});
}

try {
  const first = await incoming.next();
  if (first.done) throw new Error('missing_input');
  await start(JSON.parse(first.value));
} catch {
  emit({ type: 'runner_error' });
  process.exitCode = 1;
} finally {
  process.stdin.destroy();
}
