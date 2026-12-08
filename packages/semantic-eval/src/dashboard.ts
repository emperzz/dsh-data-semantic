import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishText } from 'dsh-semantic-core';
import { readBatch } from './batch.ts';
import { isRecord, readText } from './bird.ts';

type Item = ReturnType<typeof readBatch>['items'][number];
type Attempt = Item['attempts'][number];
type Metric = { numerator: number; denominator: number };

export function summarizeBatch(items: Item[]) {
  const published = items.flatMap(({ result }) => result ? [result] : []);
  const scored = published.filter(({ ex }) => ex !== null);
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

const labels: Record<string, string> = {
  correct: '正确', pending: '待答题', awaiting_score: '待评分', infrastructure_failure: '基础设施失败',
  missing_submission: '缺少提交', invalid_submission: '提交无效', abstained: '主动弃答',
  unknown_database: '未知数据库', wrong_database: '选错库', result_mismatch: 'SQL 结果不一致',
  prediction_sql_error: '预测 SQL 错误', reference_sql_error: '参考 SQL 错误', timeout: '执行超时',
  resource_limit: '超过评分资源上限', infrastructure_error: '评分基础设施故障',
  scored: '已发布评分', interrupted: '执行中断', model_error: '模型故障', host_error: '宿主故障',
};

const missing = '未取得';
const escape = (value: unknown) => String(value ?? missing).replace(/[&<>"']/gu, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character);
const count = (value: unknown) => typeof value === 'number' ? value.toLocaleString('en-US') : missing;
const elapsed = (value: unknown) => typeof value === 'number' ? `${(value / 1000).toFixed(2)} 秒` : missing;

function metric(title: string, { numerator, denominator }: Metric, definition: string) {
  const rate = denominator ? `${(100 * numerator / denominator).toFixed(1)}%` : '—';
  return `<article class="metric">
    <h2>${title}</h2><strong>${rate}</strong><p><b>${numerator} / ${denominator}</b> · ${definition}</p>
  </article>`;
}

function usage(evidence: Record<string, unknown> | undefined) {
  const available = isRecord(evidence?.usage) ? evidence.usage : {};
  const requests = evidence?.model_requests;
  const coverage = typeof requests === 'number' && requests > 0 && typeof available.requests_with_usage === 'number' ?
    `（${count(available.requests_with_usage)} / ${count(requests)} 次请求上报输入和输出）` : '';
  const cache = evidence?.protocol === 'anthropic' ?
    ` · 缓存创建 ${count(available.cache_creation_input_tokens)} · 缓存读取 ${count(available.cache_read_input_tokens)}` : '';
  return `输入 ${count(available.input_tokens)} · 输出 ${count(available.output_tokens)}${cache} ${coverage}`;
}

function toolTrail(evidence: Record<string, unknown> | undefined) {
  const calls = Array.isArray(evidence?.tool_calls) ? evidence.tool_calls.filter(isRecord) : [];
  if (!calls.length) return '<p class="muted">未记录工具调用</p>';
  return `<ol class="tools">${calls.map((call) => `<li><code>${escape(call.name)}</code>
    <span>${escape(call.status ?? '状态未取得')}</span>
    ${isRecord(call.arguments) && Object.keys(call.arguments).length ?
      `<pre>${escape(JSON.stringify(call.arguments, null, 2))}</pre>` : ''}</li>`).join('')}</ol>`;
}

function validationMessage(evidence: Record<string, unknown> | undefined) {
  const validation = evidence?.sql_validation;
  return isRecord(validation) && typeof validation.message === 'string' ? validation.message : undefined;
}

function attemptDetail(attempt: Attempt) {
  const { start, end } = attempt;
  const diagnostic = end?.message ?? validationMessage(end?.evidence);
  return `<li>
    <strong>尝试 ${attempt.number} · ${start.kind === 'score' ? '补评分' : '答题'}</strong>
    <span>${end ? escape(labels[end.status]) : '尚无结束记录'}${end?.code ? ` · <code>${escape(end.code)}</code>` : ''}</span>
    <small>${escape(start.at)}${end ? ` → ${escape(end.at)} · ${elapsed(end.duration_ms)}` : ''}</small>
    ${diagnostic ? `<p>${escape(diagnostic)}</p>` : ''}
    ${end?.evidence ? `<p>模型请求 ${count(end.evidence.model_requests)} · Token ${usage(end.evidence)}</p>${toolTrail(end.evidence)}` : ''}
    ${end?.text ? `<details class="raw"><summary>原始回答</summary><pre>${escape(end.text)}</pre></details>` : ''}
  </li>`;
}

function reason(item: Item) {
  if (item.result) {
    const { status } = item.result;
    if ((status === 'timeout' || status === 'resource_limit') && 'stage' in item.result) {
      const { stage } = item.result;
      const stageLabel = { prediction: '预测 SQL', reference: '参考 SQL', infrastructure: '基础设施' }[stage];
      return { status, key: `${status}:${stage}`, label: `${labels[status]} · ${stageLabel}` };
    }
    return { status, key: status, label: labels[status] };
  }
  const last = item.attempts.at(-1)?.end;
  if (item.state === 'infrastructure_failure' && last) {
    return { status: last.status, key: last.code ?? last.status,
      label: last.code ? `${labels[last.status]} · ${last.code}` : labels[last.status] };
  }
  return { status: item.state, key: item.state, label: labels[item.state] };
}

function questionDetail(item: Item, databases: ReturnType<typeof readBatch>['plan']['snapshot']) {
  const { question, answer, result, attempts, state } = item;
  const outcome = reason(item);
  const prediction = answer?.submission;
  const picked = answer?.scoring_submission;
  const originalId = prediction && 'database_id' in prediction ? prediction.database_id : undefined;
  const selected = picked && 'database_id' in picked ? databases.find(({ database_id }) => database_id === picked.database_id)?.db_id : undefined;
  const sql = prediction && 'sql' in prediction ? prediction.sql : undefined;
  const diagnostic = result && 'message' in result ? result.message : validationMessage(answer?.evidence);
  const tone = result?.ex === 1 ? 'good' : state === 'infrastructure_failure' || result?.ex === 0 ? 'issue' : 'waiting';
  return `<details class="question" data-db="${escape(question.db_id)}" data-difficulty="${escape(question.difficulty)}" data-reason="${escape(outcome.key)}">
    <summary>
      <span class="question-id">#${question.question_id}</span><span>${escape(question.question)}</span>
      <span class="row-meta"><code>${escape(question.db_id)}</code><small>${escape(question.difficulty)}</small></span>
      <span class="verdict ${tone}">${escape(labels[outcome.status])}</span>
    </summary>
    <div class="detail">
      <h3>判定 · ${escape(outcome.label)}</h3>
      <p><code>${escape(outcome.status)}</code> · EX ${result?.ex ?? '—'}${result && 'stage' in result ? ` · ${escape(result.stage)}` : ''}</p>
      ${diagnostic ? `<p>${escape(diagnostic)}</p>` : ''}
      <div class="comparison">
        <section><h4>预测库</h4><p><code>${escape(selected ?? (originalId ? '未知数据库' : '无选库提交'))}</code></p>
          ${originalId ? `<p><small>答题端发现 ID</small> <code>${escape(originalId)}</code></p>` : ''}
          <h4>预测 SQL</h4><pre>${escape(sql ?? '无有效 SQL 提交')}</pre></section>
        <section><h4>目标库</h4><p><code>${escape(question.db_id)}</code></p>
          <h4>参考 SQL</h4><pre>${escape(question.SQL)}</pre></section>
      </div>
      <h4>工具轨迹</h4>
      <p class="muted">答题耗时 ${elapsed(answer?.duration_ms)} · 模型请求 ${count(answer?.evidence.model_requests)}
        · Token ${usage(answer?.evidence)}</p>
      ${toolTrail(answer?.evidence)}
      ${answer ? `<details class="raw"><summary>原始回答</summary><pre>${escape(answer.text)}</pre></details>` : ''}
      <h4>尝试记录</h4>
      ${attempts.length ? `<ol class="attempts">${attempts.map(attemptDetail).join('')}</ol>` : '<p class="muted">尚无尝试</p>'}
    </div>
  </details>`;
}

function select(key: string, title: string, choices: Iterable<[string, string]>) {
  return `<label>${title}<select id="${key}"><option value="">全部</option>
    ${[...choices].sort((left, right) => left[0].localeCompare(right[0])).map(([value, label]) =>
      `<option value="${escape(value)}">${escape(label)}</option>`).join('')}</select></label>`;
}

const filterScript = `
const filters = document.querySelector('#filters');
const rows = document.querySelectorAll('.question');
const selects = [...filters.querySelectorAll('select')];
const visibleCount = document.querySelector('#visible-count');
const empty = document.querySelector('#empty');
filters.addEventListener('change', () => {
  let visible = 0;
  for (const row of rows) {
    row.hidden = selects.some(select => select.value && row.dataset[select.id] !== select.value);
    if (!row.hidden) visible++;
  }
  visibleCount.textContent = \`\${visible} / \${rows.length} 题\`;
  empty.hidden = visible > 0;
});
`;

export function exportDashboard(run: string, output: string) {
  const { plan, items } = readBatch(run);
  const totals = summarizeBatch(items);
  const file = resolve(output);
  if (!file.toLowerCase().endsWith('.html')) throw new Error('Dashboard 输出文件须使用 .html 扩展名。');
  const reasons = new Map(items.map((item) => {
    const { key, label } = reason(item);
    return [key, label];
  }));
  const databases = new Map(items.map(({ question }) => [question.db_id, question.db_id]));
  const difficulties = new Map(items.map(({ question }) => [question.difficulty, question.difficulty]));
  const scriptHash = createHash('sha256').update(filterScript).digest('base64');
  const css = readText(fileURLToPath(new URL('./dashboard.css', import.meta.url)));
  const html = `<!doctype html>
<html lang="zh-CN"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'; base-uri 'none'; form-action 'none'">
  <title>BIRD Dev 批次评测</title><style>${css}</style>
</head><body>
  <header><div class="shell hero">
    <div><p class="kicker">BIRD DEV / 本地评测</p><h1>批次评测</h1></div>
    <dl><div><dt>模型</dt><dd>${escape(plan.model.name)}</dd></div>
      <div><dt>指令／评分</dt><dd>${escape(plan.prompt.version)} / ${escape(plan.scorer.version)}</dd></div>
      <div><dt>导出时间</dt><dd><time>${new Date().toISOString()}</time></dd></div></dl>
  </div></header>
  <main class="shell">
    <section class="progress" aria-labelledby="progress-title">
      <div><h2 id="progress-title">批次进度</h2><p><strong>${totals.published} / ${totals.planned}</strong> 题已发布评分</p></div>
      <div><progress value="${totals.published}" max="${totals.planned}" aria-label="已发布评分题数"></progress>
        <p>有判分 ${totals.graded} · 未完成 ${totals.incomplete} · 基础设施失败 ${totals.infrastructure}</p></div>
    </section>
    <div class="metrics">
      ${metric('选库准确率', totals.selection, '选对库 / 已发布评分')}
      ${metric('选对库后的 SQL 准确率', totals.sql, 'EX 为 1 / 选对库且 EX 可用')}
      ${metric('端到端准确率', totals.endToEnd, 'EX 为 1 / EX 可用')}
    </div>
    <section class="records" aria-labelledby="records-title">
      <div class="records-head"><h2 id="records-title">逐题记录</h2><p id="visible-count" aria-live="polite">${items.length} / ${items.length} 题</p></div>
      <div id="filters" class="filters">
        ${select('db', '目标库', databases)}${select('difficulty', '难度', difficulties)}${select('reason', '判定或失败原因', reasons)}
      </div>
      <p id="empty" hidden>没有符合筛选条件的题目。</p>
      ${items.map((item) => questionDetail(item, plan.snapshot)).join('\n')}
    </section>
  </main>
  <script>${filterScript}</script>
</body></html>\n`;
  publishText(file, html, 'replace');
  return { file, ...totals };
}
