import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { isStrategy, needsDescriptions, strategies, strategyIds, type Strategy, type StrategySelection } from '../../semantic-eval/src/strategies.ts';
import { RegradeReport } from './evaluation-report.tsx';
import { roundLabel, shortId } from './evaluation-identity.ts';
import { DescriptionPreview } from './evaluation-descriptions.tsx';
import type { EvaluationDescriptionPreview } from '../../semantic-plugin/src/evaluation-api.ts';
import { evaluationPath, observationHeader, type EvaluationBatch, type EvaluationJob, type EvaluationOptions, type EvaluationPreview,
  type EvaluationRegrade, type EvaluationReport, type EvaluationRound, type EvaluationSamplePreview,
  type EvaluationSampling } from '../../semantic-plugin/src/evaluation-api.ts';
import { useSelection } from '../../semantic-plugin/src/browser-state.ts';

export class EvaluationError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

export async function evaluationRequest<Value>(params: Record<string, string>, signal?: AbortSignal, body?: object,
  path = evaluationPath, observation?: string): Promise<Value> {
  const url = new URL(path, document.baseURI);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, { signal, redirect: 'manual', cache: 'no-store',
    ...(observation && { headers: { [observationHeader]: observation } }),
    ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (response.type === 'opaqueredirect' || [302, 401, 403].includes(response.status)) {
    throw new EvaluationError(401, '评测访问已失效，请重新进入 DSH。');
  }
  if (!response.ok) {
    const error: { message?: unknown; code?: unknown } | undefined = await response.json().catch(() => undefined);
    throw new EvaluationError(response.status, typeof error?.message === 'string' ? error.message : '评测宿主暂时不可用。',
      typeof error?.code === 'string' ? error.code : undefined);
  }
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new EvaluationError(401, '评测访问已失效，请重新进入 DSH。');
  }
  return response.json();
}

export const states = {
  frozen: '题单已冻结', preparing: '正在准备批次', ready: '待启动', prepare_failed: '批次准备失败',
  queued: '已排队', running: '正在运行', pause_requested: '当前题收尾后暂停', paused: '已暂停',
  completed: '已完成', completed_with_failures: '已结束，有基础设施失败', interrupted: '宿主已中断', blocked: '运行受阻',
};
export const jobStates = { queued: '已排队', running: '运行中', completed: '已完成', failed: '失败', paused: '已暂停', interrupted: '已中断' };
const screens = { report: '查看结果', regrade: '离线重评', model: '运行模型' };
export type EvaluationScreen = keyof typeof screens;
const errorText = (error: unknown) => error instanceof EvaluationError ? error.message : '与宿主的连接中断，请重试。';
const activeJob = (state: EvaluationJob['state']) => state === 'queued' || state === 'running';
const savedCommand = 'semantic-workbench.evaluation-pending';

type Command =
  { action: 'create' | 'sample-confirm'; previewId: string } |
  ({ action: 'add-execution'; batchId: string } & StrategySelection) |
  { action: 'start' | 'pause' | 'resume'; batchId: string; executionId?: string; expectedRevision: number } |
  { action: 'regrade'; batchId: string; executionId: string };
type PendingCommand = {
  request: Command & { requestId: string };
  strategy?: Strategy; datasetId?: string; modelId?: string;
};
const actionLabels = {
  create: '创建固定批次', 'sample-confirm': '生成抽样批次', 'add-execution': '创建策略执行',
  start: '启动模型答题', pause: '暂停', resume: '继续', regrade: '离线重评',
};

function pendingCommand(): PendingCommand | undefined {
  try {
    const saved: PendingCommand | null = JSON.parse(sessionStorage.getItem(savedCommand) ?? 'null');
    return saved?.request?.requestId && Object.hasOwn(actionLabels, saved.request.action) ? saved : undefined;
  }
  catch { return undefined; }
}

