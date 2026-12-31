import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useSelection } from '../../semantic-plugin/src/browser-state.ts';
import { datasetLabels, type DatasetId, type EvaluationBatch, type EvaluationBatches, type EvaluationComparison, type EvaluationOverview, type EvaluationExecutions, type EvaluationEvidence, type EvaluationQuestion,
  type EvaluationReport, type EvaluationResultReport, type EvaluationResults, type EvaluationRoundOverview,
  type EvaluationRow, type ReviewDetail, type ReviewJob } from '../../semantic-plugin/src/evaluation-api.ts';
import { activeJob, EvaluationControls, EvaluationError, evaluationRequest as request, pollWhileVisible,
  type EvaluationScreen } from './evaluation-controls.tsx';
import { defaultPair, isStrategy, strategyIds, type ComparisonPair } from '../../semantic-eval/src/strategies.ts';
import { comparisonVerdict, reportTotals, reviewFor, reviewLabels, type ComparisonBasis } from '../../semantic-eval/src/report-comparison.ts';
import { BatchOverview, Comparison, Cost, ExecutionSelect, Pairs } from './evaluation-comparison.tsx';
import { analyze, batchSegment, groupAnalysis, inMaintenanceGroup, inPairFilter, maintenanceText, type GroupSelection, type Segment } from './evaluation-groups.ts';
import { batchStrategies, roundStrategies, type Drill } from './evaluation-strategies.ts';
import { RoundOverview } from './evaluation-round.tsx';
import { batchLabel, requestId, roundLabel, roundTimes, scopeId, shortId, timeLabel } from './evaluation-identity.ts';
import { RoundPlanner } from './evaluation-plan.tsx';
import { revoked, unavailableSources, verifiedEntries, verifiedRound, type Revocations } from './evaluation-sources.ts';
import { Conditions } from './evaluation-descriptions.tsx';
import { EvaluationSettingsPane } from './evaluation-settings.tsx';
import { AccuracyMetrics, Judgment, MaintenanceFilter, methodName, VerdictCounts } from './evaluation-report.tsx';
import type { ReplayTarget } from './evaluation-replay.tsx';
import { ReviewPanel, ReviewMethod, profileLabel } from './evaluation-review.tsx';

const pollMs = 5_000;
const runningPollMs = 2_000;
const batchesParams = { view: 'batches' };
const resultsParams = { view: 'results' };
const missing = '未取得';
const reviewParams = { view: 'reviews' };
const reviewInterval = ({ jobs }: { jobs: ReviewJob[] }) => jobs.some(activeJob) ? runningPollMs : undefined;
const verdicts = { ...reviewLabels, ungraded: '未判定' };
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
const reviewKey = (batches: EvaluationBatches['batches']) =>
  JSON.stringify(Object.fromEntries(batches.flatMap(b => Object.entries(b.reviewChanges ?? {}))));
