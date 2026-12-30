import { createHash } from 'node:crypto';
import type SettingsRuntime from '@deepseek-ai/dsh-settings';
import { isRecord } from '../../semantic-eval/src/inputs.ts';
import type { LlmRuntime, PreparedLlmCall } from '@deepseek-ai/dsh-llm';
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types';
import { answerInContainer, retireAnswerContainer, type AnswerContainerIdentity, type AnswerSession } from '../../semantic-eval/src/container.ts';
import { DshModelBindingError, type DshModelStream } from '../../semantic-eval/src/dsh-model.ts';
import type { AnswerInput, AnswerOutcome } from '../../semantic-eval/src/single.ts';
import { dshModel, type DshModelDescriptor } from '../../semantic-eval/src/model-gateway.ts';
import { judge, type JudgeInput, type JudgeResult } from './evaluation-judge.ts';

// pi-ai resolves both catalog forms to one entry. An id-only entry inherits
// the built-in defaults, represented by the schema's empty collections.
function piAiSettings(profile: Record<string, unknown>, id: string) {
  const { displayName, models, modelOverrides, ...shared } = profile;
  const entry = Array.isArray(models) && models.length
    ? models.find(item => isRecord(item) && item.id === id)
    : isRecord(modelOverrides) && Object.hasOwn(modelOverrides, id) ? modelOverrides[id] : undefined;
  const { id: _id, name, ...settings } = isRecord(entry) ? entry : {};
  // DSH materializes absent collections. pi-ai treats empty input and
  // empty compat dictionaries as inherited, but honors false and zero.
  if (Array.isArray(settings.input) && !settings.input.length) delete settings.input;
  if (isRecord(settings.compat)) {
    const options = Object.entries(settings.compat).filter(([, v]) => !isRecord(v) || Object.keys(v).length);
    if (options.length) settings.compat = Object.fromEntries(options);
    else delete settings.compat;
  }
  return { ...shared, models: [], modelOverrides: Object.keys(settings).length ? { [id]: settings } : {} };
}

function binding(model: DshModelDescriptor, call: PreparedLlmCall, settingsFingerprint?: string): DshModelDescriptor {
  return { ...dshModel(model.provider, model.name),
    ...(call.context && { contextWindow: call.context.contextWindow }),
    ...(call.config.maxTokens !== undefined && { maxTokens: call.config.maxTokens }),
    ...(call.config.reasoningEffort !== undefined && { reasoningEffort: call.config.reasoningEffort }),
    retryPolicy: call.retryPolicy,
    ...(settingsFingerprint && { settingsFingerprint }) };
}

export class DshEvaluationModels {
  private readonly runtime: () => LlmRuntime | undefined;

  private readonly settings: () => SettingsRuntime | undefined;

  private readonly archiveSession?: (session: AnswerSession) => Promise<void>;

  constructor(runtime: () => LlmRuntime | undefined, settings: () => SettingsRuntime | undefined,
    archiveSession?: (session: AnswerSession) => Promise<void>) {
    this.runtime = runtime;
    this.settings = settings;
    this.archiveSession = archiveSession;
  }

  private fingerprint(llm: LlmRuntime, { provider, name }: DshModelDescriptor) {
    const route = llm.listConfigurableProviders().find((entry) => entry.provider === provider);
    if (!route) return;
    let value: unknown = this.settings()?.describe({ redactSecrets: true }).find(({ ns }) => ns === route.settingsNs)?.value;
    for (const key of route.settingsPath) value = isRecord(value) ? value[key] : undefined;
    if (value === undefined) return;
    if (route.settingsNs === 'llm-pi-ai' && isRecord(value)) value = piAiSettings(value, name);
    const encoded = JSON.stringify(value, (_key, item) => isRecord(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
    return createHash('sha256').update(encoded).digest('hex');
  }

  async options() {
    const llm = this.runtime();
    if (!llm) return [];
    const groups = await Promise.all(llm.listProviders().map(async ({ id, name }) => {
      const models = await llm.listModels(id).catch(() => []);
      return models.map((model) => ({
        id: 'dsh-' + createHash('sha256').update(JSON.stringify([id, model.id])).digest('hex').slice(0, 40),
        label: name === model.name ? name : name + ' · ' + model.name,
        descriptor: dshModel(id, model.id),
      }));
    }));
    return groups.flat();
  }

  async prepare(model: DshModelDescriptor, signal?: AbortSignal) {
    const llm = this.runtime();
    if (!llm) throw new Error('DSH model service unavailable');
    const before = this.fingerprint(llm, model);
    const call = await llm.prepareCall({ provider: model.provider, model: model.name }, signal);
    const after = this.fingerprint(llm, model);
    if (before !== after) throw new Error('DSH model settings changed during preparation');
    return { call, model: binding(model, call, after) };
  }

  private async prepareBound(model: DshModelDescriptor, signal: AbortSignal) {
    const current = await this.prepare(model, signal)
      .catch(() => { throw new DshModelBindingError('model_unavailable'); });
    if (JSON.stringify(current.model) !== JSON.stringify(model)) throw new DshModelBindingError('runtime_mismatch');
    return current.call;
  }

  async review(input: JudgeInput, model: DshModelDescriptor, signal: AbortSignal): Promise<JudgeResult> {
    const stream = await this.stream(model, signal, 'review');
    return judge(input, model, stream, signal);
  }

  async answer(input: AnswerInput, model: DshModelDescriptor, identity: AnswerContainerIdentity,
    signal: AbortSignal): Promise<AnswerOutcome> {
    try {
      const stream = await this.stream(model, signal, 'answer');
      return await answerInContainer(input, model, stream, identity, signal, this.archiveSession);
    } catch (error) {
      if (error instanceof DshModelBindingError) return { status: 'host_error', code: error.code, evidence: {} };
      throw error;
    } finally {
      if (signal.aborted) await retireAnswerContainer(identity);
    }
  }

  private async stream(model: DshModelDescriptor, signal: AbortSignal, purpose: 'answer' | 'review'): Promise<DshModelStream> {
    const prepare = (cancel: AbortSignal) => this.prepareBound(model, purpose === 'review'
      ? cancel : AbortSignal.any([cancel, AbortSignal.timeout(30_000)]));
    let pending: PreparedLlmCall | undefined = await prepare(signal);
    return async function* (request, signal): AsyncGenerator<StreamChunk> {
      // DSH prepares a single dispatch. Each subsequent tool turn binds a fresh call.
      const call = pending ?? await prepare(signal);
      pending = undefined;
      for await (const chunk of call.stream({ ...request, ...call.config, signal })) {
        // Provider failures may contain private transport diagnostics.
        if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
          const { code, providerRetryAfterMs } = chunk.reason.failure;
          yield { type: 'finish', reason: { kind: chunk.reason.kind, failure: { code, message: 'DSH model call failed.',
            ...(providerRetryAfterMs !== undefined && { providerRetryAfterMs }) } } };
        } else yield chunk;
      }
    };
  }
}