function retryTarget({ request, strategy, datasetId, modelId }: PendingCommand) {
  const action = request.action === 'resume' && !request.executionId ? '重新准备批次' : actionLabels[request.action];
  if (!('batchId' in request)) return [action, '数据集 ' + datasetId, '模型 ' + modelId, '预检 ' + request.previewId].join(' · ');
  return [action, '批次 ' + request.batchId, strategy && '策略 ' + strategy,
    'executionId' in request && request.executionId && '执行 ' + request.executionId].filter(Boolean).join(' · ');
}

type AccessLost = (message: string) => void;
function useJob(onAccessLost: AccessLost, id?: string) {
  const [job, setJob] = useState<EvaluationJob>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let fetching = false;
    async function read() {
      clearTimeout(timer);
      if (!id || fetching || document.hidden || controller.signal.aborted) return;
      fetching = true;
      let again = true;
      try {
        const next = await evaluationRequest<EvaluationJob>({ view: 'job', jobId: id }, controller.signal);
        again = activeJob(next.state);
        if (!controller.signal.aborted) {
          setJob(next);
          setError(undefined);
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof EvaluationError && failure.status === 401) onAccessLost(failure.message);
        if (failure instanceof EvaluationError && [404, 422].includes(failure.status)) setJob(undefined);
        setError(errorText(failure));
        if (failure instanceof EvaluationError && [401, 404].includes(failure.status)) again = false;
      } finally {
        fetching = false;
        if (again && !document.hidden && !controller.signal.aborted) timer = setTimeout(read, 2000);
      }
    }
    void read();
    document.addEventListener('visibilitychange', read);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [id, onAccessLost]);
  return { job: job?.jobId === id ? job : undefined, error };
}

