import type { compareReports, projectAttempts, projectEvidence, projectReport, summarizeBatch } from '../../semantic-eval/src/report.ts';
import type { Strategy, BatchState, EvaluationAction, EvaluationCode, JobState } from './evaluation-control.ts';
import type { ScoringVersion } from '../../semantic-eval/src/run.ts';
import type { SemanticPreview } from '../../semantic-eval/src/semantic.ts';
import type { DescriptionPreview } from '../../semantic-eval/src/descriptions.ts';
export type { EvaluationRound, EvaluationSampling } from './evaluation-rounds.ts';

export const evaluationPath = 'api/semantic-workbench.evaluation';
export const environmentPath = 'api/semantic-workbench.environment';
export const environmentsPath = 'api/semantic-workbench.evaluation-environments';
export const datasetsPath = 'api/semantic-workbench.evaluation-datasets';
export const datasetLabels = { 'bird-dev': 'BIRD Dev', kaggledbqa: 'KaggleDBQA' } as const;
export type DatasetId = keyof typeof datasetLabels;
export function isDatasetId(id: unknown): id is DatasetId {
  return typeof id === 'string' && Object.hasOwn(datasetLabels, id);
}
export type DatasetProgress = {
  state: 'missing' | 'downloading' | 'checking' | 'extracting' | 'ready' | 'failed';
  received?: number; file?: string; message?: string;
};
export type DatasetStatus = DatasetProgress & {
  id: DatasetId; label: string; version: string; source: string; license: string;
  bytes: number; space: number; summary: string;
};
export const evaluationControlPath = '/semantic-evaluation';
export const evaluationNonce = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
export type EvaluationEnvironment = {
  id: DatasetId; label: string;
  state: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';
  revision?: string; message?: string;
};
export type EvaluationEntry = { port: number; ticket: string };
export type ResetScope = 'knowledge' | 'results' | Strategy;
export type ResetSummary = {
  operation: string; scope: ResetScope; sessions: number; batches: number; executions: Record<Strategy, number>;
  regrades: number; documents: number; proposals: number; changes: number; pausedC: boolean; empty: boolean;
  state: 'preview' | 'completed' | 'rolled-back';
};
export const observationHeader = 'X-Evaluation-Observation';
export const evaluationSettingsPath = 'api/semantic-workbench.evaluation-settings';
export type EvaluationSettings = {
  concurrency: number;
  revision: string;
  available?: { questions: number; databases: number };
  modelId: string;
  models: { id: string; label: string }[];
  counts?: { questions: number; databases: number };
};
export type ExecutionConditions = {
  strategy?: Strategy; provider?: string; model?: string; contextWindow?: number; maxTokens?: number;
  reasoningEffort?: string; retry?: string; settings?: string; image?: string; promptVersion?: string; prompt?: string; scorer?: string;
};
export type EvaluationExecutions = { executions: EvaluationBatch[]; availableStrategies: Strategy[]; issue?: string };
export type EvaluationOverview = Omit<EvaluationExecutions, 'executions'> & {
  datasetLabel: string; observedAt: string; questionIds?: number[]; questionGroups?: EvaluationRow['maintenance'][];
  entries: { batch: EvaluationBatch; report?: ReturnType<typeof projectReport> }[];
};
export type EvaluationComparison = ReturnType<typeof compareReports> & { leftBatch: EvaluationBatch; rightBatch: EvaluationBatch };
export type EvaluationBatch = {
  executionId?: string;
  conditions?: ExecutionConditions;
  batchId: string;
  label: string;
  availability: 'available' | 'unavailable';
  message?: string;
  createdAt?: string;
  planned?: number;
  controlState?: BatchState;
  hasActiveExecution?: boolean;
  revision?: number;
  actions?: EvaluationAction[];
  activeQuestionIds?: number[];
  latestJobId?: string;
  modelLabel?: string;
  roundId?: string;
  regrades?: Pick<EvaluationJob, 'jobId' | 'state'>[];
};
export type EvaluationOptions = {
  configured: boolean; available: boolean;
  datasets: { id: string; label: string }[];
  models: { id: string; label: string }[];
};
export type EvaluationPreview = { previewId: string; planned: number; candidateDatabases: number; expiresAt: string };
export type EvaluationExecutionPreview = {
  material?: DescriptionPreview | SemanticPreview;
  usable: boolean;
  previewId: string; expiresAt: string; conditions: ExecutionConditions;
};
export type EvaluationSamplePreview = EvaluationPreview & { available: number; startsRound: boolean };
export type EvaluationJob = {
  jobId: string; batchId: string; executionId?: string; action: EvaluationAction; state: JobState; revision: number | null;
  code?: EvaluationCode; message?: string; result?: { regradeId: string; counts: EvaluationRegrade['counts'] };
};
export type EvaluationRegrade = {
  jobId: string; batchId: string; executionId: string; rows: {
    questionId: number; ex: 0 | 1 | null; birdEx: 0 | 1 | null; scorerVersion: ScoringVersion; status: string; label: string;
    maintenance?: EvaluationRow['maintenance']; selectedTarget: boolean;
  }[];
  counts: { planned: number; scorable: number; correct: number };
  summary: ReturnType<typeof summarizeBatch>;
};
export type EvaluationResultRegrade = {
  strategy?: Strategy;
  summary: EvaluationRegrade['summary']; rows: (EvaluationRegrade['rows'][number] & { batchId: string; executionId: string; jobId: string })[];
};
export type EvaluationBatches = {
  configured: boolean; observedAt: string;
  batches: (EvaluationBatch & {
    executionJobs: number;
    regradeCounts: Partial<Record<Strategy, { started: number; settled: number }>>;
  })[];
};
export type EvaluationResult = {
  resultId: string; strategy?: Strategy; datasetLabel: string; modelLabel: string; total: number; graded: number;
  batchIds: string[]; assigned?: number; unstarted?: boolean; completedAt?: string; unavailable?: boolean; unavailableSource?: string; message?: string;
};
export type EvaluationRoundOption = {
  resultId: string; datasetLabel: string; modelLabel: string; total: number;
  completedAt?: string; unavailable?: boolean;
};
export type EvaluationResults = {
  completed: EvaluationResult[]; inProgress: EvaluationResult[]; current?: EvaluationResult; rounds: EvaluationRoundOption[];
};
export type PlanSelection = { roundId: string; strategies: Strategy[] };
export type PlanConfirmation = { roundId: string; previewId: string; requestId: string; continueIds: string[] };
export type PlanRow = {
  batchId: string; strategy: Strategy; planned: number; state: BatchState | 'missing' | 'unavailable';
  action: 'create' | 'start' | 'resume' | 'retry' | 'skip' | 'blocked'; reason: string;
  executionId?: string; revision?: number; graded?: number; correct?: number; answers: number; awaiting: number;
};
export type PlanPreview = PlanSelection & {
  previewId: string; expiresAt: string; modelLabel: string; total: number; assigned: number;
  rows: PlanRow[]; materials: (Pick<DescriptionPreview, 'coverage'> | SemanticPreview)[];
};
export type ScheduledItem = {
  batchId: string; executionId: string; strategy: Strategy; jobId: string; planned: number;
  answers: number; awaiting: number; state: JobState; message?: string;
};
export type RoundPlan = { planId: string; roundId: string; createdAt: string; items: ScheduledItem[] };
export type EvaluationRoundOverview = EvaluationRoundOption & {
  plans?: RoundPlan[];
  observedAt: string; assigned: number;
  batches: { parent: EvaluationBatch; questionIds: number[]; questionGroups?: EvaluationOverview['questionGroups']; entries: EvaluationOverview['entries'] }[];
};
export type EvaluationAllocations = {
  resultId: string; assigned: number; total: number; allocations: { batchId: string; questionIds: number[] }[];
};
export type EvaluationResultReport = { resultId: string; strategy?: Strategy; summary: EvaluationReport['summary']; mixedVersions: boolean;
  observedAt: string; rows: (EvaluationRow & { batchId: string; executionId: string })[] };
export type EvaluationReport = ReturnType<typeof projectReport> & { batch: EvaluationBatch; observedAt: string };
export type EvaluationRow = EvaluationReport['rows'][number];
export type EvaluationUsage = ReturnType<typeof projectEvidence>['usage'];
export type EvaluationEvidence = {
  usage: EvaluationUsage;
  diagnostic?: string;
  sessionId?: string;
  materialDigest?: string;
};
export type EvaluationQuestion = {
  batchId: string; executionId: string;
  question: EvaluationRow & { text: string; questionEvidence?: string; referenceSql: string; targetDiscoveryId?: string };
  attempts: (ReturnType<typeof projectAttempts>[number] & { evidence?: EvaluationEvidence })[];
  answer?: EvaluationEvidence & {
    attempt?: number;
    sql?: string; discoveryId?: string; startedAt?: string; endedAt?: string; durationMs?: number;
  };
  result?: { status: EvaluationRow['reason']['status']; ex: 0 | 1 | null; stage?: string; diagnostic: string };
};
