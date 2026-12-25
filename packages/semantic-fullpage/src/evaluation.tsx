import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useSelection } from '../../semantic-plugin/src/browser-state.ts';
import { datasetLabels, type DatasetId, type EvaluationAllocations, type EvaluationBatch, type EvaluationBatches, type EvaluationComparison, type EvaluationOverview, type EvaluationExecutions, type EvaluationEvidence, type EvaluationQuestion,
  type EvaluationReport, type EvaluationResult, type EvaluationResultRegrade, type EvaluationResultReport, type EvaluationResults, type EvaluationRoundOverview,
  type EvaluationRow } from '../../semantic-plugin/src/evaluation-api.ts';
import { activeJob, EvaluationControls, EvaluationError, evaluationRequest as request, pollWhileVisible,
  type EvaluationScreen } from './evaluation-controls.tsx';
import { defaultPair, isStrategy, strategyIds, type ComparisonPair } from '../../semantic-eval/src/strategies.ts';
import { reportTotals } from '../../semantic-eval/src/report-comparison.ts';
import { BatchOverview, Comparison, Cost, ExecutionSelect, PairJudgment, Pairs } from './evaluation-comparison.tsx';
import { analyze, batchSegment, groupAnalysis, inMaintenanceGroup, inPairFilter, maintenanceText, type GroupSelection, type Segment } from './evaluation-groups.ts';
import { batchStrategies, roundStrategies, type Drill } from './evaluation-strategies.ts';
import { RoundOverview } from './evaluation-round.tsx';
import { batchLabel, requestId, roundLabel, roundTimes, scopeId, shortId, timeLabel } from './evaluation-identity.ts';
import { RoundPlanner } from './evaluation-plan.tsx';
import { revoked, unavailableSources, verifiedEntries, verifiedRound, type Revocations } from './evaluation-sources.ts';
import { Conditions } from './evaluation-descriptions.tsx';
import { EvaluationSettingsPane } from './evaluation-settings.tsx';
import { AccuracyMetrics, AllocationReport, MaintenanceFilter, RegradeReport, roundSource } from './evaluation-report.tsx';

const pollMs = 5_000;
const runningPollMs = 2_000;
const batchesParams = { view: 'batches' };
const resultsParams = { view: 'results' };
const missing = '未取得';
const verdicts = { correct: '正确', incorrect: '错误', ungraded: '未判定' };
const states = { pending: '待答题', awaiting_score: '待评分', infrastructure_failure: '基础设施失败', graded: '已判定' };
const attemptStates = { scored: '已发布评分', interrupted: '执行中断', host_error: '宿主故障', model_error: '模型故障' };
const stages: Record<string, string> = { answer: '答题', score: '评分', prediction: '预测 SQL', reference: '参考 SQL', infrastructure: '基础设施' };
const count = (value?: number) => value?.toLocaleString('zh-CN') ?? missing;
const elapsed = (value?: number) => value === undefined ? missing : (value / 1000).toFixed(2) + ' 秒';
const date = (value?: string) => value ? new Date(value).toLocaleString('zh-CN') : missing;

function batchOptionLabel(batch: EvaluationBatch) {
  return [batchLabel(batch), timeLabel(batch.createdAt), batch.label].filter(Boolean).join(' · ');
}

const unauthorized = (error: unknown) => error instanceof EvaluationError && [401, 403].includes(error.status);
const unavailable = (error: unknown) => error instanceof EvaluationError && [404, 422].includes(error.status);
const message = (error: unknown) => error instanceof EvaluationError ? error.message : '暂时无法读取评测，请重试。';
const running = ({ controlState }: EvaluationBatch) =>
  !!controlState && ['preparing', 'queued', 'running', 'pause_requested'].includes(controlState);
const batchActive = (batch: EvaluationBatch) => running(batch) || batch.hasActiveExecution;
// Only a new admission wakes a settled report. A later list confirming that
// the same execution has stopped must not duplicate the report's final read.
const batchKey = (batch: EvaluationBatches['batches'][number]) => [batch.batchId, batch.controlState, batch.executionJobs].join('/');
const activeEntries = (overview: Pick<EvaluationOverview, 'entries'>) => overview.entries.some(({ batch }) => running(batch));
const executionInterval = (value: EvaluationExecutions) => value.executions.some(running) ? runningPollMs : undefined;
const roundInterval = (round: EvaluationRoundOverview) =>
  round.batches.some(batch => batchActive(batch.parent) || activeEntries(batch)) ||
  round.plans?.some(plan => plan.items.some(activeJob)) ? runningPollMs : undefined;

type Access = { generation: number; error?: string };

function useEvaluationAccess() {
  const [state, setState] = useState<Access>({ generation: 0 });
  const [losses, setLosses] = useState<Revocations>(() => new Map());
  const observation = useRef<{ number: number; id?: string }>({ number: 0 });
  const advance = useCallback(() => {
    observation.current = { number: observation.current.number + 1, id: requestId() };
    return observation.current.number;
  }, []);
  const revoke = useCallback((ids: string[]) => {
    if (!ids.length) return;
    const number = advance();
    setLosses(previous => {
      const next = new Map(previous);
      for (const id of ids) next.set(id, number);
      return next;
    });
  }, [advance]);
  const latest = useRef(state);
  const update = useCallback((next: Access) => {
    latest.current = next;
    setState(next);
  }, []);
  const deny = useCallback((error: string) => {
    const access = latest.current;
    if (access.error) return;
    advance();
    setLosses(new Map());
    update({ generation: access.generation + 1, error });
  }, [advance, update]);
  return { state, latest, update, deny, losses, revoke, advance, observation };
}