function useEvaluationProgress<Value>(onAccessLost: AccessLost, params: Record<string, string> | undefined, revision: number,
  interval = 2500) {
  const [result, setResult] = useState<{ params: typeof params; revision: number; value?: Value; error?: string }>();
  useEffect(() => {
    if (!params) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let fetching = false;
    async function read() {
      clearTimeout(timer);
      if (!params || fetching || document.hidden || signal.aborted) return;
      fetching = true;
      let again = true;
      try {
        const value = await evaluationRequest<Value>(params, signal);
        if (!signal.aborted) setResult({ params, revision, value });
      } catch (failure) {
        if (signal.aborted) return;
        setResult({ params, revision, error: errorText(failure) });
        if (failure instanceof EvaluationError && failure.status === 401) {
          again = false;
          onAccessLost(failure.message);
        }
      } finally {
        fetching = false;
        if (again && !document.hidden && !signal.aborted) timer = setTimeout(read, interval);
      }
    }
    void read();
    document.addEventListener('visibilitychange', read);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [params, revision, interval, onAccessLost]);
  return result?.params === params && result?.revision === revision ? result : undefined;
}

function RoundProgress({ round, historical = false, selectedBatch, onSelect, disabled, times, onPlan }: {
  onPlan: (id: string) => void;
  times: Map<string, string>;
  round: EvaluationRound; historical?: boolean; selectedBatch?: string;
  onSelect: (id: string) => void; disabled: boolean;
}) {
  const { total, assigned, graded, remaining, latestBatch } = round;
  return <div className="sw-eval-round-progress">
    <section aria-label={historical ? '历史轮次进度' : '本轮进度'}>
      <h4>{historical ? '历史轮次进度' : '本轮进度'} · {roundLabel(round.roundId)}</h4>
      <small>{total} 题{times.get(round.roundId)}</small>
      <p>已分配 <strong>{assigned} / {total}</strong> 题</p>
      <progress value={assigned} max={total} aria-label="轮次已分配题数" />
      <small>{remaining ? `可分配 ${remaining} 题` : '本轮已分配完毕'}</small>
      <p>已判分{strategyIds.map(id => ' · ' + id + ' ' + graded[id] + ' / ' + total)}</p>
      <div><Button size="sm" variant="outline" disabled={disabled} onClick={() => onPlan(round.roundId)}>安排本轮策略</Button></div>
    </section>
    {latestBatch && <section aria-label="最近批次进度">
      <h4>最近批次进度 · {shortId(latestBatch.batchId)}</h4>
      <p>已判分{strategyIds.map(id => ' · ' + id + ' ' + latestBatch.graded[id] + ' / ' + latestBatch.planned)}</p>
      <small>{states[latestBatch.state]}</small>
      {latestBatch.batchId !== selectedBatch && <div>
        <Button size="sm" type="button" variant="outline" disabled={disabled}
          onClick={() => onSelect(latestBatch.batchId)}>查看最近批次</Button>
      </div>}
    </section>}
  </div>;
}

export function EvaluationControls({ times, onPlan, previewSource, hasExecutions, active, batch, report, disabled, executionIssue, availableStrategies, screen, onScreenChange, settingsRevision, reportRevision, onAccepted, onAccessLost }: {
  onPlan: (id: string) => void;
  times: Map<string, string>;
  previewSource?: EvaluationBatch['conditions']; hasExecutions: boolean;
  active: boolean; batch?: EvaluationBatch; report?: EvaluationReport; disabled: boolean;
  screen: EvaluationScreen; onScreenChange: (screen: EvaluationScreen) => void; settingsRevision: number; reportRevision: number;
  executionIssue?: string; availableStrategies: Strategy[];
  onAccepted: (id: string, executionId?: string) => void;
  onAccessLost: AccessLost;
}) {
  const canAdd = availableStrategies.length > 0;
  const executionId = batch?.executionId;
  const [options, setOptions] = useState<EvaluationOptions>();
  const [optionsError, setOptionsError] = useState<string>();
  const [datasetId, setDataset] = useSelection('evaluation-dataset');
  const [modelId, setModel] = useSelection('evaluation-model');
  const [ids, setIds] = useState('');
  const [preview, setPreview] = useState<EvaluationPreview>();
  const [native, setNative] = useState<EvaluationDescriptionPreview>();
  const nativeRequest = useRef<AbortController | undefined>(undefined);
  const [inspecting, setInspecting] = useState(false);
  const [samplePreview, setSamplePreview] = useState<EvaluationSamplePreview>();
  const [samplingRevision, setSamplingRevision] = useState(0);
  const [batchSizeDraft, setBatchSizeDraft] = useState<string>();
  const [historyRoundId, setHistoryRoundId] = useState('');
  const [confirm, setConfirm] = useState<'start' | 'resume' | Strategy>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(pendingCommand);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [regradeSelection, setRegradeSelection] = useState<{ executionId: string; jobId: string }>();
  const control = useJob(onAccessLost, active && screen === 'model' ? batch?.latestJobId : undefined);
  const regrades = report?.batch.regrades ?? [];
  const regradeId = (regradeSelection?.executionId === batch?.executionId && regradeSelection?.jobId) || regrades[0]?.jobId;
  const offline = useJob(onAccessLost, active && screen === 'regrade' ? regradeId : undefined);
  const completedRegradeId = offline.job?.result?.regradeId;
  const regradeParams = useMemo(() => completedRegradeId ? { view: 'regrade', jobId: completedRegradeId } : undefined,
    [completedRegradeId]);
  const regraded = useEvaluationProgress<EvaluationRegrade>(onAccessLost, regradeParams, reportRevision, 10_000);
  const predictions = report?.rows.filter(({ predictionSaved }) => predictionSaved).length ?? 0;
  const datasetSelected = options?.datasets.some(({ id }) => id === datasetId);
  const modelSelected = options?.models.some(({ id }) => id === modelId);
  const configuredPair = datasetSelected && modelSelected;
  const samplingAvailable = active && screen === 'model' && !disabled && !!options?.available && configuredPair;
  const samplingParams = useMemo(() => samplingAvailable ? { view: 'sampling', datasetId, modelId } : undefined,
    [samplingAvailable, datasetId, modelId]);
  const samplingQuery = useEvaluationProgress<EvaluationSampling>(onAccessLost, samplingParams, samplingRevision + settingsRevision);
  const sampling = samplingQuery?.value;
  const currentRound = sampling?.current;
  const historyRound = sampling?.rounds.find(({ roundId }) => roundId === historyRoundId && roundId !== currentRound?.roundId);
  const selectedRoundId = batch?.roundId;
  const showSelectedRound = active && screen === 'model' && !disabled && selectedRoundId &&
    selectedRoundId !== currentRound?.roundId && selectedRoundId !== historyRound?.roundId;
  const selectedRoundFromPair = showSelectedRound ? sampling?.rounds.find(({ roundId }) => roundId === selectedRoundId) : undefined;
  const roundIdToRead = showSelectedRound && !selectedRoundFromPair ? selectedRoundId : undefined;
  const roundParams = useMemo(() => roundIdToRead ? { view: 'round', roundId: roundIdToRead } : undefined, [roundIdToRead]);
  const roundQuery = useEvaluationProgress<EvaluationRound>(onAccessLost, roundParams, samplingRevision + settingsRevision);
  const selectedRound = selectedRoundFromPair ?? roundQuery?.value;
  const batchSizeInput = batchSizeDraft ?? String(sampling?.batchSize ?? '');
  const batchSize = Number(batchSizeInput);
  const batchSizeChanged = batchSize !== sampling?.batchSize;
  const preparing = currentRound?.latestBatch?.state === 'preparing' || currentRound?.latestBatch?.state === 'prepare_failed';

  useEffect(() => {
    if (!active || screen !== 'model') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function readOptions() {
      try {
        const value = await evaluationRequest<EvaluationOptions>({ view: 'options' }, controller.signal);
        if (controller.signal.aborted) return;
        setOptions(value);
        setOptionsError(undefined);
        if (!value.available && !controller.signal.aborted) timer = setTimeout(readOptions, 2000);
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof EvaluationError && failure.status === 401) onAccessLost(failure.message);
        setOptionsError(errorText(failure));
      }
    }
    void readOptions();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, screen, settingsRevision, onAccessLost]);

  useEffect(() => {
    setPreview(undefined);
    setSamplePreview(undefined);
    setBatchSizeDraft(undefined);
    setHistoryRoundId('');
  }, [settingsRevision, datasetId, modelId]);

  useEffect(() => {
    setConfirm(undefined);
    setNative(undefined);
    setError(undefined);
    return () => nativeRequest.current?.abort();
  }, [batch?.batchId, executionId, screen, settingsRevision, canAdd]);

  const scope = useRef('');
  scope.current = screen + '/' + (executionId ?? batch?.batchId ?? '');

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try { await action(); }
    catch (failure) {
      if (failure instanceof EvaluationError && failure.status === 401) onAccessLost(failure.message);
      setError(errorText(failure));
    }
    finally { setBusy(false); inFlight.current = false; }
  }

  function preflight(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      setPreview(undefined);
      const fields = ids.trim().split(/\s*[,\n，]\s*/u);
      if (fields.some((value) => !/^[0-9]+$/u.test(value) || !Number.isSafeInteger(Number(value)))) {
        throw new EvaluationError(400, '请输入非负整数题号，以逗号或换行分隔。');
      }
      const data = await evaluationRequest<EvaluationPreview>({}, undefined, {
        action: 'preview', datasetId, modelId, questionIds: fields.map(Number),
      });
      setPreview(data);
    });
  }

  function previewNative(selected: EvaluationBatch, strategy: Strategy) {
    void run(async () => {
      const initial = scope.current;
      setConfirm(undefined);
      setNative(undefined);
      setInspecting(true);
      const controller = new AbortController();
      nativeRequest.current = controller;
      try {
        const value = await evaluationRequest<EvaluationDescriptionPreview>({}, controller.signal, {
          action: 'preview-descriptions', batchId: selected.batchId, strategy,
        });
        if (!controller.signal.aborted && scope.current === initial && value.conditions.strategy === strategy) setNative(value);
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        nativeRequest.current = undefined;
        setInspecting(false);
      }
    });
  }

  function matchesTarget(saved: PendingCommand) {
    const { request } = saved;
    if (!('batchId' in request)) {
      return screen === 'model' && saved.datasetId === datasetId && saved.modelId === modelId;
    }
    if (!batch || batch.batchId !== request.batchId) return false;
    if (request.action === 'add-execution') return screen !== 'regrade' && saved.strategy === request.strategy;
    return screen === (request.action === 'regrade' ? 'regrade' : 'model') &&
      executionId === request.executionId && batch.conditions?.strategy === saved.strategy;
  }

  function submit(command: Command | PendingCommand) {
    if (!active || disabled || ('request' in command ? command !== pending || !matchesTarget(command) : !!pending)) return;
    void run(async () => {
      const initial = scope.current;
      const saved: PendingCommand = 'request' in command ? command : {
        request: { ...command, requestId: crypto.randomUUID() },
        ...('batchId' in command
          ? { strategy: command.action === 'add-execution' ? command.strategy : batch?.conditions?.strategy }
          : { datasetId, modelId }),
      };
      const submission = saved.request;
      function clear() {
        setPending(undefined);
        try { sessionStorage.removeItem(savedCommand); } catch { /* The in-memory request ID still works. */ }
      }
      setPending(saved);
      try { sessionStorage.setItem(savedCommand, JSON.stringify(saved)); } catch { /* Storage can be disabled. */ }
      try {
        const receipt = await evaluationRequest<EvaluationJob>({}, undefined, submission);
        clear();
        if (scope.current !== initial) return;
        setConfirm(undefined);
        setNative(undefined);
        if (receipt.action === 'create') setPreview(undefined);
        if (receipt.action === 'sample-confirm') {
          setSamplePreview(undefined);
          setSamplingRevision((value) => value + 1);
        }
        if (receipt.action === 'regrade' && receipt.executionId) setRegradeSelection({ executionId: receipt.executionId, jobId: receipt.jobId });
        onAccepted(receipt.batchId, receipt.executionId);
      } catch (failure) {
        if (failure instanceof EvaluationError && failure.status !== 401 && failure.status < 500) {
          clear();
          if (submission.action === 'add-execution') setNative(undefined);
          if (submission.action === 'create') setPreview(undefined);
          if (submission.action === 'sample-confirm') {
            setSamplePreview(undefined);
            setSamplingRevision((value) => value + 1);
          }
          if ('batchId' in submission && failure.status === 409 && initial === scope.current) onAccepted(submission.batchId, executionId);
        }
        if (initial === scope.current || (failure instanceof EvaluationError && failure.status === 401)) throw failure;
      }
    });
  }

  function issue(action: 'start' | 'pause' | 'resume') {
    if (batch?.revision !== undefined) submit({ action, batchId: batch.batchId, executionId, expectedRevision: batch.revision });
  }

  function saveBatchSize(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      if (!Number.isSafeInteger(batchSize) || batchSize <= 0) throw new EvaluationError(400, '每批题数应为正整数。');
      await evaluationRequest<{ batchSize: number }>({}, undefined, { action: 'set-batch-size', datasetId, modelId, batchSize });
      setBatchSizeDraft(undefined);
      setSamplePreview(undefined);
      setSamplingRevision((value) => value + 1);
    });
  }

  function sample() {
    void run(async () => {
      setSamplePreview(undefined);
      try {
        setSamplePreview(await evaluationRequest<EvaluationSamplePreview>({}, undefined, { action: 'sample-preview', datasetId, modelId }));
      } catch (failure) {
        if (failure instanceof EvaluationError && failure.status === 409) setSamplingRevision((value) => value + 1);
        throw failure;
      }
    });
  }

  const locked = disabled || busy || !!pending;
  const previewStrategy = native?.conditions.strategy;
  const actions = batch?.availability === 'available' ? batch.actions ?? [] : [];
  const pairLocked = locked || !options?.available || !configuredPair;
  const sampleLocked = pairLocked || !sampling || batchSizeChanged || preparing;
  const historicalRounds = sampling?.rounds.filter(({ roundId }) => roundId !== currentRound?.roundId) ?? [];
  return <section className="sw-index sw-eval-controls" aria-label="评测操作">
    <div className="sw-eval-action-bar">
      <div className="sw-eval-actions" role="group" aria-label="评测操作入口">
        {(Object.keys(screens) as EvaluationScreen[]).map((mode) => <Button key={mode} size="sm" type="button"
          aria-pressed={screen === mode} variant={screen === mode ? undefined : 'outline'} onClick={() => onScreenChange(mode)}>
          {screens[mode]}
        </Button>)}
      </div>
      {canAdd && batch && screen !== 'regrade' && !executionIssue && batch.controlState !== 'preparing' &&
        <div className="sw-eval-actions" role="group" aria-label="选择答题策略">
          {availableStrategies.map(id => <Button key={id} size="sm" variant="outline" disabled={locked}
            onClick={() => {
              if (needsDescriptions(id)) previewNative(batch, id);
              else { setNative(undefined); setConfirm(id); }
            }}>{inspecting && needsDescriptions(id) ? '正在核验原生说明…' : '策略 ' + id + ' · ' + strategies[id].action}</Button>)}
        </div>}
      {!hasExecutions && batch?.controlState && <p className="sw-eval-control-state" role="status">
        {batch.conditions?.strategy && <>策略 {batch.conditions.strategy} · </>}
        <strong>{states[batch.controlState]}</strong>
        {batch.activeQuestionId !== undefined && <> · 题目 #{batch.activeQuestionId}</>}
        {batch.controlState === 'preparing' && <> · {batch.planned} 题</>}
      </p>}
    </div>
    {!hasExecutions && batch?.controlState === 'frozen' && <p>尚无策略执行。{screen === 'regrade' ? '请先运行策略并保存预测。' : '选择策略并确认创建，单独启动后才会答题。'}</p>}
    {executionIssue && screen !== 'regrade' && <small className="sw-field-description">暂不能新增执行。{executionIssue}</small>}
    {previewStrategy && needsDescriptions(previewStrategy) && availableStrategies.includes(previewStrategy) &&
      native && batch && !executionIssue && screen !== 'regrade' && <section className="sw-eval-confirm" aria-label={previewStrategy + ' 执行预检'}>
      <DescriptionPreview value={native} current={previewSource ?? batch.conditions} />
      <div className="sw-eval-actions">
        <Button size="sm" disabled={locked || !native.coverage.columns[0]} onClick={() =>
          submit({ action: 'add-execution', strategy: previewStrategy, batchId: batch.batchId, previewId: native.previewId })}>确认创建 {previewStrategy}</Button>
        <Button size="sm" variant="outline" disabled={locked} onClick={() => setNative(undefined)}>取消</Button>
      </div>
    </section>}
    {isStrategy(confirm) && !needsDescriptions(confirm) && availableStrategies.includes(confirm) && batch && !executionIssue && <div className="sw-eval-confirm">
      <p>策略 {confirm} 使用{strategies[confirm].name}，复用本批 {batch.planned} 道题和 11 个候选库快照。创建后需单独启动。</p>
      <div className="sw-eval-actions">
        <Button size="sm" disabled={locked} onClick={() => submit({ action: 'add-execution', strategy: confirm, batchId: batch.batchId })}>确认创建 {confirm}</Button>
        <Button size="sm" variant="outline" onClick={() => setConfirm(undefined)}>取消</Button>
      </div>
    </div>}
    {control.job?.message && <p className="sw-error" role="alert">{control.job.message}</p>}
    {(error || control.error) && <p className="sw-error" role="alert">{error ?? control.error}</p>}
    {pending && <div className="sw-eval-actions" role="group" aria-label="待确认的评测操作">
      <small>宿主回执待确认。{retryTarget(pending)}</small>
      {!matchesTarget(pending) && <small>请在「{pending.request.action === 'regrade' ? '离线重评' : '运行模型'}」中选回上述对象后重试。</small>}
      <Button type="button" variant="outline" size="sm" disabled={!active || busy || disabled || !matchesTarget(pending)}
        onClick={() => submit(pending)}>重试上次提交</Button>
    </div>}
    {screen === 'model' && <>
      {batch && <div className="sw-eval-run-panel">
        <p><strong>{batch.modelLabel}</strong> · {batch.planned} 题</p>
        {roundQuery?.error && <p className="sw-error" role="alert">{roundQuery.error}</p>}
        {selectedRound && <RoundProgress round={selectedRound} times={times} historical selectedBatch={batch.batchId}
          onPlan={onPlan} onSelect={onAccepted} disabled={locked} />}
        <div className="sw-eval-actions">
          {actions.includes('start') && <Button size="sm" disabled={locked || !!native} onClick={() => setConfirm('start')}>启动模型答题</Button>}
          {actions.includes('pause') && <Button size="sm" disabled={locked} onClick={() => issue('pause')}>暂停</Button>}
          {actions.includes('resume') && batch.controlState === 'prepare_failed' &&
            <Button size="sm" disabled={locked} onClick={() => issue('resume')}>重新准备批次</Button>}
          {actions.includes('resume') && batch.controlState !== 'prepare_failed' && <Button size="sm" disabled={locked || !!native} onClick={() => setConfirm('resume')}>继续运行</Button>}
        </div>
        {confirm && !isStrategy(confirm) && actions.includes(confirm) && <div className="sw-eval-confirm">
          <p>{confirm === 'start' ? '启动后，宿主将使用所选模型答题，页面关闭后仍会继续。' :
            '继续会处理尚未完成的题目。中断前已发送请求且未保存预测的题目，可能再次请求模型。'}</p>
          <div className="sw-eval-actions">
            <Button size="sm" disabled={locked} onClick={() => issue(confirm)}>确认{confirm === 'start' ? '启动' : '继续'}</Button>
            <Button size="sm" variant="outline" onClick={() => setConfirm(undefined)}>取消</Button>
          </div>
        </div>}
      </div>}
      {optionsError && <p className="sw-error" role="alert">{optionsError}</p>}
      {!options && !optionsError && <p role="status">正在读取评测配置…</p>}
      {options && (!options.datasets.length || !options.models.length) && <p>请在「评测设置」中登记数据集和模型。</p>}
      {options && !options.available && <p role="status">评测后台暂不可用。</p>}
      {options && !!options.datasets.length && !!options.models.length && <>
        <div className="sw-eval-options">
          <label className="sw-field">数据集<select aria-label="数据集"
            value={datasetSelected ? datasetId : ''}
            disabled={busy} onChange={(event) => setDataset(event.target.value)}>
            <option value="">选择数据集</option>
            {options.datasets.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          <label className="sw-field">模型<select aria-label="模型"
            value={modelSelected ? modelId : ''}
            disabled={busy} onChange={(event) => setModel(event.target.value)}>
            <option value="">选择模型</option>
            {options.models.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select></label>
        </div>
        <section className="sw-eval-create" aria-label="按轮次抽样">
          <h3>按轮次抽样</h3>
          {!configuredPair && <p>选择数据集和模型以查看轮次并生成批次。</p>}
          {samplingAvailable && !samplingQuery && <p role="status">正在读取抽样设置和轮次…</p>}
          {samplingQuery?.error && <p className="sw-error" role="alert">{samplingQuery.error}</p>}
          {sampling && <>
            <form className="sw-eval-batch-size" onSubmit={saveBatchSize}>
              <label className="sw-field">每批题数
                <input type="number" min={1} step={1} required value={batchSizeInput} disabled={locked}
                  onChange={(event) => { setBatchSizeDraft(event.target.value); setSamplePreview(undefined); }} />
              </label>
              <Button size="sm" type="submit" variant="outline" disabled={pairLocked || !batchSizeChanged}>保存每批题数</Button>
              <small className="sw-field-description">设置在下一批创建时生效。</small>
            </form>
            {currentRound ? <RoundProgress round={currentRound} times={times} selectedBatch={batch?.batchId}
              onPlan={onPlan} onSelect={onAccepted} disabled={locked} /> : <p>当前输入尚未开始抽样轮次。</p>}
            <div className="sw-eval-actions">
              <Button size="sm" type="button" variant="outline" disabled={sampleLocked} onClick={sample}>预检下一批</Button>
              {preparing && <small className="sw-field-description">最近批次冻结后可预检下一批。</small>}
            </div>
            {samplePreview && <div className="sw-eval-confirm">
              <p role="status">预计抽样 {samplePreview.planned} 题 · 本轮可分配 {samplePreview.available} 题</p>
              <p>{samplePreview.startsRound ? '确认后将开启新一轮。' : '将生成当前轮次的下一批。'}只冻结题单和快照，不启动模型。</p>
              <div className="sw-eval-actions">
                <Button size="sm" type="button" disabled={sampleLocked}
                  onClick={() => submit({ action: 'sample-confirm', previewId: samplePreview.previewId })}>确认生成批次</Button>
                <Button size="sm" type="button" variant="outline" onClick={() => setSamplePreview(undefined)}>取消</Button>
              </div>
            </div>}
            {!!historicalRounds.length && <label className="sw-field">轮次记录
              <select value={historyRound?.roundId ?? ''} onChange={(event) => setHistoryRoundId(event.target.value)}>
                <option value="">选择历史轮次</option>
                {historicalRounds.map(({ roundId, assigned, total }) =>
                  <option key={roundId} value={roundId}>{roundLabel(roundId)} · 已分配 {assigned} / {total} 题{times.get(roundId)}</option>)}
              </select>
            </label>}
            {historyRound && <RoundProgress round={historyRound} times={times} historical selectedBatch={batch?.batchId}
              onPlan={onPlan} onSelect={onAccepted} disabled={locked} />}
          </>}
        </section>
        <form className="sw-eval-create" onSubmit={preflight}>
          <h3>新建固定批次</h3>
          <label className="sw-field">题号<textarea aria-label="题号" value={ids} disabled={busy} required rows={2}
            placeholder="37, 1" onChange={(event) => { setIds(event.target.value); setPreview(undefined); }} /></label>
          <div className="sw-eval-actions">
            <Button size="sm" type="submit" variant="outline" disabled={pairLocked}>预检</Button>
            {preview && <>
              <p role="status">{preview.planned} 题 · {preview.candidateDatabases} 个候选库</p>
              <Button size="sm" type="button" disabled={pairLocked}
                onClick={() => submit({ action: 'create', previewId: preview.previewId })}>创建批次</Button>
            </>}
          </div>
        </form>
      </>}
    </>}
    {screen === 'regrade' && batch && executionId && <div className="sw-eval-regrade">
      <p>已保存预测 {predictions} / {report?.rows.length ?? batch.planned ?? 0} 题。重评使用原批次快照。</p>
      <div className="sw-eval-actions">
        <Button size="sm" disabled={locked || !batch || !report?.batch.actions?.includes('regrade') ||
          regrades.some(({ state }) => activeJob(state)) || !!(offline.job && activeJob(offline.job.state))}
          onClick={() => batch && submit({ action: 'regrade', batchId: batch.batchId, executionId })}>发起离线重评</Button>

        {!!regrades.length && <label className="sw-field">重评记录<select value={regradeId}
          onChange={(event) => batch && setRegradeSelection({ executionId, jobId: event.target.value })}>
          {regrades.map(({ jobId, state }) => <option key={jobId} value={jobId}>重评 {shortId(jobId)} · {jobStates[state]}</option>)}
        </select></label>}
      </div>
      {offline.job && <p role="status">重评{jobStates[offline.job.state]}{offline.job.message && ' · ' + offline.job.message}</p>}
      {offline.error && <p role="alert" className="sw-error">{offline.error}</p>}
      {!regrades.length && <p>暂无已发布的重评结果。</p>}
      {regraded?.error && <p role="alert" className="sw-error">{regraded.error}</p>}
      {regraded?.value && <RegradeReport report={regraded.value} />}
    </div>}
  </section>;
}
