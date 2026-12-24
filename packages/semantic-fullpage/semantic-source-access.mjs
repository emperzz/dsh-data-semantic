import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat, opendir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const name = 'semantic-source-access';
export const inject = ['tools', 'agents', 'fs', 'workingDirectory'];

const paths = new Map([
  ['read', 'file_path'], ['read_image', 'file_path'], ['glob', 'path'], ['grep', 'path'],
  ['working_directory', 'cd'], ['office_convert', 'input'], ['office_render', 'input'],
  ['office_recalculate', 'input'],
]);
const denied = {
  reason: 'SEMANTIC_SOURCE_DENIED。来源未获授权或无法安全读取。停止查找该材料，请用户在工作区提供获准的可读副本。其他材料请限定在不含链接的工作区子目录。',
  info: { name: 'SemanticSourceError', code: 'SEMANTIC_SOURCE_DENIED' },
};

function within(root, path) {
  const local = relative(root, path);
  return local !== '..' && !local.startsWith('..' + sep) && !isAbsolute(local);
}

// DSH expands ~ for fs but passes search paths verbatim to ripgrep. Reject
// ambiguous spellings before resolving anything outside the workspace.
function localPath(path) {
  if (typeof path !== 'string' || !path.trim() || /[\0\r\n\u202a-\u202e\u2066-\u2069]|^~(?:[\\/]|$)|^[\\/]{2}/u.test(path)) return false;
  if (process.platform === 'win32') {
    const rest = path.replace(/^[a-z]:[\\/]/iu, '');
    if (rest.includes(':') || /^[\\/]/u.test(rest)) return false;
    if (rest.split(/[\\/]/u).some((part) => part !== '.' && part !== '..' &&
      (/[. ]$/u.test(part) || /^(?:con|aux|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)))) return false;
  }
  return true;
}

// The pinned local provider resolves through realpath. Require its physical
// spelling as well as the lexical boundary, including for directory changes.
async function physical(ctx, path, signal) {
  const target = await ctx.fs.resolve(path, { signal });
  if (ctx.fs.processPath(target) !== path) throw new Error('Indirect source path');
  return target;
}

// rg skips nested symlinks but reads hard-linked files. DSH does not expose
// link counts. Inspect metadata only, never follow directory links or read text.
async function searchable(root, signal) {
  // DSH's own tool timeout starts at tools/execute, after this check.
  const budget = AbortSignal.timeout(5_000);
  const directories = [root];
  while (directories.length) {
    signal.throwIfAborted();
    budget.throwIfAborted();
    const directory = directories.pop();
    for await (const entry of await opendir(directory)) {
      signal.throwIfAborted();
      budget.throwIfAborted();
      const child = join(directory, entry.name);
      if (entry.isDirectory()) directories.push(child);
      else if (entry.isFile() && (await lstat(child)).nlink !== 1) return false;
    }
  }
  budget.throwIfAborted();
  return true;
}

// Windows may spell DSH_HOME with a short (8.3) user directory, even
// though the session workspace and fs targets use their long names.
function stores(ctx, state) {
  if (state.stores) return state.stores;
  const dirs = [ctx.get('attachments')?.root, ctx.get('officeKit')?.outputDirectory, ctx.root.get('spillStore')?.root].filter(Boolean);
  state.stores = Promise.all(dirs.map(async (dir) => ({
    path: dir, physical: ctx.fs.processPath(await ctx.fs.resolve(dir, { signal: state.signal })),
  })));
  return state.stores;
}

// Save the provider's version when DSH publishes the resource. The result
// observer is synchronous, so keep the pending stat, never a grant to a parent.
function remember(ctx, state, hostPath, bytes, search = false) {
  if (!hostPath) return;
  const path = ctx.fs.processPathFromHostPath(hostPath);
  if (!path) return;
  const version = resourceVersion(ctx, state, path, bytes).catch(() => undefined);
  state.resources.set(path, { version, search });
}

async function resourceVersion(ctx, state, path, bytes) {
  const store = (await stores(ctx, state)).find((dir) => within(dir.path, path));
  if (!store) return;
  const target = await ctx.fs.resolve(path, { signal: state.signal });
  if (ctx.fs.processPath(target) !== join(store.physical, relative(store.path, path))) return;
  const info = await ctx.fs.stat(target, state.signal);
  if (info?.type === 'file' && (bytes === undefined || info.size === bytes)) return info.version;
}