function useEvaluationRead<Value>(params: Record<string, string> | undefined, active: boolean, revision: number,
  interval: number | undefined | ((value: Value) => number | undefined),
  { state, latest, update, deny, observation, revoke }: ReturnType<typeof useEvaluationAccess>,
  retainOnError = false, activity?: string) {
  const [result, setResult] = useState<{ params: typeof params; generation: number; observed: number; value?: Value;
    error?: string; unavailable?: boolean }>();
  useEffect(() => {
    if (!active || !params) return;
    const isList = params === batchesParams;
    return pollWhileVisible(async signal => {
      const access = latest.current;
      if (access.error && !isList) return;
      const issued = observation.current;
      try {
        const value = await request<Value>(params, signal, undefined, undefined, issued.id);
        if (signal.aborted || access !== latest.current) return isList ? pollMs : undefined;
        if (isList && access.error) update({ generation: access.generation });
        revoke(unavailableSources(params.view, value));
        setResult({ params, generation: access.generation, observed: issued.number, value });
        return typeof interval === 'function' ? interval(value) : interval;
      } catch (error) {
        if (signal.aborted || access !== latest.current) return isList ? pollMs : undefined;
        if (unauthorized(error)) {
          deny(message(error));
          return isList ? pollMs : undefined;
        }
        if (unavailable(error) && (params.batchId || params.view === 'round-overview')) {
          const parentFailed = error instanceof EvaluationError && error.code === 'frozen_batch_unavailable';
          revoke([parentFailed ? params.batchId : params.executionId ?? params.batchId ?? params.resultId]);
        }
        const retain = (isList || retainOnError) && !unavailable(error);
        setResult((previous) => ({
          params, generation: access.generation, error: message(error), unavailable: unavailable(error),
          observed: previous?.observed ?? issued.number,
          value: retain && previous?.params === params && previous.generation === access.generation
            ? previous.value : undefined,
        }));
        if (isList || !unavailable(error)) return pollMs;
      }
    });
  }, [active, activity, deny, interval, latest, observation, params, retainOnError, revision, revoke, update]);
  return result?.params === params && result?.generation === state.generation && !state.error ? result : undefined;
}

function useQuestion(batchId: string | undefined, id: number | undefined, execution: EvaluationBatch | undefined,
  active: boolean, revision: number, access: ReturnType<typeof useEvaluationAccess>) {
  const executionId = execution?.executionId;
  const params = useMemo(() => batchId && id !== undefined && executionId ?
    { view: 'question', batchId, questionId: String(id), executionId } : undefined, [batchId, id, executionId]);
  return useEvaluationRead<EvaluationQuestion>(params, active, revision,
    execution && running(execution) ? runningPollMs : undefined, access, true, execution?.latestJobId);
}

const filters = {
  target: { label: '目标库', value: (row: EvaluationRow) => row.targetDb, text: (row: EvaluationRow) => row.targetDb },
  split: { label: '原始划分', value: (row: EvaluationRow) => row.origin?.split ?? '', text: (row: EvaluationRow) => row.origin?.split ?? '' },
  difficulty: { label: '难度', value: (row: EvaluationRow) => row.difficulty, text: (row: EvaluationRow) => row.difficulty },
  verdict: { label: '判定', value: (row: EvaluationRow) => row.verdict ?? 'ungraded',
    text: (row: EvaluationRow) => verdicts[row.verdict ?? 'ungraded'] },
  reason: { label: '失败原因', value: (row: EvaluationRow) => row.ex === 0 || row.state === 'infrastructure_failure' ? row.reason.key : '',
    text: (row: EvaluationRow) => row.reason.label },
};
type Filter = keyof typeof filters;
const filterKeys = Object.keys(filters) as Filter[];
const emptyFilters = { target: '', split: '', difficulty: '', verdict: '', reason: '' };
type ReportNavigation = {
  pair: ComparisonPair; drill: Drill; criteria: typeof emptyFilters; pairFilter: string; group: GroupSelection;
  basis: EvaluationComparison['basis']; expanded?: number;
};
const initialNavigation: ReportNavigation = {
  pair: defaultPair, drill: 'overview', criteria: emptyFilters, pairFilter: '', group: { dimension: '' }, basis: 'current',
};
type RoundReturn = { id: string; navigation: ReportNavigation };

function matchesFilters(row: EvaluationRow, criteria: typeof emptyFilters) {
  return filterKeys.every(key => !criteria[key] || filters[key].value(row) === criteria[key]);
}

type ReplayAction = (sessionId: string) => void;

