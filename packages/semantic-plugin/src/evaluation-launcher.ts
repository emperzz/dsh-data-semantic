import { randomUUID } from 'node:crypto';
import { lstatSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-host-webserver';
import type {} from '@deepseek-ai/dsh-client-connection';
import { evaluationControlPath, evaluationNonce, datasetsPath, environmentsPath, isDatasetId, type EvaluationEnvironment } from './evaluation-api.ts';
import { datasets } from './evaluation-datasets.ts';
import { DatasetDownloads } from './dataset-download.ts';
import { runtime } from './evaluation-environment.ts';
import { isStrategy } from '../../semantic-eval/src/strategies.ts';

const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

// Admission and stop both run synchronously on the host. Cancellation does
// not release an admission until the tool (including its worker) has settled.
export class EvaluationWrites {
  stopping = false;
  #active = 0;
  #drained = Promise.withResolvers<void>();

  beginStop() {
    if (this.stopping || this.#active) return false;
    this.stopping = true;
    return true;
  }

  async close() {
    this.stopping = true;
    if (this.#active) await this.#drained.promise;
  }

  async run<T>(operation: () => T | Promise<T>) {
    if (this.stopping) throw new Error('评测环境正在停止。');
    this.#active++;
    try { return await operation(); }
    finally {
      this.#active--;
      if (!this.#active && this.stopping) this.#drained.resolve();
    }
  }

  tool(tool: ToolDefinition): ToolDefinition {
    return { ...tool, execute: (args, exec) => this.run(() => tool.execute(args, exec)) };
  }

  async request(request: Request, operation: () => Response | Promise<Response>) {
    if (request.method !== 'POST') return operation();
    if (this.stopping) return json({ message: '评测环境正在停止。' }, 503);
    return this.run(operation);
  }
}

function localListener(ctx: Context) {
  const url = new URL(ctx.webServer.getOrigin());
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('评测环境管理仅支持本机监听。');
  return url;
}

function diagnostic(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'EVAL_LAUNCH'
    ? error.message : '请检查评测目录、环境标记和访问权限，再刷新重试。';
}

// Exact connection routes already require a DSH owner. Also require the actual
// loopback authority and same-origin browser commands, even with trustedHosts.
export function registerEnvironmentList(ctx: Context) {
  const launcher = runtime.semanticLauncher;
  if (!launcher) return;
  ctx.inject(['webServer'], scope => {
    const { origin, host } = localListener(scope);
    const downloads = new DatasetDownloads(launcher.datasets);
    for (const path of [environmentsPath, datasetsPath]) scope.connection.fetch.register({
      path: '/' + path, methods: ['GET', 'POST'], requestBody: 'buffered',
      async fetch(request) {
        if (request.headers.get('host') !== host ||
            (request.headers.has('origin') && request.headers.get('origin') !== origin) ||
            (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')) {
          return json({ message: '仅限本机工作台所有者。' }, 403);
        }
        const invalid = () => json({ message: '无效的评测环境操作。' }, 400);
        if (new URL(request.url).search) return invalid();
        if (request.method === 'GET') {
          if (path === datasetsPath) return json(Object.values(datasets).map(({ id }) => downloads.status(id)));
          return json(await Promise.all(Object.values(datasets).map(async ({ id, label }): Promise<EvaluationEnvironment> => {
            try { return { id, label, ...await launcher.status(id) }; }
            catch (error) { return { id, label, state: 'failed', message: diagnostic(error) }; }
          })));
        }
        if (request.headers.get('origin') !== origin || request.headers.get('content-type') !== 'application/json') return invalid();
        const body = await request.json().catch(() => null);
        if (path === datasetsPath) {
          const dataset = Object.values(datasets).find(item => item.id === body?.id);
          if (!dataset || body.action !== 'download' || Object.keys(body).length !== 2) return invalid();
          try {
            downloads.start(dataset.id);
            return json(downloads.status(dataset.id), 202);
          } catch { return json({ message: '无法准备数据集，请检查受管目录和写入权限。' }, 409); }
        }
        if (!isDatasetId(body?.id)) return invalid();
        try {
          if (body.action === 'enter' && Object.keys(body).length === 2) return json(await launcher.enter(body.id));
          if (body.action === 'reset-last' && Object.keys(body).length === 2) return json(await launcher.reset(body.id));
          if (body.scope === 'knowledge' || body.scope === 'results' || isStrategy(body.scope)) {
            if (body.action === 'reset-preview' && Object.keys(body).length === 3) {
              return json(await launcher.reset(body.id, body.scope));
            }
            if (body.action === 'reset-confirm' && Object.keys(body).length === 4 &&
                typeof body.operation === 'string' && evaluationNonce.test(body.operation)) {
              return json(await launcher.reset(body.id, body.scope, body.operation));
            }
          }
          if (body.action === 'stop' && Object.keys(body).length === 3 &&
              typeof body.revision === 'string' && evaluationNonce.test(body.revision)) {
            await launcher.stop(body.id, body.revision);
            return json({ stopped: true });
          }
          return invalid();
        } catch (error) {
          const timedOut = error instanceof Error && 'timeout' in error && error.timeout === true;
          return json({ message: diagnostic(error), ...(timedOut && { code: 'CONTROL_TIMEOUT' }) }, 409);
        }
      },
    });
  });
}

// A port and a .running marker confer no authority. The launcher must also
// have written this exact operation into the private home of this live host.
function consumeProof(home: string, id: string, action: 'enter' | 'stop', challenge: string) {
  if (!evaluationNonce.test(challenge)) return false;
  const path = join(home, '.' + action + '-' + id + '-' + challenge);
  try {
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.size || Date.now() - file.mtimeMs > 10_000) return false;
    unlinkSync(path);
    return true;
  } catch { return false; }
}

export function registerEvaluationControl(ctx: Context, home: string, beginStop: () => boolean) {
  const instance = runtime.semanticEvaluation;
  if (!instance) return;
  const { id } = instance;
  ctx.inject(['webServer'], scope => {
    const tickets = new Map<string, number>();
    const { origin, host, port } = localListener(scope);
    let closing = false;
    scope.effect(() => scope.webServer.register({
      kind: 'exact', path: evaluationControlPath,
      handler(req, res) {
        const deny = () => {
          res.writeHead(403, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
          res.end('评测入口无效或已过期。请返回正式工作台，从「评测」重新进入。');
        };
        if (closing || req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== host) return deny();
        const url = new URL(req.url!, origin);
        if (req.method === 'GET') {
          const ticket = url.searchParams.get('ticket') ?? '';
          const expires = tickets.get(ticket);
          if (!expires || !tickets.delete(ticket) || expires <= Date.now() ||
              url.search !== '?ticket=' + ticket || req.headers['sec-fetch-site'] === 'cross-site') return deny();
          // Native DSH exchanges its own process token without exposing it
          // to the launcher or browser, then sends its usual clean ./ redirect.
          scope.connection.authorizeIndex({
            method: 'GET', url: scope.connection.authenticatedUrl(origin), headers: req.headers,
          }, res);
          return;
        }
        if (req.method !== 'POST' || req.headers.origin || req.headers['sec-fetch-site'] || url.search ||
            req.headers['x-evaluation-instance'] !== id) return deny();
        const action = req.headers['x-evaluation-action'];
        const proof = req.headers['x-evaluation-challenge'];
        const reply = { ...headers, 'x-evaluation-instance': id };
        if (action === 'status') { res.writeHead(204, reply).end(); return; }
        if ((action !== 'enter' && action !== 'stop') || typeof proof !== 'string' ||
            !consumeProof(home, id, action, proof)) return deny();
        if (action === 'stop') {
          if (!process.listenerCount('SIGINT') || !beginStop()) { res.writeHead(409, reply).end(); return; }
          closing = true;
          tickets.clear();
          res.writeHead(204, reply).end();
          setImmediate(() => process.emit('SIGINT'));
          return;
        }
        const ticket = randomUUID();
        tickets.set(ticket, Date.now() + 30_000);
        setTimeout(() => tickets.delete(ticket), 30_000).unref();
        res.writeHead(204, { ...reply, 'x-evaluation-ticket': ticket }).end();
      },
    }));
    scope.effect(() => {
      instance.port = Number(port || 80);
      return () => { delete instance.port; };
    });
  });
}
