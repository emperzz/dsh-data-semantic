import { execFile, spawn } from 'node:child_process';
import { hash, randomBytes, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { BlockAssembler } from '@deepseek-ai/dsh-llm';
import { checkDshModelRequest, DshModelBindingError, relayFailureLabels, type DshModelRequest, type DshModelStream } from './dsh-model.ts';
import type { TokenUsage } from '@deepseek-ai/dsh-llm/types';
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session/types';
import { isRecord } from './inputs.ts';
import { answerContract, answerMessage, type DshModelDescriptor } from './model-gateway.ts';
import { snapshotMount, type AnswerInput, type AnswerOutcome } from './single.ts';
import { observeQueryArguments, submittedAnswer } from './telemetry.ts';
import { semanticMount } from '../headless/semantic-material.ts';
import { descriptionMount } from '../headless/descriptions.ts';
import { dockerSnapshotMount, dockerSnapshotSubpath, prepareDockerSnapshot, SnapshotCheckError } from './docker-snapshot.ts';
import { usesSemantic, type Strategy } from './strategies.ts';

const dshAnswerImage = 'dsh-semantic-eval:0.2.2-rc.5-native-v5';
export const semanticAnswerImage = 'dsh-semantic-eval:0.2.2-rc.5-semantic-v9';
export const answerImageTag = (strategy: Strategy) => usesSemantic(strategy) ? semanticAnswerImage : dshAnswerImage;

export const answerTimeoutMs = 600_000;
const ownerLabel = 'dsh.semantic-eval.attempt';
type DockerTarget = { args: ['--context' | '--host', string]; daemon: string };
export type AnswerContainerIdentity = { name: string; token: string; image: string; target: DockerTarget };
export type AnswerSession = { id: SessionId; createdAt: number; events: readonly SessionEvent[] };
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

function privateProbes({ privatePaths, paths, descriptions, semantic }: AnswerInput) {
  const { dataset, source, score, ordinary_home, batch } = privatePaths;
  const atScore = (name: string) => dockerAliases(join(score, name));
  return {
    dataset: ['/operator/dev.json', '/operator/examples', ...dockerAliases(dataset)],
    source_metadata: ['/operator/KaggleDBQA_tables.json', ...dockerAliases(join(dirname(dataset), 'KaggleDBQA_tables.json'))],
    reference_sql: ['/operator/dev.sql', ...dockerAliases(join(dirname(dataset), 'dev.sql'))],
    csv_descriptions: [...paths.flatMap(({ path }) => [`${snapshotMount}/${dirname(path)}/database_description`,
      ...dockerAliases(join(source, dirname(path), 'database_description'))])],
    original_databases: dockerAliases(source),
    ...(!semantic && { semantic_knowledge: [semanticMount] }),
    ...(!descriptions && { native_descriptions: [descriptionMount] }),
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
    (!input.semantic || event.semantic_read_only === true && event.material_version === input.semantic.sha256) &&
    (!input.descriptions || event.descriptions_read_only === true && event.material_version === input.descriptions.sha256) &&
    event.home_fresh === true && event.loopback_only === true && event.snapshot_read_only === true && isRecord(unreadable) &&
    Object.entries(privatePaths).every(([kind, paths]) => unreadable[kind] === paths.length) &&
    Array.isArray(found) && found.length === input.paths.length && input.paths.every(({ path, id }) =>
      found.filter((entry: unknown) => isRecord(entry) && entry.path === path && entry.id === id).length === 1);
}

export async function localAnswerImage(tag = dshAnswerImage) {
  try {
    const { stdout } = await promisify(execFile)('docker', ['image', 'inspect', '--format', '{{.Id}}', '--', tag],
      { windowsHide: true, timeout: 8000 });
    const id = stdout.trim();
    if (!/^sha256:[a-f0-9]{64}$/u.test(id)) throw new Error();
    return { tag, id };
  } catch {
    throw new Error(`无法读取本地答题镜像 ${tag}。`);
  }
}

async function docker(args: string[]) {
  return (await promisify(execFile)('docker', args, { windowsHide: true, timeout: 8000 })).stdout.trim();
}

async function daemonId(args: string[]) {
  return await docker([...args, 'info', '--format', '{{.ID}}']);
}

export async function identifyAnswerContainer(image: string): Promise<AnswerContainerIdentity> {
  const context = process.env.DOCKER_CONTEXT;
  const host = process.env.DOCKER_HOST;
  const args: DockerTarget['args'] = !context && host ? ['--host', host] : ['--context', context || await docker(['context', 'show'])];
  const daemon = await daemonId(args);
  if (!daemon) throw new Error('Cannot identify Docker daemon');
  return { name: 'semantic-eval-' + randomUUID(), token: randomUUID(), image, target: { args, daemon } };
}

export async function retireAnswerContainer(identity: AnswerContainerIdentity): Promise<boolean> {
  try {
    const args = identity.target.args;
    const daemon = await daemonId(args);
    if (!daemon || daemon !== identity.target.daemon) return false;
    const list = (filter: string) => docker([...args, 'container', 'ls', '--all', '--no-trunc', '--filter', filter, '--format', '{{.ID}}']);
    const label = 'label=' + ownerLabel + '=' + identity.token;
    const name = 'name=^/' + identity.name + '$';
    const id = await list(label);
    if (!id) return await list(name) === '' && await daemonId(args) === daemon;
    if (!/^[a-f0-9]{64}$/u.test(id)) return false;
    const inspect = await docker([...args, 'container', 'inspect', '--format', '{{json .}}', id])
      .catch(async (error: unknown) => { if (await list(label) === '') return ''; throw error; });
    if (!inspect) return await list(name) === '' && await daemonId(args) === daemon;
    const container: unknown = JSON.parse(inspect);
    if (!isRecord(container) || container.Id !== id ||
        container.Image !== identity.image || !isRecord(container.Config) || !isRecord(container.Config.Labels) ||
        container.Config.Labels[ownerLabel] !== identity.token) return false;
    await docker([...args, 'container', 'rm', '--force', id]).catch(async (error: unknown) => {
      if (await list(label) !== '') throw error;
    });
    return await list(label) === '' && await daemonId(args) === daemon;
  } catch {
    return false;
  }
}

// Only the optional DSH log follows the exit record. Drain it even after malformed data
// so a broken export cannot block the container or change an already completed answer.
export async function readSessionExport(lines: AsyncIterable<string>, session: string | undefined): Promise<AnswerSession | undefined> {
  const events: SessionEvent[] = [];
  let archive: AnswerSession | undefined;
  for await (const line of lines) {
    if (!session) continue;
    try {
      const frame = JSON.parse(line);
      if (!archive && frame.type === 'session_event' && frame.event?.seq === events.length) {
        events.push(frame.event);
        continue;
      }
      if (!archive && frame.type === 'native_session' && frame.sessionId === session &&
          Number.isSafeInteger(frame.createdAt) && frame.createdAt >= 0 && events.length && frame.count === events.length) {
        archive = { id: session as SessionId, createdAt: frame.createdAt, events };
        continue;
      }
    } catch { /* Ignore a truncated export. */ }
    session = undefined;
    archive = undefined;
  }
  return archive;
}

export async function answerInContainer(input: AnswerInput, model: DshModelDescriptor, stream: DshModelStream,
  identity: AnswerContainerIdentity, parentSignal: AbortSignal, archiveSession?: (session: AnswerSession) => Promise<void>): Promise<AnswerOutcome> {
  const contract = answerContract(input.promptVersion);
  if (!contract) return { status: 'host_error', code: 'model_system_prompt', evidence: {} };
  const question = answerMessage(contract, input.question, input.questionEvidence);
  if (question === undefined) return { status: 'host_error', code: 'model_messages', evidence: {} };
  const declaredTools = contract.toolNames;
  const material = input.semantic ?? input.descriptions;
  const mount = input.semantic ? semanticMount : descriptionMount;
  if (declaredTools.includes('read') !== Boolean(input.descriptions) ||
      declaredTools.includes('get_knowledge') !== Boolean(input.semantic) ||
      (input.semantic && typeof input.semantic.domains !== 'string')) {
    return { status: 'host_error', code: 'material_mismatch', evidence: {} };
  }
  const queryRefKey = randomBytes(32).toString('hex');
  const { name, image, token, target: { args, daemon } } = identity;
  const privatePaths = privateProbes(input);
  let snapshotVolume;
  try {
    snapshotVolume = await prepareDockerSnapshot(input.snapshot, input.snapshotFiles, identity, parentSignal);
  } catch (error) {
    if (parentSignal.aborted) return { status: 'host_error', code: 'process_interrupted', evidence: {} };
    if (error instanceof SnapshotCheckError) {
      return { status: 'host_error', code: error.code, evidence: { snapshot_check: error.detail } };
    }
    return { status: 'host_error', code: 'snapshot_volume_unavailable', evidence: {} };
  }
  const deadline = AbortSignal.timeout(answerTimeoutMs);
  const controller = new AbortController();
  const signal = AbortSignal.any([deadline, controller.signal, parentSignal]);
  // The recorded attempt owns cleanup after the attached client exits, including interrupted runs.
  const settings = [
    '--interactive', '--name', name, '--pull=never', '--log-driver=none', '--network=none', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--user=65532:65532', '--pids-limit=128', '--memory=1g',
    '--tmpfs', '/state:rw,nosuid,nodev,noexec,uid=65532,gid=65532,mode=0700,size=256m',
    '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,mode=1777,size=64m',
    '--mount', `${dockerSnapshotMount(snapshotVolume, snapshotMount)},volume-subpath=${dockerSnapshotSubpath},readonly`,
    ...(material ? ['--mount', 'type=bind,"source=' + material.file.replaceAll('"', '""') + '",target=' + mount + ',readonly'] : []),
    image,
  ];
  let id;
  try {
    if (await daemonId(args) !== daemon) throw new Error('Wrong managed Docker daemon');
    signal.throwIfAborted();
    // Creation is separate so it can leave only a stopped container if the worker exits.
    id = await docker([...args, 'create', '--label', ownerLabel + '=' + token, ...settings]);
    if (!/^[a-f0-9]{64}$/u.test(id)) throw new Error('Invalid managed container ID');
    signal.throwIfAborted();
  } catch {
    return { status: 'host_error', code: 'docker_startup', evidence: {} };
  }
  const child = spawn('docker', [...args, 'start', '--attach', '--interactive', id],
    { windowsHide: true, signal, stdio: ['pipe', 'pipe', 'pipe'] });
  let processError: string | undefined;
  child.on('error', (error: NodeJS.ErrnoException) => { processError = error.code ?? 'spawn_error'; });
  // Raw stderr can hold transport diagnostics from installed dependencies.
  let missingVolumeContents = false;
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    if (chunk.includes('cannot access path') && chunk.includes(snapshotVolume.name)) missingVolumeContents = true;
  });
  child.stdin.on('error', () => {});
  const exit = new Promise<number | null>((resolve) => child.once('close', resolve));
  const streamClosed = new AbortController();
  void exit.then(() => streamClosed.abort());
  const send = (value: unknown) => new Promise<void>((resolve, reject) => {
    child.stdin.write(JSON.stringify(value) + '\n', (error) => error ? reject(error) : resolve());
  });

  const evidence: Record<string, unknown> = { image, model: model.name, protocol: model.protocol, model_provider: model.provider,
    snapshot_volume: snapshotVolume };
  const calls: Parameters<typeof submittedAnswer>[0] = [];
  const argumentsByCall: Parameters<typeof observeQueryArguments>[2] = new Map();
  const usage: {
    input_tokens: number | null; output_tokens: number | null; requests_with_usage: number;
    cache_creation_input_tokens?: number; cache_read_input_tokens?: number;
  } = { input_tokens: null, output_tokens: null, requests_with_usage: 0 };
  let withInput = 0, withOutput = 0;
  let forwarded = 0;
  // DSH may retain its earlier checkpoint if a new summary is not smaller.
  const summaries = new Set<string>();
  let session: string | undefined;
  let nativeSession: AnswerSession | undefined;
  let completion: Record<string, unknown> | undefined;
  let reportedExit: unknown;
  let headlessFinished = false;
  let hostError: string | undefined;
  let modelError: string | undefined;
  let dshModelFailure: string | undefined;

  function recordUsage({ input, output, cacheCreation, cacheRead }: {
    input?: number; output?: number; cacheCreation?: number; cacheRead?: number;
  }) {
    if (input !== undefined) { withInput++; usage.input_tokens = (usage.input_tokens ?? 0) + input; }
    if (output !== undefined) { withOutput++; usage.output_tokens = (usage.output_tokens ?? 0) + output; }
    if (input !== undefined && output !== undefined) usage.requests_with_usage++;
    if (cacheCreation !== undefined) usage.cache_creation_input_tokens = (usage.cache_creation_input_tokens ?? 0) + cacheCreation;
    if (cacheRead !== undefined) usage.cache_read_input_tokens = (usage.cache_read_input_tokens ?? 0) + cacheRead;
  }

  async function writeData(chunk: Uint8Array) {
    for (let offset = 0; offset < chunk.byteLength; offset += 32768) {
      await send({ data: Buffer.from(chunk.subarray(offset, offset + 32768)).toString('base64') });
    }
  }

  async function relayDsh(request: DshModelRequest) {
    let latest: TokenUsage | undefined;
    const checkpoint = request.purpose === 'compaction' ? new BlockAssembler() : undefined;
    dshModelFailure = undefined;
    modelError = undefined;
    try {
      await send({ status: 200 });
      for await (const chunk of stream(request, AbortSignal.any([signal, streamClosed.signal]))) {
        checkpoint?.push(chunk);
        if (chunk.type === 'usage') latest = chunk.usage;
        if (chunk.type === 'finish' && chunk.reason.kind === 'error') {
          dshModelFailure = chunk.reason.failure.code;
        }
        await writeData(Buffer.from(JSON.stringify(chunk) + '\n'));
      }
      if (checkpoint?.finish.kind === 'stop') {
        const summary = checkpoint.blocks().filter(block => block.type === 'text').map(block => block.text).join('');
        if (summary.trim()) summaries.add(hash('sha256', summary));
      }
      await send({ done: true });
    } catch (error) {
      if (error instanceof DshModelBindingError) hostError ??= error.code;
      else modelError ??= 'model_transport';
      await send({ failed: true });
    } finally {
      if (latest) recordUsage({ input: latest.inputTokens, output: latest.outputTokens,
        cacheCreation: latest.cacheWriteTokens, cacheRead: latest.cacheReadTokens });
    }
  }

  const relay = async (body: string) => {
    let nativeRequest: DshModelRequest | undefined;
    try {
      if (!evidence.access || !session) throw new Error('missing_probe_or_session');
      const payload: unknown = JSON.parse(body);
      nativeRequest = checkDshModelRequest(payload, model, session, question, forwarded === 0, contract, summaries, input.semantic?.domains);
      for (const message of nativeRequest.messages) {
        if (message.role !== 'assistant') continue;
        for (const block of message.content) {
          if (block.type !== 'tool-call' || block.name !== 'query_sqlite') continue;
          try { observeQueryArguments(block.id, JSON.parse(block.arguments), argumentsByCall); }
          catch { /* A malformed call has no verified SQL arguments. */ }
        }
      }
      evidence.declared_tools = declaredTools;
      if (question === input.question) evidence.question_only_verified = true;
      else evidence.question_with_evidence_verified = true;
    } catch (error) {
      const code = error instanceof SyntaxError ? 'invalid_model_json' :
        error instanceof Error && Object.hasOwn(relayFailureLabels, error.message) ? error.message : 'invalid_model_request';
      hostError ??= code;
      await send({ status: 403, code });
      return;
    }
    forwarded++;
    await relayDsh(nativeRequest);
  };

  try {
    await send({ question, candidates: input.paths.map(db => db.path), model: model.name, provider: model.provider, prompt: contract.prompt, privatePaths, queryRefKey,
      // The image echoes its version field in the read-only probe. Use the exact file digest.
      ...(input.descriptions && { descriptions: { ...input.descriptions, version: input.descriptions.sha256, file: descriptionMount } }),
      ...(input.semantic && { semantic: { sha256: input.semantic.sha256, version: input.semantic.sha256, file: semanticMount } }),
      contextWindow: model.contextWindow, maxTokens: model.maxTokens, retryPolicy: model.retryPolicy });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    for await (const line of lines) {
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
          if (typeof event.name !== 'string' || !contract.toolNames.includes(event.name) || typeof event.callId !== 'string') throw new Error('tool_call');
          const submitted = isRecord(event.input) ? event.input : undefined;
          const args = event.name === 'submit_answer' && submitted && Object.keys(submitted).length === 1
            ? (typeof submitted.query_ref === 'string' && submitted.query_ref.length <= 1024 ? { query_ref: submitted.query_ref } :
              submitted.abstain === true ? { abstain: true } : undefined) : undefined;
          calls.push({ name: event.name, call_id: event.callId, ...(args && { arguments: args }) });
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
          headlessFinished = !deadline.aborted;
          nativeSession = await readSessionExport(lines, archiveSession && session);
          break;
        case 'relay_error':
          if (!modelError) hostError ??= event.code === 'model_request_too_large' ? event.code : 'runner_relay';
          break;
        case 'runner_error':
          hostError ??= evidence.access ? 'runner_startup' : 'isolation_probe';
          break;
      }
    }
  } catch {
    if (!deadline.aborted || !headlessFinished) hostError ??= 'container_protocol';
    controller.abort();
  } finally {
    child.stdin.destroy();
  }
  const code = await exit;
  const timedOut = deadline.aborted && !headlessFinished;
  const dshCode = typeof completion?.code === 'string' ? completion.code : undefined;
  Object.assign(evidence, { session_id: session ?? null, model_requests: forwarded, docker_exit: code,
    dsh_exit: reportedExit ?? null, dsh_reason: completion?.reason ?? null, dsh_error_code: dshCode ?? null });
  evidence.usage = { ...usage,
    ...(withInput !== usage.requests_with_usage && { requests_with_input: withInput }),
    ...(withOutput !== usage.requests_with_usage && { requests_with_output: withOutput }) };
  if (nativeSession && archiveSession && !signal.aborted) {
    try {
      await archiveSession(nativeSession);
      evidence.dsh_session_archived = true;
    } catch { /* The session is supplementary evidence. A storage failure does not discard the scored answer. */ }
  }
  const observedCalls = calls.map((call) => ({ ...call, arguments: call.arguments ?? argumentsByCall.get(call.call_id) }));
  evidence.tool_calls = observedCalls.filter(call => call.name === 'query_sqlite' || call.name === 'submit_answer');
  if (timedOut) return { status: 'host_error', code: 'run_timeout', evidence };
  if (processError === 'ENOENT') return { status: 'host_error', code: 'docker_executable_missing', evidence };
  if (code !== 0 && missingVolumeContents && !evidence.access) {
    return { status: 'host_error', code: 'snapshot_volume_unavailable', evidence };
  }
  if (code === 125) return { status: 'host_error', code: 'docker_startup', evidence };
  if (hostError) return { status: 'host_error', code: hostError, evidence };
  if (completion?.reason === 'max-tokens') return { status: 'model_error', code: 'model_max_tokens', evidence };
  if (dshModelFailure && completion?.reason === 'error') return { status: 'model_error', code: dshModelFailure, evidence };
  if (modelError) return { status: 'model_error', code: modelError, evidence };
  if (completion?.reason === 'error' && dshCode && (providerFailureCodes.has(dshCode) || /^HTTP_[1-5][0-9]{2}$/u.test(dshCode))) {
    return { status: 'model_error', code: dshCode, evidence };
  }
  // Once the runner reports Headless has exited, only the optional log export remains.
  if ((code === 0 || deadline.aborted && headlessFinished) && reportedExit === 0 &&
      completion?.reason === 'completed' && typeof completion.text === 'string' && forwarded > 0) {
    return { status: 'completed', text: completion.text, evidence,
      submission: submittedAnswer(observedCalls, queryRefKey) };
  }
  return { status: 'host_error', code: 'dsh_incomplete', evidence };
}
