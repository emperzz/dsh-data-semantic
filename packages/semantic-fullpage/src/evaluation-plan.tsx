import { useEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { strategies, strategyIds, usesTextMaterials, usesSemantic, type Strategy } from '../../semantic-eval/src/strategies.ts';
import type { EvaluationRoundOverview, PlanConfirmation, PlanPreview, PlanRow, RoundPlan } from '../../semantic-plugin/src/evaluation-api.ts';
import { SemanticCoverage } from './evaluation-descriptions.tsx';
import { activeJob, EvaluationError, evaluationRequest, jobStates, states } from './evaluation-controls.tsx';
import { requestId, roundLabel, shortId, timeLabel } from './evaluation-identity.ts';
import type { roundStrategies } from './evaluation-strategies.ts';

type Round = ReturnType<typeof roundStrategies>;
type Command = (PlanConfirmation & { action: 'confirm-plan' }) |
  { action: 'pause-plan'; roundId: string; planId: string; requestId: string };
type Pending = { request: Command; label: string };
const choices = { create: '新增执行', start: '启动', resume: '继续', retry: '重新准备', skip: '跳过', blocked: '受阻' };
const stateNames = { ...states, preparing: '准备中', prepare_failed: '准备失败', missing: '未创建', unavailable: '来源不可用' };
const optional = (row: PlanRow) => row.action === 'resume' || row.action === 'retry';
const actionable = (row: PlanRow) => row.action !== 'blocked' && row.action !== 'skip';
const selected = (row: PlanRow, ids: string[]) => actionable(row) && (!optional(row) || ids.includes(row.executionId!));

function pendingPlan(storage: string, roundId: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storage) ?? 'null') as Pending | null;
    if (saved?.request?.roundId === roundId && ['confirm-plan', 'pause-plan'].includes(saved.request.action)) return saved;
  } catch { /* Optional storage. */ }
}

function PlanProgress({ plan, data, disabled, pause }: {
  plan: RoundPlan; data: Round; disabled: boolean; pause?: () => void;
}) {
  const { items } = plan;
  const active = items.some(activeJob);
  const completed = items.filter(item => item.state === 'completed').length;
  const failed = items.filter(item => item.state === 'failed').length;
  const paused = items.filter(item => item.state === 'paused' || item.state === 'interrupted').length;
  const batches = new Map(data.batches.map(b => [b.parent.batchId, b]));
  const total = items.reduce((sum, item) => sum + item.answers + item.awaiting, 0);
  let graded = 0, unavailable = 0;
  const rows = items.map(item => {
    const batch = batches.get(item.batchId);
    const side = batch?.entries.find(e => e.batch.executionId === item.executionId && e.batch.conditions?.strategy === item.strategy);
    const current = side?.report?.summary.graded;
    const pending = item.answers + item.awaiting;
    const missing = !side || side.batch.availability === 'unavailable' || batch?.parent.availability === 'unavailable';
    if (missing) unavailable += pending;
    else if (current !== undefined) graded += Math.min(pending, Math.max(0, current - item.initialGraded));
    return <div key={item.jobId} className="sw-eval-plan-row">
      <b>{item.strategy} · 批次 {shortId(item.batchId)}</b>
      <span title={item.executionId}>执行 {shortId(item.executionId)}</span>
      <span>作业{jobStates[item.state]}</span>
      <span>{missing ? '来源不可用' : current === undefined ? stateNames[side.batch.controlState!] :
        '执行判分 ' + current + ' / ' + item.planned}</span>
      {item.message && <small>{item.message}</small>}
    </div>;
  });
  return <details className="sw-eval-plan-progress" open={active || undefined}>
    <summary>计划 {shortId(plan.planId)} · 完成 {completed} / {items.length} 项 · 失败 {failed} · 暂停或中断 {paused}</summary>
    <div className="sw-eval-action-bar">
      <small>{timeLabel(plan.createdAt)} · 目标题当前已判分 {graded} / {total}{!!unavailable && ' · 不可核实 ' + unavailable} · 按策略分别计题</small>
      {active && pause && <Button size="sm" variant="outline" disabled={disabled} onClick={pause}>暂停此计划</Button>}
    </div>
    <progress value={graded} max={total || 1} aria-label="计划目标题已判分" />
    {rows}
    {(paused > 0 || failed > 0) && <small>作业状态保留当次结果。可重新预检并勾选需要继续的执行，或进入单批处理。</small>}
  </details>;
}

