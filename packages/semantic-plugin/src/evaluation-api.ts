import type { projectAttempts, projectEvidence, projectReport } from '../../semantic-eval/src/report.ts';
import type { BatchState, EvaluationAction, EvaluationCode, JobState } from './evaluation-control.ts';
export type { EvaluationRound, EvaluationSampling } from './evaluation-rounds.ts';

export const evaluationPath = 'api/semantic-workbench.evaluation';
export const evaluationSettingsPath = 'api/semantic-workbench.evaluation-settings';
export type EvaluationSettings = {
  revision: string;
  datasetFile: string;
  dbRoot: string;
  modelId: string;
  models: { id: string; label: string; credentialReady: boolean }[];
  counts?: { questions: number; databases: number };
};
export type EvaluationBatch = {
  batchId: string;
  label: string;
  origin: 'cli' | 'web';
  availability: 'available' | 'unavailable';
  message?: string;
  createdAt?: string;
  planned?: number;
  controlState?: BatchState;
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
  models: { id: string; label: string; protocol: string }[];
};
export type EvaluationPreview = { previewId: string; planned: number; candidateDatabases: number; expiresAt: string };
export type EvaluationSamplePreview = EvaluationPreview & { available: number; startsRound: boolean };
export type EvaluationJob = {
  jobId: string; batchId: string; action: EvaluationAction; state: JobState; revision: number | null;
  code?: EvaluationCode; message?: string; result?: { regradeId: string; counts: EvaluationRegrade['counts'] };
};
export type EvaluationRegrade = {
  jobId: string; batchId: string; rows: { questionId: number; ex: 0 | 1 | null; status: string; label: string }[];
  counts: { planned: number; scorable: number; correct: number };
};
export type EvaluationBatches = { configured: boolean; batches: EvaluationBatch[]; observedAt: string };
export type EvaluationReport = ReturnType<typeof projectReport> & { batch: EvaluationBatch; observedAt: string };
export type EvaluationRow = EvaluationReport['rows'][number];
export type EvaluationUsage = ReturnType<typeof projectEvidence>['usage'];
export type EvaluationEvidence = {
  usage: EvaluationUsage;
  tools: { name: string; status?: string; arguments?: Record<string, string | number> }[];
  diagnostic?: string;
};
export type EvaluationQuestion = {
  batchId: string;
  question: EvaluationRow & { text: string; referenceSql: string; targetDiscoveryId?: string };
  attempts: (ReturnType<typeof projectAttempts>[number] & { evidence?: EvaluationEvidence; text?: string })[];
  answer?: EvaluationEvidence & {
    text?: string; sql?: string; discoveryId?: string; startedAt?: string; endedAt?: string; durationMs?: number;
  };
  result?: { status: EvaluationRow['reason']['status']; ex: 0 | 1 | null; stage?: string; diagnostic: string };
};