function isOverview(value: unknown): value is EvaluationOverview | EvaluationRoundOverview {
  return !!value && typeof value === 'object' && ('entries' in value || ('resultId' in value && 'batches' in value));
}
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
  { state, latest, update, deny, observation, revoke, losses }: ReturnType<typeof useEvaluationAccess>,
  retainOnError = false, activity?: string, readOnce = false, reviews?: string) {
  const [result, setResult] = useState<{ params: typeof params; generation: number; observed: number; value?: Value;
    error?: string; unavailable?: boolean; reviews?: string; revision?: number; activity?: string; retryAt?: number }>();
  const [rescan, recheckScope] = useState(0);
  const reviewState = useRef({ reviews, losses });
  reviewState.current = { reviews, losses };
  const current = result?.params === params && result?.generation === state.generation && !state.error ? result : undefined;
  const loaded = readOnce && !!current?.value;
  useEffect(() => {
    if (!active || !params || loaded) return;
    const isList = params === batchesParams;
    return pollWhileVisible(async signal => {
      const access = latest.current;
      if (access.error && !isList) return;
      const issued = observation.current;
      const versions = reviewState.current.reviews;
      try {
        const value = await request<Value>(params, signal, undefined, undefined, issued.id);
        if (signal.aborted || access !== latest.current) return isList ? pollMs : undefined;
        if (isList && access.error) update({ generation: access.generation });
        revoke(unavailableSources(params.view, value));
        const delay = typeof interval === 'function' ? interval(value) : interval;
        setResult({ params, generation: access.generation, observed: issued.number, value, revision, activity,
          reviews: delay === undefined ? versions : undefined });
        return delay;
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
  }, [active, activity, deny, interval, latest, loaded, observation, params, retainOnError, revision, revoke, update, rescan]);
  // Only settled overviews carry review versions. Never restart a slow initial
  // scan on a progress tick, or give untouched entries a newer observation.
  const base = current?.value;
  const pending = active && current?.revision === revision && current.activity === activity &&
    current.reviews && current.reviews !== reviews ? current.reviews : undefined;
  useEffect(() => {
    if (!pending || !isOverview(base)) return;
    return pollWhileVisible(async signal => {
      const delay = (current?.retryAt ?? 0) - performance.now();
      if (delay > 0) return delay;
      const { reviews: next, losses: withdrawn } = reviewState.current;
      if (!next) return;
      const before: Record<string, number> = JSON.parse(pending);
      const after: Record<string, number> = JSON.parse(next);
      const sources = 'batches' in base ? base.batches : [base];
      const changes = new Map<string, EvaluationReport>();
      const access = latest.current;
      const issued = observation.current;
      let failure: string | undefined;
      for (const { batch, report: previous } of sources.flatMap(source => source.entries)) {
        const { batchId, executionId } = batch;
        if (!executionId || before[executionId] === after[executionId]) continue;
        // A local merge cannot restore a revoked observation or reassign a shared split.
        if (!previous || revoked(withdrawn, batchId, current!.observed) || revoked(withdrawn, executionId, current!.observed)) {
          recheckScope(n => n + 1);
          return;
        }
        try {
          const report = await request<EvaluationReport>({ view: 'report', batchId, executionId }, signal, undefined, undefined, issued.id);
          if (signal.aborted || access !== latest.current) return;
          if (report.rows.length !== previous.rows.length || report.rows.some((row, i) => {
            const old = previous.rows[i];
            return row.questionId !== old.questionId || row.maintenance?.group !== old.maintenance?.group ||
              row.maintenance?.percent !== old.maintenance?.percent;
          })) {
            recheckScope(n => n + 1);
            return;
          }
          changes.set(executionId, report);
        } catch (error) {
          if (signal.aborted || access !== latest.current) return;
          if (unauthorized(error)) { deny(message(error)); return; }
          if (error instanceof EvaluationError && unavailable(error)) {
            revoke([error.code === 'frozen_batch_unavailable' ? batchId : executionId]);
            continue;
          }
          failure = message(error);
          after[executionId] = before[executionId];
        }
      }
      function merge(source: Pick<EvaluationOverview, 'entries'>) {
        return source.entries.map(entry => {
          const updated = entry.batch.executionId && changes.get(entry.batch.executionId);
          if (!updated) return entry;
          const { batch, summary, rows } = updated;
          return { batch, report: { summary, rows } };
        });
      }
      const value = 'batches' in base
        ? { ...base, batches: base.batches.map(b => ({ ...b, entries: merge(b) })) }
        : { ...base, entries: merge(base) };
      const retryAt = failure !== undefined ? performance.now() + pollMs : undefined;
      setResult(old => old?.value === base ? { ...old, value, reviews: JSON.stringify(after), error: failure, retryAt } : old);
    });
  }, [base, pending, latest, observation, deny, revoke]);
  return current;
}

function useQuestion(batchId: string | undefined, id: number | undefined, execution: EvaluationBatch | undefined,
  active: boolean, revision: number, access: ReturnType<typeof useEvaluationAccess>, row?: EvaluationRow) {
  const executionId = execution?.executionId;
  const params = useMemo(() => batchId && id !== undefined && executionId ?
    { view: 'question', batchId, questionId: String(id), executionId } : undefined, [batchId, id, executionId]);
  return useEvaluationRead<EvaluationQuestion>(params, active, revision,
    execution && running(execution) ? runningPollMs : undefined, access, true, JSON.stringify([execution?.latestJobId, row?.reviews]));
}

const filters = {
  target: { label: '目标库', value: (row: EvaluationRow) => row.targetDb, text: (row: EvaluationRow) => row.targetDb },
  split: { label: '原始划分', value: (row: EvaluationRow) => row.origin?.split ?? '', text: (row: EvaluationRow) => row.origin?.split ?? '' },
  difficulty: { label: '难度', value: (row: EvaluationRow) => row.difficulty, text: (row: EvaluationRow) => row.difficulty },
  verdict: { label: '判定', value: (row: EvaluationRow, basis: ComparisonBasis) => comparisonVerdict(row, basis) ?? 'ungraded',
    text: (row: EvaluationRow, basis: ComparisonBasis) => verdicts[comparisonVerdict(row, basis) ?? 'ungraded'] },
  reason: { label: '失败原因', value: (row: EvaluationRow) => row.ex === 0 || row.state === 'infrastructure_failure' ? row.reason.key : '',
    text: (row: EvaluationRow) => row.reason.label },
};
type Filter = keyof typeof filters;
const scopeKeys = ['target', 'split', 'difficulty'] as const;
const detailKeys = ['verdict', 'reason'] as const;
const emptyFilters = { target: '', split: '', difficulty: '', verdict: '', reason: '' };
type ReportNavigation = {
  pair: ComparisonPair; drill: Drill; criteria: typeof emptyFilters; pairFilter: string; group: GroupSelection;
  basis: EvaluationComparison['basis']; expanded?: number;
};
const initialNavigation: ReportNavigation = {
  pair: defaultPair, drill: 'overview', criteria: emptyFilters, pairFilter: '', group: { dimension: '' }, basis: 'current',
};
type RoundReturn = { id: string; navigation: ReportNavigation };

function inReportScope(row: EvaluationRow, criteria: typeof emptyFilters, membership: string) {
  return inMaintenanceGroup(row, membership) &&
    scopeKeys.every(key => !criteria[key] || filters[key].value(row) === criteria[key]);
}

function matchesDetail(row: EvaluationRow, criteria: typeof emptyFilters, basis: ComparisonBasis) {
  return detailKeys.every(key => !criteria[key] || filters[key].value(row, basis) === criteria[key]);
}

type RenderReplay = (id: ReplayTarget, close: () => void, reject: (error: EvaluationError) => void) => ReactNode;
type QuestionView = { active: boolean; revision: number; access: ReturnType<typeof useEvaluationAccess>; renderReplay: RenderReplay };

export function EvaluationPane({ dataset, active, renderReplay }: {
  dataset: DatasetId;
  active: boolean; renderReplay: RenderReplay;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [screen, setScreen] = useState<EvaluationScreen>('report');
  const [scopeBatchId, selectScopeBatch] = useState('');
  const [runBatchId, selectRunBatch] = useSelection('evaluation-batch');
  const batchId = screen === 'model' ? runBatchId : scopeBatchId;
  const [executionKey, saveExecution] = useSelection('evaluation-execution');
  const savedId = executionKey.startsWith(batchId + '/') ? executionKey.slice(batchId.length + 1) : '';
  const [scopeKey, selectScope] = useState('');
  const [planRound, setPlanRound] = useState('');
  const [back, setBack] = useState<RoundReturn>();
  const [navigation, setNavigation] = useState(initialNavigation);
  const { pair, drill, group, pairFilter, basis, criteria, expanded } = navigation;
  // Preserve only navigation, never report or evidence payloads, across a
  // round trip to controls. Re-read the matching scope under current access.
  const returnView = useRef<{ batchId: string; generation: number; observed: number; sources: (string | undefined)[];
    back?: RoundReturn; navigation: ReportNavigation }>();
  const [revision, setRevision] = useState(0);
  const [reviewRevision, refreshReviews] = useState(0);
  const [detailRevision, setDetailRevision] = useState(0);
  const readActive = active && !settingsOpen;
  const access = useEvaluationAccess();
  const refresh = () => { access.advance(); setRevision(value => value + 1); };
  const listInterval = useCallback((value: EvaluationBatches) =>
    value.batches.some(batch => batch.batchId === batchId && batchActive(batch))
      ? runningPollMs : pollMs, [batchId]);
  const list = useEvaluationRead<EvaluationBatches>(batchesParams, readActive, revision + reviewRevision, listInterval, access);
  const batches = list?.value;
  const listError = access.state.error ?? list?.error;
  const parent = batches?.batches.find(batch => batch.batchId === batchId);
  const selectedId = parent?.batchId;
  const batchActivity = parent && batchKey(parent);
  // A fresh list can revoke a parent before the independent report request settles.
  // Dropping the params also prevents a cached report from reappearing on recovery.
  const parentUnavailable = parent?.availability === 'unavailable';
  // One in-memory observation for navigation only. Never use it for controls or review.
  const [recent, remember] = useState<{ value: EvaluationRoundOverview; observed: number; key: string }>();
  // A new review changes the next verdicts, not the identity of the dated preview.
  const listKey = batches?.batches.map(b => [batchKey(b), b.availability, b.hasActiveExecution].join('/')).join();
  const canPreview = readActive && screen === 'report' && !listError;
  const cached = canPreview && recent && recent.key === listKey && recent.observed === access.observation.current.number
    ? recent.value : undefined;
  const overviewId = !parentUnavailable && screen !== 'model' ? selectedId : undefined;
  const controlId = !parentUnavailable && screen === 'model' ? selectedId : undefined;
  const overviewParams = useMemo(() => overviewId ? { view: 'overview', batchId: overviewId } : undefined, [overviewId]);
  const overviewPoll = useCallback((value: EvaluationOverview) =>
    parent?.controlState === 'preparing' || activeEntries(value) ? runningPollMs : undefined, [parent?.controlState]);
  const overviewQuery = useEvaluationRead<EvaluationOverview>(overviewParams, readActive, revision, overviewPoll, access,
    true, batchActivity, false, parent && reviewKey([parent]));
  const rejectedBatch = !!overviewQuery?.value && revoked(access.losses, overviewId, overviewQuery.observed);
  const batchPreview = !overviewQuery && overviewId && cached?.batches.find(b =>
    b.parent.batchId === overviewId && b.parent.availability === 'available');
  const overview = useMemo<EvaluationOverview | undefined>(() => {
    if (batchPreview && cached) return { ...batchPreview, observedAt: cached.observedAt,
      datasetLabel: cached.datasetLabel, availableStrategies: [] };
    if (rejectedBatch || !overviewQuery?.value) return;
    const value = overviewQuery.value;
    return { ...value, entries: verifiedEntries(value.entries, access.losses, overviewQuery.observed) };
  }, [rejectedBatch, overviewQuery, access.losses, batchPreview, cached]);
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
  const reportInterval = useCallback(({ batch }: EvaluationReport) => running(batch) ? runningPollMs : undefined, []);
  const batchQuery = useEvaluationRead<EvaluationReport>(batchParams, readActive, revision, reportInterval, access, true,
    JSON.stringify([selected?.latestJobId, selectedExecutionId && parent?.reviewChanges?.[selectedExecutionId]]));
  const rejectedControls = !!executionQuery?.unavailable ||
    revoked(access.losses, controlId, executionQuery?.value ? executionQuery.observed : 0);
  const reportObserved = batchQuery?.value ? batchQuery.observed : 0;
  const rejectedReport = !!batchQuery?.unavailable || !!selectedExecutionId &&
    (revoked(access.losses, controlId, reportObserved) || revoked(access.losses, selectedExecutionId, reportObserved));
  const report = rejectedReport ? undefined : batchQuery?.value;
  const reportError = parentUnavailable || rejectedBatch || rejectedControls ? '无法核验所属批次的冻结题单，请恢复原题单后刷新。' :
    batchQuery?.error ?? overviewQuery?.error ?? (rejectedReport ? '无法核验该执行，请恢复记录后刷新。' : undefined);
  const options = batchPreview ? undefined : overview ?? executionQuery?.value;
  const showScopes = screen !== 'model' && !!batches?.configured;
  const aggregateView = showScopes && !batchId;
  const menuOnly = showScopes && !!batchId;
  // Single-batch browsing needs only the list of scopes.
  const menuKey = menuOnly && batches?.batches.map(b => [b.batchId, b.createdAt, b.availability].join('/')).join();
  const catalogParams = useMemo(() => menuKey ? { view: 'results' } : resultsParams, [menuKey]);
  const catalog = useEvaluationRead<EvaluationResults>(showScopes ? catalogParams : undefined, readActive, revision,
    aggregateView && batches.batches.some(batchActive) ? pollMs : undefined, access, true,
    showScopes && !menuOnly ? listKey : undefined,
    menuOnly);
  const choices = [...(catalog?.value?.completed ?? []), ...(catalog?.value?.inProgress ?? [])];
  const times = useMemo(() => roundTimes(batches?.batches ?? []), [batches]);
  const scopes = catalog?.value?.scopes ?? [];
  const latest = batches?.batches.find(batch => batch.roundId)?.roundId ?? scopes[0]?.resultId;
  const optionValue = (id: string) => id === latest ? '' : 'all/' + id;
  const scope = scopes.find(item => item.resultId === (scopeKey || latest));
  // Keep an open report bound to its input even if another model gets a new batch.
  useEffect(() => {
    if (aggregateView && !scopeKey && scope) selectScope(scope.resultId);
  }, [aggregateView, scopeKey, scope]);
  const inScope = choices.filter(item => scopeId(item) === scope?.resultId);
  const roundId = aggregateView ? scope?.resultId : undefined;
  const roundParams = useMemo(() => roundId ? { view: 'round-overview', resultId: roundId } : undefined, [roundId]);
  const roundActivity = roundId && batches && [
    ...batches.batches.filter(batch => (batch.roundId ?? batch.batchId) === roundId).map(batchKey),
    ...inScope.flatMap(item => item.unavailableSource?.startsWith('exec-') ? [item.unavailableSource] : []).sort(),
  ].join();
  const roundReviews = roundId && batches && reviewKey(batches.batches.filter(b => (b.roundId ?? b.batchId) === roundId));
  const roundReport = useEvaluationRead<EvaluationRoundOverview>(roundParams, readActive, revision, roundInterval, access,
    true, roundActivity, false, roundReviews);
  useEffect(() => {
    if (!canPreview || catalog?.error || roundReport?.error || overviewQuery?.error) remember(undefined);
    else if (roundReport?.value && listKey && !roundInterval(roundReport.value)) {
      remember({ value: roundReport.value, observed: roundReport.observed, key: listKey });
    }
  }, [canPreview, catalog?.error, roundReport, overviewQuery?.error]);
  const roundPreview = aggregateView && !roundReport && !catalog?.error && (!catalog?.value || scope) && cached &&
    cached.resultId === (roundId ?? scopeKey) ? cached : undefined;
  const whole = useMemo(() => roundReport?.value ? verifiedRound(roundReport.value, batches, access.losses,
    roundReport.observed) : roundPreview, [roundReport, batches, access.losses, roundPreview]);
  const data = useMemo(() => whole && roundStrategies(whole, basis, pair), [whole, basis, pair]);
  const entries = useMemo(() => overview?.entries ?? whole?.batches.flatMap(batch => batch.entries) ?? [], [overview, whole]);
  const reviewQuery = useEvaluationRead<{ jobs: ReviewJob[] }>(screen === 'review' ? reviewParams : undefined,
    readActive, revision + reviewRevision, reviewInterval, access, false, [batchActivity ?? roundActivity, parent?.reviewRevision ?? roundReviews].join('/'));
  const roundGrades = data && isStrategy(drill) && data[drill].rows.length ? data[drill] : undefined;
  const visibleReport = screen === 'model' ? report : !batchId ? roundGrades :
    single?.report && overview ? { ...single.report, batch: single.batch, observedAt: overview.observedAt } : undefined;
  const membership = screen !== 'model' && group.dimension === 'maintenance' ? group.key ?? '' : '';
  const expandedRow = visibleReport?.rows.find(row => row.questionId === expanded &&
    inReportScope(row, criteria, membership) && matchesDetail(row, criteria, basis));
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
  const detailsActive = readActive && screen !== 'review';
  const questionView = { active: detailsActive, revision, access, renderReplay };
  const paired = activePair?.rows.find(row => row.questionId === expanded);
  const otherDetail = useQuestion(detailBatch, expanded, otherExecution, detailsActive, revision, access, paired?.right);
  const detailQuery = useQuestion(detailBatch, expanded, detailExecution, detailsActive, revision + detailRevision, access, paired?.left ?? expandedRow);
  const detail = detailQuery?.value;
  function updateNavigation(changes: Partial<ReportNavigation>) {
    setNavigation(previous => ({ ...previous, ...changes }));
  }

  function resetReportSelection() {
    setBack(undefined);
    setPlanRound('');
    setNavigation(initialNavigation);
  }

  function selectExecution(id: string) {
    returnView.current = undefined;
    saveExecution(batchId + '/' + id);
    if (screen === 'model') selectScopeBatch(batchId);
    updateNavigation({ expanded: undefined });
  }

  function openDrill(next: Drill) {
    const strategy = isStrategy(next) ? next : undefined;
    const choice = strategy && strategies?.[strategy];
    if (!batchId && !data) return;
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
    if (!whole || !target) return;
    setBack({ id: whole.resultId, navigation });
    selectScopeBatch(id);
    const execution = isStrategy(next) ? target[next]?.batch.executionId : undefined;
    saveExecution(execution ? id + '/' + execution : '');
    updateNavigation({ drill: next, expanded: expanded !== undefined && target.questionIds.includes(expanded) ? expanded : undefined,
      ...(next !== 'pairs' && { pairFilter: '', group: isStrategy(next) && group.dimension === 'maintenance' ? group : { dimension: '' } }) });
  }

  function returnToRound() {
    if (!back) return;
    selectScopeBatch('');
    setNavigation(back.navigation);
    setBack(undefined);
  }

  function selectGroup(next: GroupSelection, filter = '') {
    if (next.metric !== group.metric && next.dimension === group.dimension) {
      updateNavigation({ group: next });
      return;
    }
    updateNavigation({ group: next, pairFilter: filter, drill: next.key ? 'pairs' : 'overview',
      ...(next.dimension !== group.dimension && { expanded: undefined }) });
  }

  const pairPanel = current && <Pairs scope={current} groups={groups} selection={group} onSelect={selectGroup}
    onPair={next => {
      updateNavigation({ pair: next, drill: 'overview', group: { dimension: '' }, pairFilter: '', expanded: undefined });
    }}
    filter={pairFilter} drilling={drill === 'pairs'} onFilter={filter => {
      updateNavigation({ pairFilter: filter, drill: 'pairs' });
    }}>
    {strategies?.comparison && <Conditions a={strategies.comparison.leftBatch.conditions} b={strategies.comparison.rightBatch.conditions} />}
  </Pairs>;

  const expandQuestion = (expanded?: number) => updateNavigation({ expanded });

  function renderComparison(pair: Segment) {
    return <Comparison report={pair} basis={basis} filter={pairFilter} expanded={expanded} onExpand={expandQuestion}
      renderDetail={side => {
        const query = side === 'left' ? detailQuery : otherDetail;
        return <>
          {query?.error && <p className="sw-error" role="alert">{query.value && '上次详情已过时。'}{query.error}</p>}
          {query?.value && <Question detail={query.value} basis={basis} view={questionView} />}
          {!query && <p>正在读取详情…</p>}
        </>;
      }} />;
  }

  function chooseSummary(id: string) {
    selectScope(id);
    selectScopeBatch('');
  }

  function chooseBatch(value: string) {
    returnView.current = undefined;
    const summary = scopes.find(item => optionValue(item.resultId) === value);
    if (summary) {
      if (back?.id === summary.resultId && screen === 'report') return returnToRound();
      chooseSummary(summary.resultId);
    } else {
      if (screen === 'model') selectRunBatch(value);
      selectScopeBatch(value);
    }
    saveExecution('');
    resetReportSelection();
  }

  function changeScreen(next: EvaluationScreen) {
    if (next === screen) return;
    if (screen !== 'model' && next !== 'model') {
      setScreen(next);
      return;
    }
    if (next === 'model') {
      if (scopeBatchId) selectRunBatch(scopeBatchId);
      // A selected summary has a scopeKey even while its catalog is being rechecked.
      returnView.current = batchId || roundId || scopeKey ? { batchId, generation: access.state.generation, observed: access.observation.current.number,
        sources: [detailBatch, detailExecution?.executionId, otherExecution?.executionId], back, navigation } : undefined;
    }
    // The run screen has its own persisted selection. Only explicit navigation
    // or a command changes the report scope while that screen is open.
    if (screen === 'model' && selectedId && !returnView.current) selectScopeBatch(selectedId);
    resetReportSelection();
    if (screen === 'model') {
      const saved = returnView.current;
      returnView.current = undefined;
      if (saved && !access.state.error && saved.generation === access.state.generation) {
        selectScopeBatch(saved.batchId);
        setBack(saved.back);
        const sourceRevoked = saved.sources.some(id => revoked(access.losses, id, saved.observed));
        setNavigation(sourceRevoked ? { ...saved.navigation, expanded: undefined } : saved.navigation);
      }
    }
    setScreen(next);
  }

  function scopeStatus(item: EvaluationResults['scopes'][number]) {
    const live = item.resultId === whole?.resultId && data;
    const unavailable = live ? strategyIds.some(id => live[id].unavailable) : item.unavailable;
    const complete = live ? strategyIds.some(id => live[id].summary.graded === item.total) : item.completedAt;
    return (complete ? ' · 有完整成绩' : '') + (unavailable ? ' · 有不可用来源' : '');
  }
  const scopeValue = scope ? optionValue(scope.resultId) : 'pending';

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
        <select aria-label="评测批次" value={selectedId ?? (showScopes ? scopeValue : '')}
          disabled={!batches?.batches.length} onChange={event => chooseBatch(event.target.value)}>
          {!showScopes && <option value="">选择批次</option>}
          {showScopes && !scope && <option value="pending" disabled>
            {!catalog?.value ? '正在读取评测范围…' : scopeKey ? '所选范围暂不可用' : '选择批次'}
          </option>}
          {scopes.map(item => <option key={item.resultId} value={optionValue(item.resultId)}>
            {roundLabel(item.resultId)}{item.resultId.startsWith('batch-') && ' · 汇总'} · {item.total} 题 · {item.modelLabel}{times.get(item.resultId)}
            {scopes.length > 1 && !item.resultId.startsWith('batch-') && ' · ' + item.resultId.slice(-8)}
            {!menuOnly && scopeStatus(item)}
          </option>)}
          {batches?.batches.map((batch) => <option value={batch.batchId} key={batch.batchId}>
            {batchOptionLabel(batch)}{batch.availability === 'unavailable' ? '（不可用）' : ''}
          </option>)}
        </select>
      </label>
      {screen === 'report' && (overview || whole) && <ReviewMethod entries={entries} basis={basis} onChange={next => {
        const byOutcome = group.dimension === 'left' || group.dimension === 'right';
        const reviewChange = next.startsWith('review:') || basis.startsWith('review:');
        updateNavigation({ basis: next, criteria: { ...criteria, verdict: '', reason: '' },
          ...(byOutcome && { group: { dimension: group.dimension }, drill: 'overview', expanded: undefined }),
          ...((byOutcome || reviewChange) && { pairFilter: '' }) });
      }} />}
      <Button size="sm" type="button" variant="outline" onClick={refresh}>刷新评测</Button>
      {screen === 'report' && basis.startsWith('review:') && <small className="sw-field-description">
        每题取所选模型配置和规则下最近受理且有结论的一次复核。三类正确数除以已复核题数，只有「错误」计零。
      </small>}
      {parent && !overviewId && <small className="sw-field-description">{batchLabel(parent)}{parent.createdAt && ' · 创建 ' + timeLabel(parent.createdAt)}</small>}
    </div>
    {screen === 'report' && back && batches && <nav className="sw-eval-actions" aria-label="所属范围">
      <button type="button" className="sw-eval-filter" onClick={returnToRound}>返回汇总结果</button>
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
        chooseSummary(id);
        setPlanRound(id);
        setScreen('report');
      }}
      batch={parentUnavailable || rejectedBatch || rejectedControls ? undefined : overviewId || rejectedReport ? parent : selected}
      disabled={!!batchPreview || !!roundPreview || parentUnavailable || rejectedBatch || rejectedControls || !!listError || !!executionQuery?.error || !!overviewQuery?.error}
      executionIssue={options?.issue} availableStrategies={options?.availableStrategies ?? []}
      previewSource={strategies?.[pair.left]?.batch.conditions} hasExecutions={!options || !!overview?.entries.length}
      screen={screen} onAccessLost={access.deny} onScreenChange={changeScreen} settingsRevision={settingsRevision}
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
    {screen === 'review' && readActive && (overview || whole) && <ReviewPanel key={batchId || roundId}
      scope={batchId || roundId!} entries={entries} jobs={reviewQuery?.value?.jobs} error={reviewQuery?.error}
      initialStrategy={isStrategy(drill) ? drill : undefined} initialQuestion={drill === 'overview' ? undefined : expanded}
      disabled={!!(listError || catalog?.error || roundReport?.error || reportError)}
      onRefresh={accepted => accepted ? refreshReviews(v => v + 1) : refresh()} onAccessLost={access.deny} />}
    {cached && (batchPreview || roundPreview) && <small role="status">正在重新核验，当前显示 {timeLabel(cached.observedAt)} 的结果。</small>}
    {aggregateView && <>
      {!whole && (!catalog || (roundId && !roundReport)) && <p className="sw-loading" role="status">正在读取汇总报告…</p>}
      {catalog?.value && !scope && !!batches?.batches.length &&
        <p className="sw-loading">{screen === 'report' && scopeKey ? '所选范围暂不可用，请刷新或选择其他批次。' : '请选择一个批次查看结果。'}</p>}
      {(catalog?.error || roundReport?.error) && <p className="sw-error" role="alert">
        {roundReport?.value && '上次数据已过时。'}{catalog?.error ?? roundReport?.error}</p>}
      {screen === 'report' && whole && data && <RoundOverview round={whole} data={data} drill={drill} filter={pairFilter} membership={membership}
        planner={readActive && !roundPreview && <RoundPlanner key={whole.resultId} round={whole} data={data}
          disabled={!!(listError || catalog?.error || roundReport?.error)} initialOpen={planRound === whole.resultId}
          onRefresh={refresh} onAccessLost={access.deny} onRevoke={access.revoke} />}
        onDrill={openDrill} panel={pairPanel} segments={current?.segments ?? []} onBatch={enterBatch} renderComparison={renderComparison} />}
    </>}
    {screen === 'report' && overviewId && parent && overview && strategies && <BatchOverview parent={parent} overview={overview} strategies={strategies}
      drill={drill} onDrill={openDrill} panel={pairPanel} segment={current?.segments[0]} />}
    {screen === 'report' && batchAnalysis && drill === 'pairs' && !!current?.segments[0]?.rows.length && renderComparison(current.segments[0])}
    {((overviewId && !overview) || (batchParams && !report)) && !(reportError || listError) &&
      <p className="sw-loading" role="status">正在读取批次报告…</p>}
    {reportError && <p className="sw-error" role="alert">{(report || overview) && '上次数据已过时。'}{reportError}</p>}
    {screen !== 'review' && visibleReport && <Report report={visibleReport} membership={membership} basis={basis} view={questionView}
        onGroup={screen === 'report' ? key => updateNavigation({ group: { dimension: 'maintenance', key: key || undefined },
          expanded: undefined, pairFilter: '' }) : undefined}
        onBatch={enterBatch} criteria={criteria}
        onFilter={criteria => updateNavigation({ criteria })} expanded={expanded} onExpand={expandQuestion} detail={detail} detailError={detailQuery?.error}
        retry={() => setDetailRevision((value) => value + 1)} />}
    </div>
  </section>;
}

function Report({ report, membership, basis, onGroup, onBatch, criteria, onFilter, expanded, onExpand, detail, detailError, retry, view }: {
  basis: ComparisonBasis; view: QuestionView;
  membership: string; onGroup?: (group: string) => void;
  report: EvaluationReport | EvaluationResultReport; onBatch: (id: string, drill: Drill) => void;
  criteria: typeof emptyFilters; onFilter: (criteria: typeof emptyFilters) => void;
  expanded?: number; onExpand: (id?: number) => void; detail?: EvaluationQuestion; detailError?: string; retry: () => void;
}) {
  const round = 'resultId' in report ? report : undefined;
  const { rows, summary } = report;
  const grouped = rows.filter(row => inReportScope(row, criteria, membership));
  const totals = reportTotals({ rows: grouped }, basis);
  const visible = grouped.filter(row => matchesDetail(row, criteria, basis));
  const partition = rows[0]?.origin ? 'split' : 'difficulty';
  function renderFilter(key: Filter, options: EvaluationRow[]) {
    const filter = filters[key];
    const values = new Map<string, string>();
    for (const row of options) {
      const value = filter.value(row, basis);
      if (value && !values.has(value)) values.set(value, filter.text(row, basis));
    }
    if (criteria[key] && !values.has(criteria[key])) values.set(criteria[key], '当前筛选（无匹配）');
    return <label key={key} className="sw-field">{filter.label}
      <select aria-label={filter.label} value={criteria[key]} onChange={(event) => onFilter({ ...criteria, [key]: event.target.value })}>
        <option value="">全部</option>
        {[...values].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN')).map(([value, label]) =>
          <option key={value} value={value}>{label}</option>)}
      </select>
    </label>;
  }
  const title = round ? '策略进度' : '批次进度';
  const published = round ? summary.graded : summary.published;
  return <>
    <section className="sw-index sw-eval-progress" aria-label={title}>
      <div><h3>{title}</h3><strong>{published} / {summary.planned}</strong> {round ? '题已正式判分' : '题已发布评分'}</div>
      <div><progress value={published} max={summary.planned || 1} aria-label="已发布评分题数" />
        <p>EX1 已判定 {summary.graded} 题 · 未完成 {summary.incomplete} · 基础设施失败 {summary.infrastructure}</p></div>
      {'batch' in report && <small>{report.batch.conditions?.strategy ? '策略 ' + report.batch.conditions.strategy : '策略未知'}
        {' · '}{report.batch.executionId}</small>}
      {'batch' in report && report.batch.message && <small role="alert">{report.batch.message}</small>}
      {'mixedVersions' in report && report.mixedVersions && <small>各批次的模型设置、答题指令或评分规则存在版本差异。</small>}
      <small>观察时间 {date(report.observedAt)}</small>
    </section>
    <section className="sw-index sw-eval-scope" aria-label="统计范围">
      <div className="sw-eval-filters">
        {onGroup && <MaintenanceFilter rows={rows} group={membership} onChange={onGroup} />}
        {renderFilter('target', rows)}
        {renderFilter(partition, rows)}
      </div>
      <div className="sw-eval-action-bar">
        <small>当前范围 {grouped.length} 题 · {methodName(basis)} 已判定 {totals.formal.endToEnd.denominator} 题{!grouped.length && ' · 无样本'}</small>
        {onGroup && <Cost cost={totals.cost} />}
      </div>
    </section>
    <AccuracyMetrics summary={totals.formal} basis={basis} />
    <section className="sw-index sw-eval-records" aria-label="逐题记录">
      <header><h3>逐题记录</h3><p role="status">{visible.length} / {grouped.length} 题</p></header>
      {basis.startsWith('review:') && <VerdictCounts counts={totals.verdicts} selected={criteria.verdict}
        filter={verdict => onFilter({ ...criteria, verdict })} />}
      <div className="sw-eval-filters">
        {detailKeys.map(key => (key !== 'reason' || basis === 'current') && renderFilter(key, grouped))}
      </div>
      {!visible.length ? <p className="sw-loading">没有符合筛选条件的题目。</p> :
        <table className="sw-eval-table" aria-label="逐题结果">
          <thead><tr><th scope="col">题号</th><th scope="col">数据库</th><th scope="col">{filters[partition].label}</th><th scope="col">判定</th><th scope="col">预测</th></tr></thead>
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
                <td><Judgment item={row} basis={basis} /></td>
                <td>{row.predictionSaved ? '已保存' : '未保存'}</td>
              </tr>
              {open && <tr><td colSpan={5} className="sw-eval-detail">
                <div id={detailId}>
                  {detailError && <p className="sw-error" role="alert">{detail && '上次详情已过时。'}{detailError}{' '}
                    <Button size="sm" variant="outline" onClick={retry}>重试详情</Button></p>}
                  {!detail && !detailError && <p className="sw-loading" role="status">正在读取题目详情…</p>}
                  {detail && <Question detail={detail} basis={basis} view={view} />}
                </div>
              </td></tr>}
            </Fragment>;
          })}</tbody>
        </table>}
    </section>
  </>;
}

