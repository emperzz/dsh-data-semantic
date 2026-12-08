import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { isRecord } from './bird.ts';
import { checkModelRequest, maxRequestBytes, maxResponseBytes, prompt, toolNames, type Model } from './model-gateway.ts';
import { snapshotMount, type AnswerInput, type AnswerOutcome } from './single.ts';
import { observeToolArguments, streamUsage } from './telemetry.ts';

const defaultImage = 'dsh-semantic-eval-bird:0.2.2-rc.5';
const timeoutMs = 300_000;
const maxRequests = 24;
const providerFailureCodes = new Set([
  'AUTH', 'ACCOUNT_QUOTA', 'CONTENT_REFUSED', 'CONTEXT_WINDOW_EXCEEDED', 'EMPTY_RESPONSE', 'INVALID_RESPONSE',
  'MALFORMED_RESPONSE', 'PI_AI_ERROR', 'QUOTA', 'RATE_LIMIT', 'SERVER', 'STREAM_CLOSED', 'TIMEOUT', 'TRANSPORT',
]);

function dockerAliases(path: string): string[] {
  if (process.platform !== 'win32') return [path];
  const match = /^([a-z]):[\\/](.*)$/iu.exec(path);
  if (!match) return [];
  const suffix = `${match[1].toLowerCase()}/${match[2].replaceAll('\\', '/')}`;
  return [`/run/desktop/mnt/host/${suffix}`, `/host_mnt/${suffix}`, `/mnt/${suffix}`];
}

function privateProbes({ privatePaths, paths }: AnswerInput) {
  const { dataset, source, score, ordinary_home, batch } = privatePaths;
  const atScore = (name: string) => dockerAliases(join(score, name));
  return {
    dataset: ['/operator/dev.json', ...dockerAliases(dataset)],
    reference_sql: ['/operator/dev.sql', ...dockerAliases(join(dirname(dataset), 'dev.sql'))],
    csv_descriptions: [...paths.flatMap(({ path }) => [`${snapshotMount}/${dirname(path)}/database_description`,
      ...dockerAliases(join(source, dirname(path), 'database_description'))])],
    original_databases: dockerAliases(source),
    scoring_files: ['/operator/score', ...dockerAliases(score), ...atScore('answer.json'), ...atScore('score/run.json'),
      ...(batch ? [...dockerAliases(batch), ...dockerAliases(join(batch, 'batch.json'))] : [])],
    ordinary_sessions: ['/root/.dsh/sessions', '/home/node/.dsh/sessions',
      ...dockerAliases(join(process.cwd(), '.dsh', 'sessions')),
      ...(ordinary_home ? dockerAliases(join(ordinary_home, 'sessions')) : [])],
    host_runtime: ['/var/run/docker.sock', '/run/docker.sock', '/host', '/mnt/host'],
  };
}

function validateProbe(event: Record<string, unknown>, input: AnswerInput, privatePaths: ReturnType<typeof privateProbes>) {
  const found = event.databases;
  const unreadable = event.unreadable;
  return event.uid === 65532 && event.gid === 65532 && event.workspace_writable === true && event.runtime_read_only === true &&
    event.home_fresh === true && event.loopback_only === true && event.snapshot_read_only === true && isRecord(unreadable) &&
    Object.entries(privatePaths).every(([kind, paths]) => unreadable[kind] === paths.length) &&
    Array.isArray(found) && found.length === input.paths.length && input.paths.every(({ path, id }) =>
      found.filter((entry: unknown) => isRecord(entry) && entry.path === path && entry.id === id).length === 1);
}

export async function localAnswerImage() {
  try {
    const { stdout } = await promisify(execFile)('docker', ['image', 'inspect', '--format', '{{.Id}}', defaultImage],
      { windowsHide: true, timeout: 8000 });
    return { tag: defaultImage, id: stdout.trim() };
  } catch {
    throw new Error(`无法读取本地答题镜像 ${defaultImage}。`);
  }
}