function attachment(ctx, state, block) {
  const provider = ctx.get('attachments');
  if (!provider) return;
  const ref = block.attachment;
  const hostPath = block.type === 'file' ? provider.fileHostPath(ref) : provider.imageHostPath(ref);
  remember(ctx, state, hostPath, ref.bytes);
}

async function approved(ctx, exec, state, path) {
  // Quoting a path only makes it eligible for a prompt. DSH owns the
  // one-time decision, the cancellation signal and both audit events.
  const exact = new RegExp('(?:^|[^\\w./\\\\-])' + RegExp.escape(path) + '(?=$|[\\s，。？！；、」』）”’"\\x27\\x60<>),;])', 'u');
  if (!state.text.some((text) => exact.test(text))) return false;
  const outcome = await ctx.get('approval')?.request({
    agent: exec.agent, callId: exec.callId, toolName: exec.name, signal: exec.signal,
    reason: '仅允许本次 ' + exec.name + ' 读取工作区外的文件 ' + JSON.stringify(path) + '？',
  });
  return outcome === 'allowed-once';
}

// DSH formats its SpillRef as plain text in the search result. Capture the
// typed receipt at save time instead, scoped to the native search plugins.
// The host still owns storage, naming and cleanup. Model call IDs alone
// cannot identify an invocation, even within one session.
function bindSearchResults(ctx, checked) {
  const active = new AsyncLocalStorage();
  ctx.on('tools/post-execute', (exec, result, next) => {
    if (result.isError || !checked.has(exec) || (exec.name !== 'glob' && exec.name !== 'grep')) return next();
    return active.run(exec, next);
  }, { prepend: true });
  ctx.provide('spillStore', {
    async saveText(input) {
      const store = ctx.root.get('spillStore');
      const ref = await store.saveText(input);
      const exec = active.getStore();
      if (exec && input.owner.sessionId === exec.agent.session.header.id &&
          input.source.kind === 'tool' && input.source.toolName === exec.name && input.source.callId === exec.callId &&
          store.root && isAbsolute(ref.locator) && within(store.root, ref.locator)) {
        checked.get(exec).spill = ref;
      }
      return ref;
    },
  });
}

async function check(ctx, exec, state, cwd) {
  const field = paths.get(exec.name);
  const direct = field === 'file_path' || field === 'input';
  const raw = exec.arguments?.[field] ?? (direct ? undefined : '.');
  const root = exec.agent.session.header.cwd;
  if (!localPath(raw) || !isAbsolute(root) || !isAbsolute(cwd)) return false;
  const { signal } = exec;
  const workspace = await physical(ctx, root, signal);
  // Older sessions can have a persisted cwd outside the workspace. Allow
  // an absolute reset without resolving any tool path against that cwd.
  if (field === 'cd' && raw.replaceAll('/', sep) === root) {
    return (await ctx.fs.stat(workspace, signal))?.type === 'directory';
  }
  if (!within(root, cwd)) return false;
  const path = resolve(cwd, raw);
  const current = root === cwd ? workspace : await physical(ctx, cwd, signal);
  if (!ctx.fs.contains(workspace, current) || (await ctx.fs.stat(current, signal))?.type !== 'directory') return false;

  const resource = state.resources.get(path);
  const privatePaths = (await stores(ctx, state)).flatMap((dir) => [dir.path, dir.physical]);
  const privateFile = privatePaths.some((dir) => within(dir, path));
  const external = !within(root, path);
  if (external || resource || privateFile) {
    if (!isAbsolute(raw) || raw.replaceAll('/', sep) !== path) return false;
    if (resource) {
      if (resource.search ? exec.name !== 'read' && exec.name !== 'grep' : !direct) return false;
      const version = await resource.version;
      return !!version && await resourceVersion(ctx, state, path) === version;
    }
    if (!direct || privateFile || !await approved(ctx, exec, state, raw)) return false;
    const target = await physical(ctx, path, signal);
    return (await ctx.fs.stat(target, signal))?.type === 'file' && (await lstat(path)).nlink === 1;
  }

  // Resolve the original argument, too. POSIX link/.. traversal can differ
  // from path.resolve(), and search runs in a separate local process.
  const target = await ctx.fs.resolve(raw, { cwd, signal });
  if (!ctx.fs.contains(workspace, target) || ctx.fs.processPath(target) !== path) return false;
  const info = await ctx.fs.stat(target, signal);
  if (!info) return true; // Let the original tool report a missing local file.
  if (info.type === 'file') return (await lstat(path)).nlink === 1;
  if (info.type !== 'directory') return false;
  if (field === 'path' && privatePaths.some((dir) => within(path, dir))) return false;
  return exec.name !== 'grep' || searchable(path, signal);
}