const reviewKeyForQuestion = (jobId: string, questionId: number) => jobId + '/' + questionId;

// Withdrawing the evidence also unmounts the dialog and releases the DSH session.
function ReplayButton({ target, view }: { target: ReplayTarget; view: QuestionView }) {
  const [opened, open] = useState<ReplayTarget>();
  const [error, reject] = useState<EvaluationError>();
  const { deny, revoke } = view.access;
  const onRejected = useCallback((error: EvaluationError) => {
    open(undefined);
    if (unauthorized(error)) deny(error.message);
    else if (unavailable(error) && opened && typeof opened !== 'string') {
      revoke([reviewKeyForQuestion(opened.jobId, opened.questionId)]);
    } else reject(error);
  }, [deny, revoke, opened]);
  return <>
    {error && <p role="alert" className="sw-error">{error.message}</p>}
    <Button type="button" size="sm" variant="outline" onClick={() => { reject(undefined); open(target); }}>
      {typeof target === 'string' ? '打开原生会话' : '打开复核会话'}
    </Button>
    {opened && view.renderReplay(opened, () => open(undefined), onRejected)}
  </>;
}

function Evidence({ evidence, view }: { evidence: EvaluationEvidence; view: QuestionView }) {
  const { usage, diagnostic, sessionId } = evidence;
  return <>
    {diagnostic && <p>{diagnostic}</p>}
    <p>Token 输入 {count(usage.input)} · 输出 {count(usage.output)}
      {usage.cacheApplicable && <> · 缓存创建 {count(usage.cacheCreation)} · 缓存读取 {count(usage.cacheRead)}</>}</p>
    <p>用量上报 {count(usage.requestsWithUsage)} / {count(usage.requests)} 次请求</p>
    {evidence.materialDigest && <small>本题资料摘要 <code>{evidence.materialDigest}</code></small>}
    {sessionId ? view.active && <ReplayButton key={sessionId} target={sessionId} view={view} /> :
      <p>未记录答题过程。</p>}
  </>;
}

