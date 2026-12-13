import type { compareReports, descriptionTrace, projectAttempts, projectEvidence, projectReport, summarizeBatch } from '../../semantic-eval/src/report.ts';
import type { Strategy, BatchState, EvaluationAction, EvaluationCode, JobState } from './evaluation-control.ts';
import type { ScoringVersion } from '../../semantic-eval/src/run.ts';
import type { DescriptionPreview } from '../../semantic-eval/src/descriptions.ts';
export type { EvaluationRound, EvaluationSampling } from './evaluation-rounds.ts';

export const evaluationPath = 'api/semantic-workbench.evaluation';
export const observationHeader = 'X-BIRD-Observation';
export const evaluationSettingsPath = 'api/semantic-workbench.evaluation-settings';
export type EvaluationSettings = {
  revision: string;
  datasetFile: string;
  dbRoot: string;
  modelId: string;
  models: { id: string; label: string }[];
  counts?: { questions: number; databases: number };
};
export type ExecutionConditions = {
  strategy?: Strategy; materialVersion?: string | null; provider?: string; model?: string; contextWindow?: number; maxTokens?: number;
  reasoningEffort?: string; retry?: string; settings?: string; image?: string; promptVersion?: string; prompt?: string; scorer?: string;
};
export type EvaluationExecutions = { executions: EvaluationBatch[]; availableStrategies: Strategy[]; issue?: string };
export type EvaluationOverview = Omit<EvaluationExecutions, 'executions'> & {
  datasetLabel: string; observedAt: string; questionIds?: number[];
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
  activeQuestionId?: number;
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
export type EvaluationDescriptionPreview = DescriptionPreview & {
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
  }[];
  counts: { planned: number; scorable: number; correct: number };
  summary: ReturnType<typeof summarizeBatch>;
};
export type EvaluationResultRegrade = {
  strategy?: Strategy;
  summary: EvaluationRegrade['summary']; rows: (EvaluationRegrade['rows'][number] & { batchId: string; executionId: string; jobId: string })[];
};
export type EvaluationBatches = { configured: boolean; batches: EvaluationBatch[]; observedAt: string };
export type EvaluationResult = {
  resultId: string; strategy?: Strategy; datasetLabel: string; modelLabel: string; total: number; graded: number;
  batchIds: string[]; assigned?: number; unstarted?: boolean; completedAt?: string; unavailable?: boolean; message?: string;
};
export type EvaluationRoundOption = {
  resultId: string; datasetLabel: string; modelLabel: string; total: number;
  completedAt?: string; unavailable?: boolean;
};
export type EvaluationResults = {
  completed: EvaluationResult[]; inProgress: EvaluationResult[]; current?: EvaluationResult; rounds: EvaluationRoundOption[];
};
export type EvaluationRoundOverview = EvaluationRoundOption & {
  observedAt: string; assigned: number;
  batches: { parent: EvaluationBatch; questionIds: number[]; entries: EvaluationOverview['entries'] }[];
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
  descriptions?: ReturnType<typeof descriptionTrace>;
  usage: EvaluationUsage;
  diagnostic?: string;
  sessionId?: string;
};
export type EvaluationQuestion = {
  batchId: string; executionId: string;
  question: EvaluationRow & { text: string; referenceSql: string; targetDiscoveryId?: string };
  attempts: (ReturnType<typeof projectAttempts>[number] & { evidence?: EvaluationEvidence })[];
  answer?: EvaluationEvidence & {
    attempt?: number;
    sql?: string; discoveryId?: string; startedAt?: string; endedAt?: string; durationMs?: number;
  };
  result?: { status: EvaluationRow['reason']['status']; ex: 0 | 1 | null; stage?: string; diagnostic: string };
};