function Preview({ preview, ids, onChange }: { preview: PlanPreview; ids: string[]; onChange: (ids: string[]) => void }) {
  return <>
    <small>已分配 {preview.assigned} / {preview.total} 题 · 未分配 {preview.total - preview.assigned} 题不纳入 · 预检至 {timeLabel(preview.expiresAt)} 有效</small>
    {preview.materials.map(material => {
      if ('counts' in material) return <div key={material.version}><SemanticCoverage {...material} /></div>;
      const { version, coverage: { databases, tables, columns } } = material;
      return <div key={version}>
        <p>说明覆盖 · 库 {databases.join(' / ')} · 表 {tables.join(' / ')} · 列 {columns.join(' / ')}</p>
        <small>说明版本 <code>{version}</code></small>
      </div>;
    })}
    <div>
      {preview.rows.map(row => {
        const { batchId, strategy, executionId, state, action } = row;
        return <div className="sw-eval-plan-row" key={batchId + strategy}>
          <b>{strategy} · 批次 {shortId(batchId)} · {row.planned} 题</b>
          <span>{stateNames[state]}{executionId && ' · 执行 ' + shortId(executionId)}</span>
          <span>当前 EX {row.graded ? row.correct + ' / ' + row.graded : '—'}</span>
          {optional(row) ? <label><input type="checkbox" checked={ids.includes(executionId!)}
            onChange={event => onChange(event.target.checked ? [...ids, executionId!] : ids.filter(id => id !== executionId))} />
            {choices[action]} {strategy} · {shortId(batchId)}</label> : <b>{choices[action]}</b>}
          <small>{row.reason}{(actionable(row) || !!row.answers || !!row.awaiting) && ' · 待答 ' + row.answers + ' 题 · 待评分 ' + row.awaiting + ' 题'}
            {row.version && (usesSemantic(strategy) ? ' · 知识 ' : ' · 说明 ') + shortId(row.version)}</small>
        </div>;
      })}
    </div>
    {preview.rows.some(optional) && <small>勾选才会继续或重新准备。已保存预测只补评分。中断前已请求但未保存预测的题可能再次请求模型。</small>}
  </>;
}