function QuestionReview({ question, basis, view }: {
  question: EvaluationRow; basis: ComparisonBasis; view: QuestionView;
}) {
  const [selected, select] = useState<string>();
  const { reviews, questionId } = question;
  const matching = reviewFor(question, basis);
  const chosen = reviews?.find(item => item.jobId === selected) ?? matching;
  const jobId = chosen?.jobId;
  const params = useMemo(() => jobId ? { view: 'review', jobId, questionId: String(questionId) } : undefined, [jobId, questionId]);
  const result = useEvaluationRead<ReviewDetail>(params, view.active, view.revision, undefined, view.access);
  const withdrawn = jobId && result?.value && revoked(view.access.losses, reviewKeyForQuestion(jobId, questionId), result.observed);
  const detail = withdrawn ? undefined : result?.value;
  if (!reviews?.length) return <small>Agent 复核 · 暂无结论</small>;
  return <section className="sw-eval-access" aria-label="Agent 复核">
    {reviews.length === 1 ? <>
      <small>Agent 复核 · {profileLabel(reviews[0])} · {reviewLabels[reviews[0].verdict]}</small>
      {!chosen && <Button size="sm" variant="outline" onClick={() => select(reviews[0].jobId)}>查看复核理由</Button>}
    </> :
      <label className="sw-field">复核历史 · {reviews.length} 次
        <select aria-label="复核历史" value={jobId ?? ''} onChange={event => select(event.target.value)}>
          {!chosen && <option value="" disabled>选择记录查看理由和会话</option>}
          {reviews.map(item => <option key={item.jobId} value={item.jobId}>
            {matching === item && '当前计分 · '}{reviewLabels[item.verdict]} · {profileLabel(item)} · 作业 {shortId(item.jobId)}
          </option>)}
        </select>
      </label>}
    {chosen && matching !== chosen && <small>仅供查阅，切换记录不改变当前判定。</small>}
    {jobId && !result && <p role="status">正在读取复核详情…</p>}
    {result?.error && <p className="sw-error" role="alert">{result.error}</p>}
    {withdrawn && <p className="sw-error" role="alert">复核记录无法核验，请恢复原记录后刷新。</p>}
    {jobId && detail && <>
      <p><strong>{reviewLabels[detail.verdict]}</strong> · {detail.reason}</p>
      {detail.hasReplay && view.active && <ReplayButton key={jobId} view={view} target={{ jobId, questionId }} />}
    </>}
  </section>;
}

