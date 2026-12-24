import type { readBatch } from './batch.ts';
import { scorer } from './run.ts';
import { isRecord } from './inputs.ts';

type Item = ReturnType<typeof readBatch>['items'][number];
type Databases = ReturnType<typeof readBatch>['plan']['snapshot'];

type SummaryItem = { state: Item['state']; result?: Pick<NonNullable<Item['result']>, 'ex' | 'selected_db_id' | 'target_db_id'> };

export function summarizeBatch(items: SummaryItem[]) {
  const published = items.flatMap(({ result }) => result ? [result] : []);
  const scored = published.filter(({ ex }) => ex === 0 || ex === 1);
  const matchesTarget = ({ selected_db_id, target_db_id }: typeof published[number]) => selected_db_id === target_db_id;
  const rightDatabase = scored.filter(matchesTarget);
  const infrastructure = items.filter(({ state }) => state === 'infrastructure_failure').length;
  return {
    planned: items.length, graded: scored.length, published: published.length,
    incomplete: items.length - scored.length - infrastructure, infrastructure,
    selection: { numerator: published.filter(matchesTarget).length, denominator: published.length },
    sql: { numerator: rightDatabase.filter(({ ex }) => ex === 1).length, denominator: rightDatabase.length },
    endToEnd: { numerator: scored.filter(({ ex }) => ex === 1).length, denominator: scored.length },
  };
}

export const snapshotCheckLabels = {
  snapshot_info_timeout: 'Docker 引擎检查（docker info）连续两次超时。',
  snapshot_version_timeout: 'Docker 版本检查（docker version）连续两次超时。',
  snapshot_info_failed: 'Docker 引擎检查（docker info）执行失败。',
  snapshot_version_failed: 'Docker 版本检查（docker version）执行失败。',
} as const;

export function isSnapshotCheckCode(code: string): code is keyof typeof snapshotCheckLabels {
  return Object.hasOwn(snapshotCheckLabels, code);
}

export const outcomeLabels = {
  ...snapshotCheckLabels,
  graded: '已判定', correct: '正确', pending: '待答题', awaiting_score: '待评分', infrastructure_failure: '基础设施失败',
  missing_submission: '缺少提交', invalid_submission: '提交无效', abstained: '主动弃答',
  unknown_database: '未知数据库', wrong_database: '选错库', result_mismatch: 'SQL 结果不一致',
  prediction_sql_error: '预测 SQL 错误', reference_sql_error: '参考 SQL 错误', timeout: '执行超时',
  resource_limit: '超过评分资源上限', infrastructure_error: '评分基础设施故障',
  model_max_tokens: '输出达到 token 上限',
  scored: '已发布评分', interrupted: '执行中断', model_error: '模型故障', host_error: '宿主故障',
};

export const publicStageLabels = { prediction: '预测 SQL', reference: '参考 SQL', infrastructure: '基础设施' };
const knownCodes = new Set([
  ...Object.keys(snapshotCheckLabels),
  'answer_failed', 'score_failed', 'process_interrupted', 'sql_validation_failed', 'model_invalid_stream',
  'model_max_tokens', 'model_request_failed', 'model_unreachable', 'model_timeout', 'model_empty_response', 'host_timeout',
  'container_failed', 'host_model_unavailable', 'model_tool_limit', 'model_turn_limit', 'invalid_model_json',
  'model_transport', 'runner_relay', 'runner_startup', 'isolation_probe', 'container_protocol',
  'run_timeout', 'docker_executable_missing', 'docker_startup', 'snapshot_volume_unavailable', 'dsh_incomplete',
  'reference_sql_error', 'resource_limit', 'timeout', 'infrastructure_error',
  'AUTH', 'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID',
  'runtime_mismatch', 'model_unavailable', 'ACCOUNT_QUOTA', 'CONTENT_REFUSED', 'CONTEXT_WINDOW_EXCEEDED', 'EMPTY_RESPONSE', 'INVALID_RESPONSE',
  'MALFORMED_RESPONSE', 'PI_AI_ERROR', 'QUOTA', 'RATE_LIMIT', 'SERVER', 'STREAM_CLOSED', 'TIMEOUT', 'TRANSPORT',
]);

export function publicAttemptCode(value: unknown) {
  return typeof value === 'string' && (knownCodes.has(value) || /^(?:model_http_|HTTP_)[1-5][0-9]{2}$/u.test(value))
    ? value : undefined;
}

