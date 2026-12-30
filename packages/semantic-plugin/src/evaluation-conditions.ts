import { datasetDigest } from '../../semantic-eval/src/batch.ts';
import { isRecord } from '../../semantic-eval/src/inputs.ts';
import { canonicalModel, strategyPrompt } from '../../semantic-eval/src/model-gateway.ts';
import { scorer } from '../../semantic-eval/src/run.ts';
import type { ExecutionConditions } from './evaluation-api.ts';
import type { Strategy } from './evaluation-control.ts';
import type { Plan } from './evaluation-records.ts';

const secretKey = /(?:authorization|credential|api[_-]?key|password|secret|access[_-]?token|private[_-]?paths?|upstream[_-]?response)/iu;

export function textProjection(paths: string[], records: unknown[]) {
  const privateValues = new Set(paths.flatMap((path) => [path, path.replaceAll('\\', '/')]));
  function collect(value: unknown) {
    if (Array.isArray(value)) value.forEach(collect);
    if (!isRecord(value)) return;
    for (const [key, field] of Object.entries(value)) {
      if (secretKey.test(key)) {
        if (typeof field === 'string' && field.length >= 6) privateValues.add(field);
        else if (isRecord(field)) {
          for (const secret of Object.values(field)) if (typeof secret === 'string' && secret.length >= 6) privateValues.add(secret);
        }
      } else if (typeof field === 'object') collect(field);
    }
  }
  records.forEach(collect);
  const sensitive = [...privateValues].filter(Boolean).sort((a, b) => b.length - a.length);
  const unixPath = /(?<![\w<:/])\/(?![/*])[\w.~-]+(?:\/[^\s"'<>;,|)]+)*/gu;
  const sqlText = /'(?:''|[^'])*'|"(?:""|[^"])*"|\x60(?:\x60\x60|[^\x60])*\x60|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/gu;
  return (value: unknown, isSql = false) => {
    if (typeof value !== 'string') return undefined;
    let text = value;
    for (const raw of sensitive) text = text.replaceAll(raw, '[已隐藏]').replaceAll(JSON.stringify(raw).slice(1, -1), '[已隐藏]');
    text = isSql ? text.replace(sqlText, (token) => token.replace(unixPath, '[已隐藏]')) : text.replace(unixPath, '[已隐藏]');
    return text
      .replace(/\b(?:https?|file):\/\/[^\s"'<>]+/giu, '[已隐藏]')
      .replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\r\n"'<>;,|)]+/gu, '[已隐藏]')
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9_.~+\/=-]+/giu, '[已隐藏]')
      .replace(/(["']?(?:api[_-]?key|authorization|credential|secret|password|access[_-]?token)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/giu, '$1[已隐藏]');
  };
}

type ConditionInput = Pick<Extract<Plan, { execution: unknown }>, 'model' | 'source' | 'prompt' | 'scorer'> &
  { execution: { strategy: Strategy } };
export function conditions(plan: Plan | ConditionInput): ExecutionConditions {
  if (!plan.execution) return {};
  const redact = textProjection([plan.source.dataset, plan.source.databases], [plan.model]);
  const contract = strategyPrompt(plan.execution.strategy);
  const known = contract.version === plan.prompt.version && contract.text === plan.prompt.text;
  const fields: ExecutionConditions = {
    strategy: plan.execution.strategy,
    promptVersion: known ? plan.prompt.version : undefined, prompt: known ? contract.text : undefined,
    scorer: scorer.version === plan.scorer.version ? plan.scorer.version : undefined,
  };
  try {
    const model = canonicalModel(plan.model);
    const policy = model.retryPolicy;
    return { ...fields, provider: redact(model.provider), model: redact(model.name),
      contextWindow: model.contextWindow, maxTokens: model.maxTokens, reasoningEffort: redact(model.reasoningEffort),
      settings: model.settingsFingerprint, retry: policy && (policy.mode === 'normal' || policy.mode === 'always')
        ? (policy.mode === 'always' ? '持续重试' : '最多 ' + Number(policy.maxRetries) + ' 次') +
          ' · ' + datasetDigest(JSON.stringify(policy)) : undefined };
  } catch { return fields; }
}

export function executionConditions(plan: Plan, model: Plan['model'], strategy: Strategy): ExecutionConditions {
  return conditions({ source: plan.source, model, scorer,
    execution: { strategy },
    prompt: strategyPrompt(strategy) });
}