function Question({ detail, basis, view }: {
  detail: EvaluationQuestion; basis: ComparisonBasis; view: QuestionView;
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
    <p><Judgment item={question} basis={basis} /></p>
    {result?.stage && <p>评分阶段 {stages[result.stage]}</p>}
    <QuestionReview key={[detail.executionId, question.questionId, basis].join('/')} question={question} basis={basis} view={view} />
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
    {answer ? <Evidence evidence={answer} view={view} /> : <p>预测尚未保存。</p>}
    <h5>尝试记录</h5>
    {attempts.length ? <ol className="sw-eval-attempts">{attempts.map((attempt) => <li key={attempt.number}>
      <strong>尝试 {attempt.number} · {attempt.kind === 'score' ? '补评分' : '答题'}</strong>
      <p>{attempt.status ? attemptStates[attempt.status] : '尚无结束记录'}{attempt.stage && <> · {stages[attempt.stage]}</>}
        {attempt.code && <> · <code>{attempt.code}</code></>}</p>
      <p>{date(attempt.startedAt)}{attempt.endedAt && <> → {date(attempt.endedAt)} · {elapsed(attempt.durationMs)}</>}</p>
      {attempt.evidence && <Evidence evidence={attempt.evidence} view={view} />}
    </li>)}</ol> : <p>尚无尝试</p>}
  </>;
}