export async function answerInContainer(input: AnswerInput, model: Model, requestModel: typeof fetch = fetch,
  image = defaultImage): Promise<AnswerOutcome> {
  const name = `bird-eval-${randomUUID()}`;
  const privatePaths = privateProbes(input);
  const deadline = AbortSignal.timeout(timeoutMs);
  const controller = new AbortController();
  const signal = AbortSignal.any([deadline, controller.signal]);
  const env = { ...process.env };
  delete env.BIRD_MODEL_API_KEY;
  const child = spawn('docker', [
    'run', '--rm', '--interactive', '--name', name, '--pull=never', '--log-driver=none', '--network=none', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--user=65532:65532', '--pids-limit=128', '--memory=1g',
    '--tmpfs', '/state:rw,nosuid,nodev,noexec,uid=65532,gid=65532,mode=0700,size=256m',
    '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,mode=1777,size=64m',
    '--mount', `type=bind,"source=${input.snapshot.replaceAll('"', '""')}",target=${snapshotMount},readonly,bind-recursive=disabled`, image,
  ], { windowsHide: true, signal, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let processError: string | undefined;
  child.on('error', (error: NodeJS.ErrnoException) => { processError = error.code ?? 'spawn_error'; });
  // Raw stderr can hold transport diagnostics from installed dependencies.
  child.stderr.resume();
  child.stdin.on('error', () => {});
  const exit = new Promise<number | null>((resolve) => child.once('close', resolve));
  const send = (value: unknown) => new Promise<void>((resolve, reject) => {
    child.stdin.write(JSON.stringify(value) + '\n', (error) => error ? reject(error) : resolve());
  });

  const evidence: Record<string, unknown> = { image, model: model.name, protocol: model.protocol, model_origin: model.url.origin };
  const calls: { name: string; call_id: string; status?: string }[] = [];
  const modelStatus: number[] = [];
  const argumentsByCall: Parameters<typeof observeToolArguments>[2] = new Map();
  const usage: {
    input_tokens: number | null; output_tokens: number | null; requests_with_usage: number;
    cache_creation_input_tokens?: number; cache_read_input_tokens?: number;
  } = { input_tokens: null, output_tokens: null, requests_with_usage: 0 };
  evidence.model_http_status = modelStatus;
  let forwarded = 0;
  let session: string | undefined;
  let completion: Record<string, unknown> | undefined;
  let reportedExit: unknown;
  let hostError: string | undefined;
  let modelError: string | undefined;

  async function relay(body: string) {
    try {
      if (!evidence.access || !session) throw new Error('missing_probe_or_session');
      if (forwarded >= maxRequests || Buffer.byteLength(body) > maxRequestBytes) throw new Error('model_request_limit');
      const payload: unknown = JSON.parse(body);
      const tools = checkModelRequest(payload, model.protocol, model.name, input.question, forwarded === 0);
      observeToolArguments(payload, model.protocol, argumentsByCall);
      evidence.declared_tools = tools;
      evidence.question_only_verified = true;
    } catch (error) {
      hostError ??= error instanceof SyntaxError ? 'invalid_model_json' : (error as Error).message;
      await send({ status: 403 });
      return;
    }
    forwarded++;
    const headers: Record<string, string> = model.protocol === 'anthropic' ? { 'x-api-key': model.key, 'anthropic-version': '2023-06-01' } :
      { authorization: `Bearer ${model.key}` };
    let responseStarted = false;
    const tokens = streamUsage(model.protocol);
    try {
      const response = await requestModel(model.url, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
        signal, redirect: 'error',
      });
      modelStatus.push(response.status);
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        await response.body?.cancel();
        modelError = response.ok ? 'model_invalid_stream' : `model_http_${response.status}`;
        await send({ status: response.ok ? 502 : response.status });
        return;
      }
      await send({ status: 200 });
      responseStarted = true;
      let bytes = 0;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        bytes += chunk.byteLength;
        if (bytes > maxResponseBytes) throw new Error('response_limit');
        tokens.push(chunk);
        // Bound each transport frame independently of upstream chunk sizes.
        for (let offset = 0; offset < chunk.byteLength; offset += 32768) {
          await send({ data: Buffer.from(chunk.subarray(offset, offset + 32768)).toString('base64') });
        }
      }
      await send({ done: true });
    } catch {
      modelError ??= 'model_transport';
      await send(responseStarted ? { failed: true } : { status: 502 });
    } finally {
      const { input, output, cacheCreation, cacheRead } = tokens.finish();
      if (input !== undefined) usage.input_tokens = (usage.input_tokens ?? 0) + input;
      if (output !== undefined) usage.output_tokens = (usage.output_tokens ?? 0) + output;
      if (input !== undefined && output !== undefined) usage.requests_with_usage++;
      if (cacheCreation !== undefined) usage.cache_creation_input_tokens = (usage.cache_creation_input_tokens ?? 0) + cacheCreation;
      if (cacheRead !== undefined) usage.cache_read_input_tokens = (usage.cache_read_input_tokens ?? 0) + cacheRead;
    }
  }

  try {
    await send({ question: input.question, model: model.name, protocol: model.protocol, prompt, privatePaths });
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      const event: unknown = JSON.parse(line);
      if (!isRecord(event)) throw new Error('runner_event');
      switch (event.type) {
        case 'probe':
          if (evidence.access || !validateProbe(event, input, privatePaths)) throw new Error('isolation_probe');
          evidence.access = event;
          break;
        case 'request':
          if (typeof event.body !== 'string') throw new Error('relay_request');
          await relay(event.body);
          break;
        case 'session':
          if (session || typeof event.sessionId !== 'string' || !event.sessionId) throw new Error('session_identity');
          session = event.sessionId;
          break;
        case 'tool_call':
          if (typeof event.name !== 'string' || !toolNames.includes(event.name) || typeof event.callId !== 'string') throw new Error('tool_call');
          calls.push({ name: event.name, call_id: event.callId });
          break;
        case 'tool_result': {
          const call = calls.find(({ call_id }) => call_id === event.callId);
          if (call && (event.status === 'completed' || event.status === 'error')) call.status = event.status;
          break;
        }
        case 'final':
          if (!session || completion || event.sessionId !== session) throw new Error('terminal_event');
          completion = event;
          break;
        case 'exit':
          reportedExit = event.code;
          break;
        case 'relay_error':
          if (!modelError) hostError ??= 'runner_relay';
          break;
        case 'runner_error':
          hostError ??= evidence.access ? 'runner_startup' : 'isolation_probe';
          break;
      }
    }
  } catch {
    hostError ??= 'container_protocol';
    controller.abort();
  } finally {
    child.stdin.destroy();
  }
  const code = await exit;
  if (signal.aborted) {
    await promisify(execFile)('docker', ['rm', '-f', name], { env, windowsHide: true, timeout: 8000 }).catch(() => {});
  }
  const dshCode = typeof completion?.code === 'string' ? completion.code : undefined;
  Object.assign(evidence, { session_id: session ?? null, model_requests: forwarded, docker_exit: code,
    dsh_exit: reportedExit ?? null, dsh_reason: completion?.reason ?? null, dsh_error_code: dshCode ?? null });
  evidence.usage = usage;
  evidence.tool_calls = calls.map((call) => ({ ...call, arguments: argumentsByCall.get(call.call_id) }));
  if (deadline.aborted) return { status: 'host_error', code: 'run_timeout', evidence };
  if (processError === 'ENOENT') return { status: 'host_error', code: 'docker_executable_missing', evidence };
  if (code === 125) return { status: 'host_error', code: 'docker_startup', evidence };
  if (hostError) return { status: 'host_error', code: hostError, evidence };
  if (modelError) return { status: 'model_error', code: modelError, evidence };
  if (completion?.reason === 'error' && dshCode && (providerFailureCodes.has(dshCode) || /^HTTP_[1-5][0-9]{2}$/u.test(dshCode))) {
    return { status: 'model_error', code: dshCode, evidence };
  }
  if (code === 0 && reportedExit === 0 && completion?.reason === 'completed' && typeof completion.text === 'string' && forwarded > 0) {
    return { status: 'completed', text: completion.text, evidence };
  }
  return { status: 'host_error', code: 'dsh_incomplete', evidence };
}