export function EvaluationPane({ dataset, active, renderReplay }: {
  dataset: DatasetId;
  active: boolean; renderReplay: (sessionId: string, onClose: () => void) => ReactNode;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [screen, setScreen] = useState<EvaluationScreen>('report');
  const [scopeBatchId, selectScopeBatch] = useState('');
  const [runBatchId, selectRunBatch] = useSelection('evaluation-batch');
  const batchId = screen === 'model' ? runBatchId : scopeBatchId;
  const [executionKey, saveExecution] = useSelection('evaluation-execution');
  const savedId = executionKey.startsWith(batchId + '/') ? executionKey.slice(batchId.length + 1) : '';
  const [resultKey, selectResult] = useState('');
  const [roundKey, selectRound] = useSelection('evaluation-round');
  const [planRound, setPlanRound] = useState('');
  const [failedScopes, setFailedScopes] = useState<string[]>([]);
  const [back, setBack] = useState<RoundReturn>();
  const [navigation, setNavigation] = useState(initialNavigation);
  const { pair, drill, group, pairFilter, basis, criteria, expanded } = navigation;
  const [replaySession, setReplaySession] = useState<string>();
  // Preserve only navigation, never report or evidence payloads, across a
  // round trip to controls. Re-read the matching scope under current access.
  const returnView = useRef<{ id: string; batchId: string; generation: number; observed: number; sources: (string | undefined)[];
    back?: RoundReturn; navigation: ReportNavigation }>();
  const [revision, setRevision] = useState(0);
  const [detailRevision, setDetailRevision] = useState(0);
  const readActive = active && !settingsOpen;
  const access = useEvaluationAccess();
  const refresh = () => { access.advance(); setRevision(value => value + 1); };
  const listInterval = useCallback((value: EvaluationBatches) =>
    value.batches.some(batch => batch.batchId === batchId && batchActive(batch))
      ? runningPollMs : pollMs, [batchId]);
  const list = useEvaluationRead<EvaluationBatches>(batchesParams, readActive, revision, listInterval, access);
  const batches = list?.value;
  const listError = access.state.error ?? list?.error;
  const parent = batches?.batches.find(batch => batch.batchId === batchId);
  const selectedId = parent?.batchId;
  const batchActivity = parent && batchKey(parent);
  // A fresh list can revoke a parent before the independent report request settles.
  // Dropping the params also prevents a cached report from reappearing on recovery.
  const parentUnavailable = parent?.availability === 'unavailable';
  const overviewId = !parentUnavailable && screen === 'report' ? selectedId : undefined;
  const controlId = !parentUnavailable && screen !== 'report' ? selectedId : undefined;
  const overviewParams = useMemo(() => overviewId ? { view: 'overview', batchId: overviewId } : undefined, [overviewId]);
  const overviewPoll = useCallback((value: EvaluationOverview) =>
    parent?.controlState === 'preparing' || activeEntries(value) ? runningPollMs : undefined, [parent?.controlState]);
  const overviewQuery = useEvaluationRead<EvaluationOverview>(overviewParams, readActive, revision, overviewPoll, access, true, batchActivity);
  const rejectedBatch = !!overviewQuery?.value && revoked(access.losses, overviewId, overviewQuery.observed);
  const overview = useMemo(() => {
    if (rejectedBatch || !overviewQuery?.value) return;
    const value = overviewQuery.value;
    return { ...value, entries: verifiedEntries(value.entries, access.losses, overviewQuery.observed) };
  }, [rejectedBatch, overviewQuery, access.losses]);
  const strategies = useMemo(() => overview && batchStrategies(overview, basis, pair), [overview, basis, pair]);
  const batchAnalysis = useMemo(() => {
    if (!parent || !strategies) return;
    const segment = batchSegment(parent, strategies, parent.controlState !== 'frozen');
    return analyze([segment], basis, pair);
  }, [parent, strategies, basis, pair]);
  const single = isStrategy(drill) ? strategies?.[drill] : undefined;
  const executionsParams = useMemo(() => controlId ? { view: 'executions', batchId: controlId } : undefined, [controlId]);
  const executionQuery = useEvaluationRead<EvaluationExecutions>(executionsParams, readActive, revision, executionInterval, access, true, batchActivity);
  const executions = executionQuery?.value?.executions ?? [];
  const executionId = savedId || executions.find(e => e.controlState !== 'prepare_failed')?.executionId || executions.at(-1)?.executionId;
  const selected = executions.find(e => e.executionId === executionId) ?? (!executionId ? parent : undefined);
  const selectedExecutionId = selected?.controlState !== 'preparing' && selected?.controlState !== 'prepare_failed'
    ? selected?.executionId : undefined;
  const batchParams = useMemo(() => controlId && selectedExecutionId ?
    { view: 'report', batchId: controlId, executionId: selectedExecutionId } : undefined, [controlId, selectedExecutionId]);
  const selectedStrategy = selected?.conditions?.strategy;
  const regrades = screen === 'regrade' && selectedStrategy ? parent?.regradeCounts[selectedStrategy] : undefined;
  const reportInterval = useCallback(({ batch }: EvaluationReport) =>
    running(batch) || (screen === 'regrade' && batch.regrades?.some(activeJob)) ? runningPollMs : undefined, [screen]);
  const batchQuery = useEvaluationRead<EvaluationReport>(batchParams, readActive, revision, reportInterval, access, true,
    [selected?.latestJobId, regrades?.started].join('/'));
  const rejectedControls = !!executionQuery?.unavailable ||
    revoked(access.losses, controlId, executionQuery?.value ? executionQuery.observed : 0);
  const reportObserved = batchQuery?.value ? batchQuery.observed : 0;
  const rejectedReport = !!batchQuery?.unavailable || !!selectedExecutionId &&
    (revoked(access.losses, controlId, reportObserved) || revoked(access.losses, selectedExecutionId, reportObserved));
  const report = rejectedReport ? undefined : batchQuery?.value;
  const reportError = parentUnavailable || rejectedBatch || rejectedControls ? '无法核验所属批次的冻结题单，请恢复原题单后刷新。' :
    batchQuery?.error ?? overviewQuery?.error ?? (rejectedReport ? '无法核验该执行，请恢复记录后刷新。' : undefined);
  const options = overview ?? executionQuery?.value;
  const roundScope = screen !== 'model' && !batchId && !!batches?.configured;
  const catalog = useEvaluationRead<EvaluationResults>(roundScope ? resultsParams : undefined, readActive, revision,
    batches?.batches.some(batchActive) ? pollMs : undefined, access, true,
    roundScope ? batches?.batches.map(batch => [batchKey(batch), batch.hasActiveExecution, batch.availability].join('/')).join() : undefined);
  const completed = catalog?.value?.completed ?? [];
  const choices = [...completed, ...(catalog?.value?.inProgress ?? [])];
  const resultValue = (result: EvaluationResult) => result.resultId + '/' + (result.strategy ?? '');
  const times = useMemo(() => roundTimes(batches?.batches ?? []), [batches]);
  const scopes = catalog?.value?.rounds ?? [];
  const defaultScope = scopes.find(item => item.completedAt && !failedScopes.includes(item.resultId)) ??
    scopes.find(item => !item.unavailable && !failedScopes.includes(item.resultId)) ?? scopes[0];
  const scope = roundKey ? scopes.find(item => item.resultId === roundKey) : defaultScope;
  const inScope = choices.filter(item => scopeId(item) === scope?.resultId);
  const roundId = roundScope && screen === 'report' ? scope?.resultId : undefined;
  const roundParams = useMemo(() => roundId ? { view: 'round-overview', resultId: roundId } : undefined, [roundId]);
  const roundActivity = roundId && batches && [
    ...batches.batches.filter(batch => (batch.roundId ?? batch.batchId) === roundId).map(batchKey),
    ...inScope.flatMap(item => item.unavailableSource?.startsWith('exec-') ? [item.unavailableSource] : []).sort(),
  ].join();
  const roundReport = useEvaluationRead<EvaluationRoundOverview>(roundParams, readActive, revision, roundInterval, access, true, roundActivity);
  const whole = useMemo(() => roundReport?.value && verifiedRound(roundReport.value, batches, access.losses,
    roundReport.observed), [roundReport, batches, access.losses]);
  const data = useMemo(() => whole && roundStrategies(whole, basis, pair), [whole, basis, pair]);
  const hasFault = strategyIds.some(id => data?.[id].unavailable);
  const hasComplete = data && strategyIds.some(id => data[id].summary.graded === data[id].summary.planned);
  // The catalog can cache a completion date. Only a fresh overview can uncover
  // a score removed since then. Never redirect an explicitly chosen scope.
  useEffect(() => {
    // Once the directory has withdrawn the invalid time, its next verified
    // completion may be selected again after the original records return.
    const outstanding = failedScopes.filter(id => scopes.some(item => item.resultId === id && item.completedAt));
    if (outstanding.length !== failedScopes.length) {
      setFailedScopes(outstanding);
      return;
    }
    if (roundKey || !scope?.completedAt || failedScopes.includes(scope.resultId)) return;
    if (hasFault && !hasComplete &&
        scopes.some(other => other.resultId !== scope.resultId && other.completedAt && !failedScopes.includes(other.resultId))) {
      setFailedScopes([...failedScopes, scope.resultId]);
    }
  }, [hasComplete, hasFault, failedScopes, roundKey, scope, scopes]);

  function roundStatus(item: typeof scopes[number]) {
    const selected = item.resultId === whole?.resultId;
    const failed = failedScopes.includes(item.resultId);
    const complete = selected ? hasComplete : item.completedAt && !failed;
    const unavailable = selected ? hasFault : item.unavailable || failed;
    const time = complete && item.completedAt ? date(item.completedAt) + ' ' : '';
    return (complete ? ' · ' + time + '有完整成绩' : unavailable ? '' : ' · 进行中') + (unavailable ? ' · 有不可用来源' : '');
  }
  const round = resultKey ? choices.find(item => resultValue(item) === resultKey) :
    inScope.find(item => !item.unavailable) ?? inScope[0] ?? completed.find(item => !item.unavailable) ??
    catalog?.value?.current ?? completed[0];
  const source = roundScope && screen === 'regrade' ? round : undefined;
  const sourceBatches = new Set(source?.batchIds);
  const sources = source ? batches?.batches.filter(batch => sourceBatches.has(batch.batchId)) ?? [] : [];
  const sourceUnavailable = sourceBatches.size !== sources.length || sources.some(batch => batch.availability === 'unavailable');
  const sourceId = !source?.unavailable && !sourceUnavailable ? source?.resultId : undefined;
  const strategy = round?.strategy;
  const regradeParams = useMemo(() => sourceId ?
    { view: 'result-regrade', resultId: sourceId, ...(strategy && { strategy }) } : undefined, [sourceId, strategy]);
  const sourceJobs = strategy ? sources.flatMap(batch => batch.regradeCounts[strategy] ?? []) : [];
  const regradeReport = useEvaluationRead<EvaluationResultRegrade | EvaluationAllocations>(regradeParams, readActive, revision,
    sourceJobs.some(job => job.started > job.settled) ? pollMs : undefined, access, true,
    strategy ? sourceJobs.map(job => job.settled).join() : sources.map(batchKey).join());
  const roundGrades = data && isStrategy(drill) && data[drill].rows.length ? data[drill] : undefined;
  const visibleReport = screen === 'regrade' ? undefined : screen === 'model' ? report : !batchId ? roundGrades :
    single?.report && overview ? { ...single.report, batch: single.batch, observedAt: overview.observedAt } : undefined;
  const membership = screen === 'report' && group.dimension === 'maintenance' ? group.key ?? '' : '';
  const expandedRow = visibleReport?.rows.find(row => row.questionId === expanded &&
    inMaintenanceGroup(row, membership) && matchesFilters(row, criteria));
  const analysis = data ?? batchAnalysis;
  const groups = useMemo(() => analysis ? groupAnalysis(analysis, group.dimension) : [], [analysis, group.dimension]);
  const current = group.key && analysis ? groups.find(item => item.key === group.key) ?? analyze([], basis, pair) : analysis;
  const activePair = drill === 'pairs' && expanded !== undefined ? current?.segments.find(segment =>
    segment.rows.some(row => row.questionId === expanded && inPairFilter(row, pairFilter, pair))) : undefined;
  const roundRow = expandedRow && roundGrades?.rows.find(row => row.questionId === expanded);
  const detailBatch = activePair?.batchId ?? (expandedRow && (batchId || roundRow?.batchId));
  const detailExecution = activePair ? activePair.leftBatch : single?.batch ?? report?.batch ??
    (roundRow && data?.batches.find(batch => batch.parent.batchId === detailBatch)?.entries
      .find(entry => entry.batch.executionId === roundRow.executionId)?.batch);
  const otherExecution = activePair?.rightBatch;
  const lostSource = parentUnavailable || rejectedBatch || overviewQuery?.unavailable || roundReport?.unavailable;
  useEffect(() => {
    if (expanded === undefined) return;
    const missingStrategy = isStrategy(drill) && (lostSource || single?.batch.availability === 'unavailable' || data?.[drill].unavailable);
    if ((drill === 'pairs' && (current || lostSource) && !activePair) ||
        (membership && (visibleReport || missingStrategy) && !expandedRow)) {
      setNavigation(previous => ({ ...previous, expanded: undefined }));
    }
  }, [drill, current, expanded, activePair, lostSource, membership, visibleReport, expandedRow, single, data]);
  const otherDetail = useQuestion(detailBatch, expanded, otherExecution, readActive, revision, access);
  const detailQuery = useQuestion(detailBatch, expanded, detailExecution, readActive, revision + detailRevision, access);
  const detail = detailQuery?.value;
  const replayAvailable = readActive && !!replaySession && [detail, otherDetail?.value].some(item =>
    item?.answer?.sessionId === replaySession || item?.attempts.some(({ evidence }) => evidence?.sessionId === replaySession));
  useEffect(() => {
    if (!replayAvailable) setReplaySession(undefined);
  }, [replayAvailable]);
  function updateNavigation(changes: Partial<ReportNavigation>) {
    setNavigation(previous => ({ ...previous, ...changes }));
  }

  function resetReportSelection() {
    setBack(undefined);
    setPlanRound('');
    setReplaySession(undefined);
    setNavigation(initialNavigation);
  }

  function selectExecution(id: string) {
    returnView.current = undefined;
    saveExecution(batchId + '/' + id);
    if (screen === 'model') selectScopeBatch(batchId);
    setReplaySession(undefined);
    updateNavigation({ expanded: undefined });
  }

  function openDrill(next: Drill) {
    const strategy = isStrategy(next) ? next : undefined;
    const choice = strategy && strategies?.[strategy];
    if (!batchId) {
      if (!roundId || !data) return;
      selectRound(roundId);
    }
    setReplaySession(undefined);
    if (batchId && strategy) {
      if (!choice?.batch.executionId) return;
      saveExecution(batchId + '/' + choice.batch.executionId);
    }
    const changes: Partial<ReportNavigation> = { drill: next };
    const rows = batchId ? choice?.report?.rows : strategy && data?.[strategy].rows;
    if (strategy && criteria.reason && !rows?.some(row => filters.reason.value(row) === criteria.reason)) {
      changes.criteria = { ...criteria, reason: '' };
    }
    if (next === 'overview') {
      changes.pairFilter = '';
      changes.group = { ...group, key: undefined };
    }
    updateNavigation(changes);
  }

  function enterBatch(id: string, next: Drill) {
    const target = data?.batches.find(b => b.parent.batchId === id);
    if (!roundId || !target) return;
    selectRound(roundId);
    setBack({ id: roundId, navigation });
    selectScopeBatch(id);
    setReplaySession(undefined);
    const execution = isStrategy(next) ? target[next]?.batch.executionId : undefined;
    saveExecution(execution ? id + '/' + execution : '');
    updateNavigation({ drill: next, expanded: expanded !== undefined && target.questionIds.includes(expanded) ? expanded : undefined,
      ...(next !== 'pairs' && { pairFilter: '', group: isStrategy(next) && group.dimension === 'maintenance' ? group : { dimension: '' } }) });
  }

  function returnToRound() {
    if (!back) return;
    selectScopeBatch('');
    selectRound(back.id);
    setNavigation(back.navigation);
    setReplaySession(undefined);
    setBack(undefined);
  }

  function selectGroup(next: GroupSelection, filter = '') {
    if (roundId) selectRound(roundId);
    if (next.metric !== group.metric && next.dimension === group.dimension) {
      updateNavigation({ group: next });
      return;
    }
    setReplaySession(undefined);
    updateNavigation({ group: next, pairFilter: filter, drill: next.key ? 'pairs' : 'overview',
      ...(next.dimension !== group.dimension && { expanded: undefined }) });
  }

  const pairPanel = current && <Pairs scope={current} groups={groups} selection={group} onSelect={selectGroup}
    onPair={next => {
      if (roundId) selectRound(roundId);
      setReplaySession(undefined);
      updateNavigation({ pair: next, drill: 'overview', group: { dimension: '' }, pairFilter: '', expanded: undefined });
    }}
    filter={pairFilter} drilling={drill === 'pairs'} onFilter={filter => {
      if (roundId) selectRound(roundId);
      setReplaySession(undefined);
      updateNavigation({ pairFilter: filter, drill: 'pairs' });
    }} onBasis={basis => { if (roundId) selectRound(roundId); updateNavigation({ basis }); }}>
    {strategies?.comparison && <Conditions a={strategies.comparison.leftBatch.conditions} b={strategies.comparison.rightBatch.conditions} />}
  </Pairs>;

  const expandQuestion = (expanded?: number) => updateNavigation({ expanded });

  function renderComparison(pair: Segment) {
    return <Comparison report={pair} basis={basis} filter={pairFilter} expanded={expanded} onExpand={expandQuestion}
      renderDetail={side => {
        const query = side === 'left' ? detailQuery : otherDetail;
        return <>
          {query?.error && <p className="sw-error" role="alert">{query.value && '上次详情已过时。'}{query.error}</p>}
          {query?.value && <Question detail={query.value} basis={basis} onReplay={setReplaySession} />}
          {!query && <p>正在读取详情…</p>}
        </>;
      }} />;
  }

  function chooseBatch(id: string) {
    returnView.current = undefined;
    if (!id && back && screen === 'report') return returnToRound();
    saveExecution('');
    if (screen === 'model') selectRunBatch(id);
    selectScopeBatch(id);
    resetReportSelection();
  }

  function changeScreen(next: EvaluationScreen) {
    if (next === screen) return;
    if (roundScope && next === 'regrade' && scope) {
      const target = isStrategy(drill) ? inScope.find(item => item.strategy === drill) :
        inScope.find(item => resultValue(item) === resultKey) ?? inScope.find(item => !item.unavailable) ?? inScope[0];
      // A full fixed selection may have only a partial execution. Its offline
      // records belong to that batch even before it has a completed source.
      if (!target && scope.resultId.startsWith('batch-')) {
        const execution = roundGrades?.rows[0]?.executionId;
        selectScopeBatch(scope.resultId);
        saveExecution(execution ? scope.resultId + '/' + execution : '');
      }
      selectResult(target ? resultValue(target) : '');
    }
    if (roundScope && screen === 'regrade' && next === 'report' && round && resultKey) selectRound(scopeId(round));
    if (next === 'model' && scopeBatchId) selectRunBatch(scopeBatchId);
    if (screen === 'report') {
      const id = batchId || roundId;
      returnView.current = id && (next === 'model' || back || pair !== defaultPair || group.dimension || drill === 'pairs' || basis !== 'current' ||
        expanded !== undefined || Object.values(criteria).some(Boolean))
        ? { id, batchId, generation: access.state.generation, observed: access.observation.current.number,
          sources: [detailBatch, detailExecution?.executionId, otherExecution?.executionId], back, navigation }
        : undefined;
    }
    // The run screen has its own persisted selection. Only explicit navigation
    // or a command changes the report scope while that screen is open.
    if (screen === 'model' && selectedId && !returnView.current) selectScopeBatch(selectedId);
    resetReportSelection();
    if (next === 'report') {
      const saved = returnView.current;
      returnView.current = undefined;
      const target = screen === 'model' ? saved?.id : batchId || (round && scopeId(round));
      const source = selected?.conditions?.strategy ?? round?.strategy;
      if (saved && !access.state.error && saved.generation === access.state.generation && saved.id === target &&
          (screen === 'model' || !isStrategy(saved.navigation.drill) || saved.navigation.drill === source)) {
        selectScopeBatch(saved.batchId);
        if (!saved.batchId && screen !== 'model') selectRound(saved.id);
        setBack(saved.back);
        const sourceRevoked = saved.sources.some(id => revoked(access.losses, id, saved.observed));
        setNavigation(sourceRevoked ? { ...saved.navigation, expanded: undefined } : saved.navigation);
      }
    }
    setScreen(next);
  }

  const roundQuery = screen === 'regrade' ? regradeReport : roundReport;
  const selectedRound = screen === 'regrade' ? round : scope;

  const title = datasetLabels[dataset] + ' 评测';
  return <section className="sw-page sw-evaluation" aria-label={title}>
    <header className="sw-page-title sw-eval-action-bar">
      <h2>{title}</h2>
      <Button size="sm" type="button" variant="outline" onClick={() => setSettingsOpen((open) => !open)}>
        {settingsOpen ? '返回评测' : '评测设置'}
      </Button>
    </header>
    {dataset === 'kaggledbqa' && <small className="sw-eval-dataset-note">
      test 和 fewshot 均独立答题，无示例和逐题提示。模型自主选库，按本项目 SQLite EX 判分，结果与官方分数不可直接比较。
    </small>}
    {settingsOpen && active && <EvaluationSettingsPane dataset={datasetLabels[dataset]} onAccessLost={access.deny} onSaved={() => {
      setSettingsRevision((value) => value + 1);
      refresh();
    }} onRun={() => { changeScreen('model'); setSettingsOpen(false); }} />}
    <div hidden={settingsOpen}>
    <div className="sw-index sw-eval-selector">
      <label className="sw-field">评测批次
        <select aria-label="评测批次" value={selectedId ?? ''} disabled={!batches?.batches.length}
          onChange={(event) => chooseBatch(event.target.value)}>
          <option value="">{screen === 'model' ? '选择批次' : '整轮'}</option>
          {batches?.batches.map((batch) => <option value={batch.batchId} key={batch.batchId}>
            {batchOptionLabel(batch)}{batch.availability === 'unavailable' ? '（不可用）' : ''}
          </option>)}
        </select>
      </label>
      {roundScope && screen === 'report' && (!!scopes.length || !!roundKey) && <label className="sw-field sw-eval-source">评测轮次
        <select aria-label="评测轮次" value={roundKey} onChange={event => {
          selectRound(event.target.value);
          selectResult('');
          setFailedScopes([]);
          resetReportSelection();
        }}>
          <option value="">自动选择{defaultScope && ' · ' + roundLabel(defaultScope.resultId)}</option>
          {roundKey && !scope && <option value={roundKey}>所选轮次暂不可用</option>}
          {scopes.map(item => <option key={item.resultId} value={item.resultId}>
            {roundLabel(item.resultId)} · {item.total} 题{times.get(item.resultId)} · {item.datasetLabel} · {item.modelLabel}
            {roundStatus(item)}
          </option>)}
        </select>
      </label>}
      {roundScope && screen === 'regrade' && (choices.length > 1 || !round && resultKey) && <label className="sw-field sw-eval-source">整轮报告来源
        <select aria-label="整轮报告来源" value={round ? resultValue(round) : ''} onChange={event => {
          returnView.current = undefined;
          selectResult(event.target.value);
          resetReportSelection();
        }}>
          {!round && <option value="" disabled>所选来源暂不可用</option>}
          {choices.map(item => <option key={resultValue(item)} value={resultValue(item)}>
            {roundSource(item)} · {roundLabel(scopeId(item))} · {item.total} 题{times.get(scopeId(item))} · {item.datasetLabel} · {item.modelLabel}
            {item.unavailable ? '（不可用）' : item.unstarted ? '' : item.completedAt ? '（已判完）' : '（进行中）'}
          </option>)}
        </select>
      </label>}
      <Button size="sm" type="button" variant="outline" onClick={() => { setFailedScopes([]); refresh(); }}>刷新评测</Button>
      {parent && !overviewId && <small className="sw-field-description">{batchLabel(parent)}{parent.createdAt && ' · 创建 ' + timeLabel(parent.createdAt)}</small>}
    </div>
    {screen === 'report' && back && batches && <nav className="sw-eval-actions" aria-label="所属整轮">
      <button type="button" className="sw-eval-filter" onClick={returnToRound}>返回整轮结果</button>
      <small>{roundLabel(back.id)}</small>
    </nav>}
    {executionQuery?.error && <p className="sw-error" role="alert">{executionQuery.error}</p>}
    {controlId && !!executions.length && <section className="sw-index sw-eval-executions" aria-label="批次执行">
      <ExecutionSelect label="评测执行" executions={executions} value={executionId ?? ''} onChange={selectExecution} />
      {selected?.executionId && <small>操作对象 · 策略 {selected.conditions?.strategy} · {selected.executionId}</small>}
    </section>}
    {active && batches?.configured && <EvaluationControls active={readActive} times={times}
      onPlan={id => {
        returnView.current = undefined;
        resetReportSelection();
        selectScopeBatch('');
        selectRound(id);
        setPlanRound(id);
        setScreen('report');
      }}
      batch={parentUnavailable || rejectedBatch || rejectedControls ? undefined : overviewId || rejectedReport ? parent : selected} report={report}
      disabled={parentUnavailable || rejectedBatch || rejectedControls || !!listError || !!executionQuery?.error || !!overviewQuery?.error}
      executionIssue={options?.issue} availableStrategies={options?.availableStrategies ?? []}
      previewSource={strategies?.[pair.left]?.batch.conditions} hasExecutions={!options || !!overview?.entries.length}
      screen={screen} onAccessLost={access.deny} onScreenChange={changeScreen} settingsRevision={settingsRevision} reportRevision={revision}
      onAccepted={(id, execution) => {
        if (screen === 'model') returnView.current = undefined;
        if (screen === 'model' || execution) {
          selectRunBatch(id);
          selectScopeBatch(id);
        }
        if (id !== batchId || execution !== executionId) {
          resetReportSelection();
          saveExecution(execution ? id + '/' + execution : '');
          if (execution) setScreen('model');
        }
        refresh();
      }} />}
    {!batches && !listError && <p className="sw-loading" role="status">正在读取评测批次…</p>}
    {listError && <p className="sw-error" role="alert">{(report || overview || whole) && '上次数据已过时。'}{listError}</p>}
    {batches && !batches.configured && <div className="sw-index sw-eval-empty">
      <h3>尚未配置评测</h3><p>打开「评测设置」核对受管 {datasetLabels[dataset]} 并选择模型。</p>
    </div>}
    {batches?.configured && !batches.batches.length && <div className="sw-index sw-eval-empty">
      <h3>暂无评测批次</h3><p>选择「运行模型」创建批次。</p>
    </div>}
    {roundScope && <>
      {(!catalog || ((roundId || sourceId) && !roundQuery)) && <p className="sw-loading" role="status">正在读取整轮报告…</p>}
      {catalog?.value && !selectedRound && !!batches?.batches.length &&
        <p className="sw-loading">{screen === 'report' && roundKey ? '所选轮次暂不可用，请刷新或选择其他轮次。' : '暂无可查看的整轮评测。'}</p>}
      {screen === 'regrade' && (round?.unavailable || sourceUnavailable) &&
        <p className="sw-error" role="alert">{round?.message ?? '整轮评测的批次记录不可用。'}</p>}
      {(catalog?.error || roundQuery?.error) && <p className="sw-error" role="alert">
        {roundQuery?.value && '上次数据已过时。'}{catalog?.error ?? roundQuery?.error}</p>}
      {whole && data && <RoundOverview round={whole} data={data} drill={drill} filter={pairFilter} membership={membership}
        planner={readActive && <RoundPlanner key={whole.resultId} round={whole} data={data}
          disabled={!!(listError || catalog?.error || roundQuery?.error)} initialOpen={planRound === whole.resultId}
          onSelect={() => selectRound(whole.resultId)} onRefresh={refresh} onAccessLost={access.deny} onRevoke={access.revoke} />}
        onDrill={openDrill} panel={pairPanel} segments={current?.segments ?? []} onBatch={enterBatch} renderComparison={renderComparison} />}
      {round && regradeReport?.value && 'allocations' in regradeReport.value &&
        <AllocationReport round={round} report={regradeReport.value} />}
      {screen === 'regrade' && round && regradeReport?.value && 'summary' in regradeReport.value &&
        <RegradeReport key={resultValue(round)} report={regradeReport.value} round={round} />}
    </>}
    {overviewId && parent && overview && strategies && <BatchOverview parent={parent} overview={overview} strategies={strategies}
      drill={drill} onDrill={openDrill} panel={pairPanel} segment={current?.segments[0]} />}
    {batchAnalysis && drill === 'pairs' && !!current?.segments[0]?.rows.length && renderComparison(current.segments[0])}
    {((overviewId && !overview) || (batchParams && !report)) && !(reportError || listError) &&
      <p className="sw-loading" role="status">正在读取批次报告…</p>}
    {reportError && <p className="sw-error" role="alert">{(report || overview) && '上次数据已过时。'}{reportError}</p>}
    {visibleReport && <Report report={visibleReport} membership={membership}
        onGroup={screen === 'report' ? key => updateNavigation({ group: { dimension: 'maintenance', key: key || undefined },
          expanded: undefined, pairFilter: '' }) : undefined}
        onBatch={enterBatch} criteria={criteria}
        onFilter={criteria => updateNavigation({ criteria })} expanded={expanded} onExpand={expandQuestion} detail={detail} detailError={detailQuery?.error}
        retry={() => setDetailRevision((value) => value + 1)} onReplay={setReplaySession} />}
    </div>
    {replayAvailable && renderReplay(replaySession, () => setReplaySession(undefined))}
  </section>;
}

function Report({ report, membership, onGroup, onBatch, criteria, onFilter, expanded, onExpand, detail, detailError, retry, onReplay }: {
  membership: string; onGroup?: (group: string) => void;
  report: EvaluationReport | EvaluationResultReport; onBatch: (id: string, drill: Drill) => void;
  criteria: typeof emptyFilters; onFilter: (criteria: typeof emptyFilters) => void;
  expanded?: number; onExpand: (id?: number) => void; detail?: EvaluationQuestion; detailError?: string; retry: () => void; onReplay: ReplayAction;
}) {
  const round = 'resultId' in report ? report : undefined;
  const { rows, summary } = report;
  const grouped = membership ? rows.filter(row => inMaintenanceGroup(row, membership)) : rows;
  const totals = onGroup && reportTotals({ rows: grouped }, 'current');
  const visible = grouped.filter(row => matchesFilters(row, criteria));
  const title = round ? '策略进度' : '批次进度';
  const published = round ? summary.graded : summary.published;
  return <>
    <section className="sw-index sw-eval-progress" aria-label={title}>
      <div><h3>{title}</h3><strong>{published} / {summary.planned}</strong> {round ? '题已正式判分' : '题已发布评分'}</div>
      <div><progress value={published} max={summary.planned || 1} aria-label="已发布评分题数" />
        <p>有 EX {summary.graded} · 未完成 {summary.incomplete} · 基础设施失败 {summary.infrastructure}</p></div>
      {'batch' in report && <small>{report.batch.conditions?.strategy ? '策略 ' + report.batch.conditions.strategy : '策略未知'}
        {' · '}{report.batch.executionId}</small>}
      {'batch' in report && report.batch.message && <small role="alert">{report.batch.message}</small>}
      {'mixedVersions' in report && report.mixedVersions && <small>本轮的模型设置、镜像、答题指令或评分规则存在版本差异。</small>}
      <small>观察时间 {date(report.observedAt)}</small>
    </section>
    {onGroup && totals && <div className="sw-index sw-eval-action-bar">
      <MaintenanceFilter rows={rows} group={membership} onChange={onGroup} />
      <small>当前范围 {grouped.length} 题 · 有效 EX {totals.formal.endToEnd.denominator}{!grouped.length && ' · 无样本'}</small>
      <Cost cost={totals.cost} />
    </div>}
    <AccuracyMetrics summary={totals?.formal ?? summary} />
    <section className="sw-index sw-eval-records" aria-label="逐题记录">
      <header><h3>逐题记录</h3><p role="status">{visible.length} / {grouped.length} 题</p></header>
      <div className="sw-eval-filters">
        {filterKeys.map((key) => {
          if (key === (rows[0]?.origin ? 'difficulty' : 'split')) return null;
          const filter = filters[key];
          const values = new Map(grouped.flatMap((row) => filter.value(row) ? [[filter.value(row), filter.text(row)] as const] : []));
          if (criteria[key] && !values.has(criteria[key])) values.set(criteria[key], '当前筛选（无匹配）');
          return <label key={key} className="sw-field">{filter.label}
            <select aria-label={filter.label} value={criteria[key]} onChange={(event) => onFilter({ ...criteria, [key]: event.target.value })}>
              <option value="">全部</option>
              {[...values].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN')).map(([value, label]) =>
                <option key={value} value={value}>{label}</option>)}
            </select>
          </label>;
        })}
      </div>
      {!visible.length ? <p className="sw-loading">没有符合筛选条件的题目。</p> :
        <table className="sw-eval-table" aria-label="逐题结果">
          <thead><tr><th scope="col">题号</th><th scope="col">数据库</th><th scope="col">{rows[0]?.origin ? '原始划分' : '难度'}</th><th scope="col">判定</th><th scope="col">预测</th></tr></thead>
          <tbody>{visible.map((row) => {
            const open = expanded === row.questionId;
            const detailId = 'sw-eval-question-' + row.questionId;
            return <Fragment key={row.questionId}>
              <tr>
                <th scope="row"><button type="button" className="sw-eval-expand" aria-expanded={open}
                  aria-controls={open ? detailId : undefined} onClick={() => onExpand(open ? undefined : row.questionId)}>
                  <span aria-hidden="true">{open ? '▾' : '▸'}</span> #{row.questionId}
                </button>
                {round?.strategy && 'batchId' in row && typeof row.batchId === 'string' && <small>
                  <button type="button" className="sw-eval-filter" onClick={() => onBatch(row.batchId as string, round.strategy!)}>
                    批次 {shortId(row.batchId)}
                  </button>
                </small>}</th>
                <td><code>{row.targetDb}</code>{row.predictedDb && <small>预测 {row.predictedDb}</small>}</td>
                <td>{row.origin?.split ?? row.difficulty}{onGroup && <small>{maintenanceText(row.maintenance)}</small>}</td>
                <td data-outcome={row.verdict ?? row.state}><span>{row.reason.label}</span>
                  <small>EX {row.ex ?? '—'}{row.ex !== row.birdEx && <> · 原版 BIRD EX {row.birdEx ?? '—'}</>}</small></td>
                <td>{row.predictionSaved ? '已保存' : '未保存'}</td>
              </tr>
              {open && <tr><td colSpan={5} className="sw-eval-detail">
                <div id={detailId}>
                  {detailError && <p className="sw-error" role="alert">{detail && '上次详情已过时。'}{detailError}{' '}
                    <Button size="sm" variant="outline" onClick={retry}>重试详情</Button></p>}
                  {!detail && !detailError && <p className="sw-loading" role="status">正在读取题目详情…</p>}
                  {detail && <Question detail={detail} onReplay={onReplay} />}
                </div>
              </td></tr>}
            </Fragment>;
          })}</tbody>
        </table>}
    </section>
  </>;
}