export function RoundPlanner({ round, data, disabled, onSelect, onRefresh, onAccessLost, onRevoke, initialOpen }: {
  onRevoke: (ids: string[]) => void;
  round: EvaluationRoundOverview; data: Round; disabled: boolean; initialOpen: boolean;
  onSelect: () => void; onRefresh: () => void; onAccessLost: (message: string) => void;
}) {
  const roundId = round.resultId;
  const storage = 'semantic-workbench.round-plan.' + roundId;
  const [pending, setPending] = useState(() => pendingPlan(storage, roundId));
  const [open, setOpen] = useState(initialOpen);
  const [selection, setSelection] = useState<Strategy[]>([]);
  const [preview, setPreview] = useState<PlanPreview>();
  const [ids, setIds] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController>();
  useEffect(() => () => controller.current?.abort(), []);
  const batches = new Map(data.batches.map(batch => [batch.parent.batchId, batch]));
  const stale = preview?.rows.some(row => {
    const batch = batches.get(row.batchId);
    const side = batch?.[row.strategy]?.batch;
    if (row.state === 'unavailable' || row.action === 'blocked' && row.graded === undefined) return false;
    if (!batch?.questionIds.length || side?.availability === 'unavailable' && row.action !== 'retry') return true;
    if (side?.executionId !== row.executionId) return true;
    return actionable(row) && side?.revision !== row.revision;
  });
  useEffect(() => {
    if (stale) {
      setPreview(undefined);
      setIds([]);
      setError('执行或来源已变化，请刷新后重新预检。');
    }
  }, [stale]);
  const targets = preview?.rows.filter(row => selected(row, ids)) ?? [];
  const answers = targets.reduce((sum, row) => sum + row.answers, 0);
  const awaiting = targets.reduce((sum, row) => sum + row.awaiting, 0);
  const summary = targets.length + ' 项 · 预计新增答题 ' + answers + ' 题 · 仅补评分 ' + awaiting + ' 题';
  const locked = busy || disabled || !!pending;
  function save(value?: Pending) {
    setPending(value);
    try {
      if (value) sessionStorage.setItem(storage, JSON.stringify(value));
      else sessionStorage.removeItem(storage);
    } catch { /* Fall back to the current page. */ }
  }
  async function submit(saved?: Pending) {
    if (controller.current || disabled || (pending && pending !== saved)) return;
    const { signal } = controller.current = new AbortController();
    setBusy(true);
    setError(undefined);
    setPreview(undefined);
    setIds([]);
    if (saved) save(saved);
    try {
      if (saved) {
        await evaluationRequest({}, signal, saved.request);
        if (signal.aborted) return;
        save();
        setOpen(false);
        onRefresh();
      } else {
        const result = await evaluationRequest<PlanPreview>({}, signal, { action: 'preview-plan', roundId, strategies: selection });
        if (!signal.aborted && result.roundId === roundId) {
          onRevoke(result.rows.flatMap(row => row.state === 'unavailable' ? [row.executionId ?? row.batchId] : []));
          setPreview(result);
        }
      }
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof EvaluationError && failure.status === 401) return onAccessLost(failure.message);
      if (failure instanceof EvaluationError && failure.status < 500) {
        save();
        onRefresh();
      }
      setError(failure instanceof EvaluationError ? failure.message : '与宿主的连接中断，请核对计划状态。');
    } finally {
      controller.current = undefined;
      if (!signal.aborted) setBusy(false);
    }
  }
  function choose(next: Strategy[]) {
    onSelect();
    setSelection(next);
    setPreview(undefined);
    setIds([]);
    setError(undefined);
    setOpen(true);
  }
  const plans = round.plans ?? [];
  const history = plans.slice(1).filter(plan => !plan.items.some(activeJob));
  return <section className="sw-eval-planner" aria-label="整轮执行计划">
    <div className="sw-eval-actions">
      <Button size="sm" variant="outline" disabled={locked} onClick={() => open ? setOpen(false) : choose([])}>
        {open ? '收起计划' : '安排整轮策略'}</Button>
      {!open && strategyIds.map(id => data[id].missing > 0 && <button key={id} type="button" className="sw-eval-filter"
        disabled={locked} onClick={() => choose([id])}>补齐 {id} · 缺 {data[id].missing} 题</button>)}
      {busy && <small role="status">{pending ? '正在提交计划…' : '正在核验执行、模型和材料…'}</small>}
    </div>
    {error && <p role="alert" className="sw-error">{error}</p>}
    {pending && !busy && <div className="sw-eval-confirm">
      <p>回执待确认 · {roundLabel(roundId)} · {pending.label}</p>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => submit(pending)}>重试原计划请求</Button>
    </div>}
    {open && !pending && <div className="sw-eval-confirm">
      <h4>整轮执行计划 · {roundLabel(roundId)} · {round.datasetLabel} · {round.modelLabel}</h4>
      <p>只使用已冻结批次。已完成和运行中的执行将跳过，预检不请求答题模型。</p>
      <div className="sw-eval-actions">
        {strategyIds.map(id => <label key={id}><input type="checkbox" disabled={locked} checked={selection.includes(id)}
          onChange={event => choose(event.target.checked ? [...selection, id] : selection.filter(s => s !== id))} />
          {id} · {strategies[id].name}</label>)}
        <Button size="sm" variant="outline" disabled={locked || !selection.length} onClick={() => submit()}>预检执行计划</Button>
      </div>
      {selection.some(usesTextMaterials) && <small>B 可按需查阅原生说明，仅 BIRD Dev 随题提供非空 evidence。KaggleDBQA 只发送原题。</small>}
      {preview && !stale && <>
        <Preview preview={preview} ids={ids} onChange={setIds} />
        {targets.length ? <>
          <strong>{summary}</strong>
          <small>确认后宿主按上表顺序串行执行，关闭页面后继续。已跳过、受阻或未勾选的项不执行。</small>
          <div><Button size="sm" variant="outline" disabled={locked} onClick={() => submit({
            label: '启动 ' + summary + ' · 预检 ' + shortId(preview.previewId) + ' · ' + targets.map(row =>
              row.strategy + ' 批次 ' + shortId(row.batchId) + (row.executionId ? ' 执行 ' + shortId(row.executionId) : '')).join('、'),
            request: { action: 'confirm-plan', requestId: requestId(), roundId, previewId: preview.previewId, continueIds: ids },
          })}>确认启动计划</Button></div>
        </> : <p>{preview.rows.some(optional) ? '请勾选要继续的执行。' : '没有可启动的工作。'}</p>}
      </>}
    </div>}
    {plans.map((plan, index) => (index === 0 || plan.items.some(activeJob)) && <PlanProgress key={plan.planId} plan={plan}
      data={data} disabled={locked} pause={() => submit({ label: '暂停计划 ' + shortId(plan.planId),
        request: { action: 'pause-plan', roundId, planId: plan.planId, requestId: requestId() } })} />)}
    {!!history.length && <details>
      <summary>历史执行计划 · {history.length} 份</summary>
      {history.map(plan => <PlanProgress key={plan.planId} plan={plan} data={data} disabled />)}
    </details>}
  </section>;
}
