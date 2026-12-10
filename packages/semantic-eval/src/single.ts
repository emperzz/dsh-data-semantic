import { mkdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sqliteDiscoveryId } from 'dsh-semantic-core';
import { loadDataset, submission, type ScoringQuestion, type Submission } from './bird.ts';
import { answerContract, promptVersion } from './model-gateway.ts';
import { scoreRun, showResult, validateAnswerSql, writeJson, type Discovery } from './run.ts';
import { birdDatabases, stageSnapshot } from './snapshot.ts';
import { observedSuccessfulQuery } from './telemetry.ts';

export const snapshotMount = '/databases';
export type Candidate = { id: string; path: string };
export type AnswerInput = { question: string; snapshot: string; paths: Candidate[]; privatePaths: Record<string, string>; promptVersion?: string };
export type AnswerOutcome = { evidence: Record<string, unknown> } & (
  { status: 'completed'; text: string; submission?: Submission | null } | { status: 'host_error' | 'model_error'; code: string }
);
export type Answerer = (input: AnswerInput) => Promise<AnswerOutcome>;
type Options = { dataset: string; dbRoot: string; questionId: string; run: string; ordinaryHome?: string };

export async function captureAnswer(question: string, grading: Discovery, privatePaths: AnswerInput['privatePaths'], answer: Answerer,
  version = promptVersion) {
  const mapping = grading.databases.map(({ path, database_id }) => ({ path, scoring_database_id: database_id,
    answer_database_id: sqliteDiscoveryId({ kind: 'directory', path: snapshotMount }, path) }));
  const started_at = new Date().toISOString();
  const start = performance.now();
  const outcome = await answer({ question, snapshot: grading.db_root, privatePaths, promptVersion: version,
    paths: mapping.map(({ path, answer_database_id }) => ({ path, id: answer_database_id })) });
  const record = () => ({ started_at, ended_at: new Date().toISOString(), duration_ms: Math.round(performance.now() - start),
    prompt_version: version, mapping });
  if (outcome.status !== 'completed') return { ...record(), ...outcome };

  let final: Submission | undefined;
  if (answerContract(version)?.structured === false) {
    try { final = submission(JSON.parse(outcome.text)); } catch { /* No legacy JSON submission. */ }
  } else {
    final = outcome.submission ?? undefined;
  }
  let scoringSubmission = final;
  let evidence = outcome.evidence;
  if (final && 'database_id' in final) {
    const { database_id, sql } = final;
    const selected = mapping.find(({ answer_database_id }) => answer_database_id === database_id);
    const validation = !selected ? { status: 'unknown_database', message: '提交的数据库 ID 不在本次答题目录中。' } :
      !observedSuccessfulQuery(evidence.tool_calls, database_id, sql) ?
        { status: 'not_executed', message: '当前会话没有成功试查相同数据库上的原样 SQL。' } :
        await validateAnswerSql(grading.db_root, selected.scoring_database_id, sql);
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
  verifyInputs?: () => void) {
  const { question_id, db_id, SQL, evidence, difficulty } = question;
  return scoreRun(score, { ...grading, questions: [{ question_id, db_id, SQL, evidence, difficulty }] },
    JSON.stringify({ [question_id]: prediction }, null, 2) + '\n', undefined, verifyInputs);
}

export async function runSingleQuestion(options: Options, answer: Answerer) {
  const { prompts, questions } = loadDataset(options.dataset);
  const index = questions.findIndex(({ question_id }) => String(question_id) === options.questionId);
  if (index === -1) throw new Error(`题集中没有有效的 question_id ${JSON.stringify(options.questionId)}。`);
  const { question } = prompts[index];
  const scoringQuestion = questions[index];
  const original = await birdDatabases(options.dbRoot, [scoringQuestion.db_id]);

  const run = resolve(options.run);
  mkdirSync(run, { mode: 0o700 });
  const snapshot = join(realpathSync.native(run), 'snapshot');
  const score = join(run, 'score');
  const evidenceFile = join(run, 'answer.json');
  const metadata = { format_version: 1, prompt_version: promptVersion, question_id: scoringQuestion.question_id,
    started_at: new Date().toISOString() };
  let stage = 'snapshot';
  try {
    const grading = await stageSnapshot(original, snapshot);
    stage = 'answerer';
    const record = await captureAnswer(question, grading, { dataset: realpathSync.native(options.dataset), source: original.db_root, score: run,
      ...(options.ordinaryHome && { ordinary_home: resolve(options.ordinaryHome) }) }, answer);
    writeJson(evidenceFile, { ...record, ...metadata });
    if (!('scoring_submission' in record)) return { run, evidence: evidenceFile, status: record.status };

    stage = 'score';
    await scoreAnswer(score, grading, scoringQuestion, record.scoring_submission);
    return { run, evidence: evidenceFile, status: record.status, score, result: showResult(score, options.questionId) };
  } catch (error) {
    const file = stage === 'score' ? join(run, 'scoring-error.json') : evidenceFile;
    const report = { ...metadata, status: 'host_error', stage,
      ...(stage === 'snapshot' && { message: error instanceof Error ? error.message : String(error) }) };
    writeJson(file, report);
    return { run, evidence: file, status: report.status };
  }
}