export function reportReason(item: Item) {
  if (item.result) {
    const { status } = item.result;
    if ((status === 'timeout' || status === 'resource_limit') && 'stage' in item.result) {
      const { stage } = item.result;
      return { status, key: status + ':' + stage, label: outcomeLabels[status] + ' · ' + publicStageLabels[stage] };
    }
    return { status, key: status, label: outcomeLabels[status] };
  }
  const last = item.attempts.findLast(({ end }) => end)?.end;
  if (item.state === 'infrastructure_failure' && last) {
    const code = publicAttemptCode(last.code);
    return { status: last.status, key: code ?? last.status,
      label: code ? outcomeLabels[last.status] + ' · ' + (outcomeLabels[code as keyof typeof outcomeLabels] ?? code) : outcomeLabels[last.status] };
  }
  return { status: item.state, key: item.state, label: outcomeLabels[item.state] };
}

function predictedDatabase(item: Item, databases: Databases) {
  const picked = item.answer?.scoring_submission;
  if (picked && 'database_id' in picked) return databases.find(({ database_id }) => database_id === picked.database_id)?.db_id ?? undefined;
  const selected = item.result?.selected_db_id;
  return databases.find(({ db_id }) => db_id !== null && db_id === selected)?.db_id ?? undefined;
}

export function projectReport(items: Item[], databases: Databases) {
  return {
    summary: summarizeBatch(items),
    rows: items.map(item => ({
      questionId: item.question.question_id, targetDb: item.question.db_id, difficulty: item.question.difficulty,
      ...(item.question.origin && { origin: item.question.origin }),
      hasEvidence: Boolean(item.question.evidence?.trim()),
      predictedDb: predictedDatabase(item, databases), state: item.state,
      verdict: item.result?.ex === 1 ? 'correct' as const : item.result?.ex === 0 ? 'incorrect' as const : null,
      reason: reportReason(item), ex: item.result?.ex ?? null,
      ...(item.result && item.result.scorer_version !== scorer.version && { unknownScorer: true }),
      birdEx: item.result?.scorer_version === scorer.version && (item.result.bird_ex === 0 || item.result.bird_ex === 1)
        ? item.result.bird_ex : null,
      scorerVersion: item.result?.scorer_version === scorer.version
        ? item.result.scorer_version : undefined,
      predictionSaved: Boolean(item.answer), cost: answerCost(item),
    })),
  };
}

function numberField(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function projectEvidence(evidence: Record<string, unknown> | undefined) {
  const { input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, requests_with_usage } =
    isRecord(evidence?.usage) ? evidence.usage : {};
  return {
    usage: {
      input: numberField(input_tokens), output: numberField(output_tokens),
      cacheCreation: numberField(cache_creation_input_tokens), cacheRead: numberField(cache_read_input_tokens),
      cacheApplicable: numberField(cache_creation_input_tokens) !== undefined || numberField(cache_read_input_tokens) !== undefined,
      requestsWithUsage: numberField(requests_with_usage), requests: numberField(evidence?.model_requests),
    },
  };
}

function answerAttempts({ attempts, answer }: Item) {
  const answers = attempts.filter(a => a.start.kind === 'answer');
  const records = answers.map(({ number, end }) => {
    // A saved answer owns its attempt even when scoring was interrupted or retried separately.
    return answer?.attempt === number ? answer : end?.stage === 'answer' ? end : undefined;
  });
  // A missing attempt makes the total cost unknown.
  if (answer && !records.includes(answer)) records.push(answer);
  if (answers.some((attempt, index) => attempt.number !== index + 1) ||
      (answer && (!Number.isSafeInteger(answer.attempt) || answers.at(-1)?.number !== answer.attempt))) records.push(undefined);
  return records;
}

function answerCost(item: Item) {
  const parts = answerAttempts(item).map(record => {
    const { usage } = projectEvidence(record?.evidence);
    const totals = record?.evidence?.usage;
    const complete = (key: string) => usage.requests === undefined ||
      usage.requests === ((isRecord(totals) ? numberField(totals[key]) : undefined) ?? usage.requestsWithUsage);
    return {
      input: complete('requests_with_input') ? usage.input : undefined,
      output: complete('requests_with_output') ? usage.output : undefined,
      durationMs: numberField(record?.duration_ms),
    };
  });
  function sum(key: keyof typeof parts[number]) {
    if (!parts.length || parts.some(part => part[key] === undefined)) return;
    return parts.reduce((total, part) => total + part[key]!, 0);
  }
  return { input: sum('input'), output: sum('output'), durationMs: sum('durationMs') };
}

export { compareReports, type ComparisonBasis } from './report-comparison.ts';

export function projectAttempts(attempts: Item['attempts']) {
  return attempts.map(({ number, start, end }) => ({
    number, kind: start.kind, startedAt: start.at, endedAt: end?.at, status: end?.status,
    stage: end?.stage, durationMs: numberField(end?.duration_ms), code: publicAttemptCode(end?.code),
  }));
}
