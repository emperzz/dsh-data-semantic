import type { projectAttempts, projectEvidence, projectReport } from '../../semantic-eval/src/report.ts';

export const evaluationPath = 'api/semantic-workbench.evaluation';
export type EvaluationBatch = {
  batchId: string;
  label: string;
  origin: 'cli';
  availability: 'available' | 'unavailable';
  message?: string;
  createdAt?: string;
  planned?: number;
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