function Evidence({ evidence, onReplay }: { evidence: EvaluationEvidence; onReplay: ReplayAction }) {
  const { usage, diagnostic, sessionId } = evidence;
  return <>
    {diagnostic && <p>{diagnostic}</p>}
    <p>Token 输入 {count(usage.input)} · 输出 {count(usage.output)}
      {usage.cacheApplicable && <> · 缓存创建 {count(usage.cacheCreation)} · 缓存读取 {count(usage.cacheRead)}</>}</p>
    <p>用量上报 {count(usage.requestsWithUsage)} / {count(usage.requests)} 次请求</p>
    {evidence.materialDigest && <small>本题资料摘要 <code>{evidence.materialDigest}</code></small>}
    {sessionId ? <Button type="button" size="sm" variant="outline" onClick={() => onReplay(sessionId)}>打开原生会话</Button> :
      <p>未记录答题过程。</p>}
  </>;
}

function Question({ detail, basis, onReplay }: {
  detail: EvaluationQuestion; basis?: EvaluationComparison['basis']; onReplay: ReplayAction;
}) {
  const { question, answer, result, attempts } = detail;
  return <>
    <h4>题目 #{question.questionId}</h4>
    {question.origin && <small>{question.origin.file} · 第 {question.origin.record} 条 · {question.origin.split}</small>}
    <p>{question.text}</p>
    {question.questionEvidence !== undefined && <section className="sw-eval-access">
      <h5>题目提示（evidence）</h5>
      {question.questionEvidence ? <pre>{question.questionEvidence}</pre> : <p>无题目提示，按原题作答。</p>}
    </section>}
    {basis ? <p><PairJudgment item={question} basis={basis} /></p> :
      <p>{states[question.state]} · {question.reason.label} · EX {question.ex ?? '—'}
        {question.ex !== question.birdEx && <> · 原版 BIRD EX {question.birdEx ?? '—'}</>}</p>}
    {result?.stage && <p>{basis === 'bird' && '当前'}评分阶段 {stages[result.stage]}</p>}
    <div className="sw-eval-comparison">
      <section><h5>预测 SQL</h5><p>预测库 <code>{question.predictedDb ?? missing}</code></p>
        {answer?.discoveryId && <p><code>{answer.discoveryId}</code></p>}
        <pre>{answer?.sql ?? '无有效 SQL 提交'}</pre></section>
      <section><h5>参考 SQL</h5><p>目标库 <code>{question.targetDb}</code></p>
        {question.targetDiscoveryId && <p><code>{question.targetDiscoveryId}</code></p>}
        <pre>{question.referenceSql}</pre></section>
    </div>
    <h5>答题过程与用量</h5>
    <p>含重试合计 · 输入 {count(question.cost.input)} · 输出 {count(question.cost.output)} · {elapsed(question.cost.durationMs)}</p>
    <p>答题耗时 {elapsed(answer?.durationMs)}{answer?.startedAt && <> · {date(answer.startedAt)} → {date(answer.endedAt)}</>}</p>
    {answer ? <Evidence evidence={answer} onReplay={onReplay} /> : <p>预测尚未保存。</p>}
    <h5>尝试记录</h5>
    {attempts.length ? <ol className="sw-eval-attempts">{attempts.map((attempt) => <li key={attempt.number}>
      <strong>尝试 {attempt.number} · {attempt.kind === 'score' ? '补评分' : '答题'}</strong>
      <p>{attempt.status ? attemptStates[attempt.status] : '尚无结束记录'}{attempt.stage && <> · {stages[attempt.stage]}</>}
        {attempt.code && <> · <code>{attempt.code}</code></>}</p>
      <p>{date(attempt.startedAt)}{attempt.endedAt && <> → {date(attempt.endedAt)} · {elapsed(attempt.durationMs)}</>}</p>
      {attempt.evidence && <Evidence evidence={attempt.evidence} onReplay={onReplay} />}
    </li>)}</ol> : <p>尚无尝试</p>}
  </>;
}
