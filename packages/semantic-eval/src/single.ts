import { sqliteDiscoveryId, type ValidatedPrediction } from 'dsh-semantic-core';
import type { ScoringQuestion, Submission } from './inputs.ts';
import { promptVersion } from './model-gateway.ts';
import { scoreRun, validateAnswerSql, type Discovery } from './run.ts';
import type { SnapshotFile } from './snapshot.ts';
import type { DescriptionBinding } from '../headless/descriptions.ts';
import { observedSuccessfulQuery } from './telemetry.ts';

export const snapshotMount = '/databases';
export type Candidate = { id: string; path: string };
type SemanticBinding = DescriptionBinding & { domains: string };
export type AnswerInput = { question: string; snapshot: string; snapshotFiles: readonly SnapshotFile[]; paths: Candidate[];
  privatePaths: Record<string, string>; promptVersion?: string; descriptions?: DescriptionBinding;
  semantic?: SemanticBinding; questionEvidence?: string };
export type AnswerOutcome = { evidence: Record<string, unknown> } & (
  { status: 'completed'; text: string; submission?: Submission | null } | { status: 'host_error' | 'model_error'; code: string }
);
export type Answerer = (input: AnswerInput) => Promise<AnswerOutcome>;

export async function captureAnswer(question: string, grading: Discovery, privatePaths: AnswerInput['privatePaths'], answer: Answerer,
  snapshotFiles: readonly SnapshotFile[], version = promptVersion, material?: DescriptionBinding | { semantic: SemanticBinding }, questionEvidence?: string, largeResults = false,
  onValidated?: (prediction: ValidatedPrediction) => void) {
  const mapping = grading.databases.map(({ path, database_id }) => ({ path, scoring_database_id: database_id,
    answer_database_id: sqliteDiscoveryId({ kind: 'directory', path: snapshotMount }, path) }));
  const started_at = new Date().toISOString();
  const start = performance.now();
  const outcome = await answer({ question, snapshot: grading.db_root, snapshotFiles, privatePaths, promptVersion: version,
    ...(material && ('semantic' in material ? material : { descriptions: material })),
    ...(questionEvidence !== undefined && { questionEvidence }),
    paths: mapping.map(({ path, answer_database_id }) => ({ path, id: answer_database_id })) });
  if (material) outcome.evidence.material_sha256 = ('semantic' in material ? material.semantic : material).sha256;
  const record = () => ({ started_at, ended_at: new Date().toISOString(), duration_ms: Math.round(performance.now() - start),
    prompt_version: version, mapping });
  if (outcome.status !== 'completed') return { ...record(), ...outcome };

  const final = outcome.submission ?? undefined;
  let scoringSubmission = final;
  let evidence = outcome.evidence;
  if (final && 'database_id' in final) {
    const { database_id, sql } = final;
    const selected = mapping.find(({ answer_database_id }) => answer_database_id === database_id);
    const validation = !selected ? { status: 'unknown_database', message: '提交的数据库 ID 不在本次答题目录中。' } :
      !observedSuccessfulQuery(evidence.tool_calls, database_id, sql) ?
        { status: 'not_executed', message: '当前会话没有成功试查相同数据库上的原样 SQL。' } :
        await validateAnswerSql(grading.db_root, selected.scoring_database_id, sql, largeResults, onValidated);
    evidence = { ...evidence, sql_validation: validation };
    if (validation.status === 'infrastructure_error') {
      return { ...record(), text: outcome.text, evidence, status: 'host_error' as const, code: 'sql_validation_failed' };
    }
    scoringSubmission = selected && validation.status === 'verified' ? { sql, database_id: selected.scoring_database_id } : undefined;
  }
  return { ...record(), evidence, text: outcome.text,
    status: scoringSubmission ? 'scored' as const : 'invalid_submission' as const,
    submission: scoringSubmission ? final ?? null : null, scoring_submission: scoringSubmission ?? null };
}

export type CapturedAnswer = Awaited<ReturnType<typeof captureAnswer>>;
export type PublishedAnswer = Extract<CapturedAnswer, { scoring_submission: Submission | null }>;

export function scoreAnswer(score: string, grading: Discovery, question: ScoringQuestion, prediction: Submission | null,
  verifyInputs?: () => void, validated?: ValidatedPrediction) {
  const { question_id, db_id, SQL, evidence, difficulty } = question;
  return scoreRun(score, { ...grading, questions: [{ question_id, db_id, SQL, evidence, difficulty, origin: question.origin }] },
    JSON.stringify({ [question_id]: prediction }, null, 2) + '\n', verifyInputs, validated);
}