export function apply(ctx, { workspaceOnly = false } = {}) {
  // A preset revision is shared by many Agents. Reopening or retrying a turn
  // never reconstructs authority from the transcript.
  const turns = new WeakMap();
  const checked = new WeakMap();
  bindSearchResults(ctx, checked);
  ctx.on('agent/pre-step', async ({ agent, turn, messages, signal }, next) => {
    const decision = await next();
    if (decision.kind === 'reject' || signal.aborted) return decision;
    let state = turns.get(agent);
    if (state?.turn !== turn) {
      state = { turn, signal, text: [], resources: new Map(), failedBinaries: new Set() };
      turns.set(agent, state);
    }
    // DSH labels a delegated prompt as user input. It must not nominate
    // external files for approval or convey the parent's attachment grants.
    if (workspaceOnly || ctx.root.get('semanticInstance')?.isEvaluation) return decision;
    for (const message of messages) {
      if (message.source.kind !== 'user') continue;
      for (const block of message.content) {
        if (block.type === 'text') state.text.push(block.text);
        if (block.type === 'file' || block.type === 'image') attachment(ctx, state, block);
      }
    }
    return decision;
  });

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!paths.has(exec.name)) return next();
    if (exec.signal.aborted) return { kind: 'cancel' };
    const state = turns.get(exec.agent);
    if (!state || state.signal.aborted) return { kind: 'deny', ...denied };
    const decision = await next();
    if (decision.kind === 'deny' || decision.kind === 'cancel') return decision;
    try {
      const cwd = ctx.workingDirectory.get(exec.agent.session);
      if (exec.name === 'grep' && typeof exec.arguments?.path === 'string' &&
          state.failedBinaries.has(resolve(cwd, exec.arguments.path))) {
        return { kind: 'deny', ...denied, reason: 'SEMANTIC_SOURCE_DENIED。该二进制材料已读取失败，停止 grep，请用户补充可读副本。' };
      }
      const allowed = await check(ctx, exec, state, cwd);
      if (exec.signal.aborted) return { kind: 'cancel' };
      if (allowed) {
        checked.set(exec, { state, cwd });
        return decision;
      }
    } catch (error) {
      if (exec.signal.aborted) return { kind: 'cancel' };
      if (exec.name === 'grep' && error?.name === 'TimeoutError') {
        return { kind: 'deny', ...denied, reason: 'SEMANTIC_SOURCE_DENIED。目录检查超时，请指定工作区内的更小目录。' };
      }
      // Provider errors can contain private paths. Fail closed without echoing them.
    }
    return { kind: 'deny', ...denied };
  });

  // Guard runs after all policies, including approval. DSH freezes arguments
  // and supplies the same execution object, even for overlapping calls.
  ctx.tools.guard((exec) => {
    if (!paths.has(exec.name)) return;
    const pass = checked.get(exec);
    if (!pass || pass.state !== turns.get(exec.agent) || pass.state.signal.aborted) return denied;
    const { session } = exec.agent;
    const boundary = ctx.agents.turnBoundaryOf(session);
    if (boundary.openTurnStartSeq === null || boundary.lastTurn !== pass.state.turn ||
        ctx.workingDirectory.get(session) !== pass.cwd) return denied;
  });

  ctx.on('tools/result', (exec, result) => {
    const pass = checked.get(exec);
    if (!pass || pass.state !== turns.get(exec.agent) || pass.state.signal.aborted) return;
    const { state, cwd } = pass;
    if (result.isError) {
      const path = exec.arguments[paths.get(exec.name)];
      if ((exec.name === 'read_image' && /\.(?:png|jpe?g|gif|webp)$/iu.test(path)) ||
          (exec.name.startsWith('office_') && /\.(?:docx?|xlsx?|pptx?|od[stp]|pdf)$/iu.test(path))) {
        state.failedBinaries.add(resolve(cwd, path));
      }
      return;
    }
    if (pass.spill) remember(ctx, state, pass.spill.locator, pass.spill.bytes, true);
    if (exec.name === 'office_convert' || exec.name === 'office_recalculate') {
      const { file, bytes } = result.value;
      const root = ctx.get('officeKit')?.outputDirectory;
      if (root && within(root, file)) remember(ctx, state, file, bytes);
    }
    if (exec.name === 'office_render' || exec.name === 'read_image') {
      for (const block of result.content) if (block.type === 'image') attachment(ctx, state, block);
    }
  });
}
