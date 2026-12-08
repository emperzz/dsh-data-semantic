import { chmodSync, constants, copyFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { snapshotIdentity, sqliteDiscoveryId } from 'dsh-semantic-core';
import { loadDataset, submission } from './bird.ts';
import { promptVersion } from './model-gateway.ts';
import { discoverDatabases, scoreRun, showResult, writeJson } from './run.ts';

export const snapshotMount = '/databases';
export type Candidate = { id: string; path: string };
export type AnswerInput = { question: string; snapshot: string; paths: Candidate[]; privatePaths: Record<string, string> };
export type AnswerOutcome = { evidence: Record<string, unknown> } & (
  { status: 'completed'; text: string } | { status: 'host_error' | 'model_error'; code: string }
);
type Options = { dataset: string; dbRoot: string; questionId: string; run: string; ordinaryHome?: string };

export async function runSingleQuestion(options: Options, answer: (input: AnswerInput) => Promise<AnswerOutcome>) {
  const { prompts, questions } = loadDataset(options.dataset);
  const index = questions.findIndex(({ question_id }) => String(question_id) === options.questionId);
  if (index === -1) throw new Error(`题集中没有有效的 question_id ${JSON.stringify(options.questionId)}。`);
  const { question } = prompts[index];
  const scoringQuestion = questions[index];
  const original = await discoverDatabases(options.dbRoot);
  const databases = original.databases.filter(({ db_id }) => db_id !== null);
  if (original.discovery_warning || databases.length !== 11 || !databases.some(({ db_id }) => db_id === scoringQuestion.db_id)) {
    throw new Error('需要可完整发现的 11 个 BIRD Dev 候选库，其中应包含所选题的目标库。');
  }

  const run = resolve(options.run);
  mkdirSync(run, { mode: 0o700 });
  const snapshot = join(realpathSync.native(run), 'snapshot');
  const score = join(run, 'score');
  const evidenceFile = join(run, 'answer.json');
  const metadata = { format_version: 1, prompt_version: promptVersion, question_id: scoringQuestion.question_id,
    started_at: new Date().toISOString() };
  let stage = 'snapshot';
  try {
    mkdirSync(snapshot);
    if (process.platform !== 'win32') chmodSync(snapshot, 0o755);
    for (const { path } of databases) {
      const [directory, filename] = path.split('/');
      const source = join(original.db_root, directory, filename);
      const before = snapshotIdentity(source);
      const candidate = join(snapshot, directory);
      mkdirSync(candidate);
      if (process.platform !== 'win32') chmodSync(candidate, 0o755);
      const copy = join(snapshot, directory, filename);
      copyFileSync(source, copy, constants.COPYFILE_EXCL);
      if (process.platform !== 'win32') chmodSync(copy, 0o644);
      if (snapshotIdentity(source) !== before) throw new Error('SQLite 源文件在复制期间发生了变化。');
    }
    const grading = await discoverDatabases(snapshot);
    if (grading.discovery_warning || grading.databases.length !== databases.length ||
        grading.databases.some(({ path }) => !databases.some((source) => source.path === path))) throw new Error('评分快照映射不完整。');
    const mapping = grading.databases.map(({ path, database_id }) => ({ path, scoring_database_id: database_id,
      answer_database_id: sqliteDiscoveryId({ kind: 'directory', path: snapshotMount }, path) }));

    stage = 'answerer';
    const outcome = await answer({ question, snapshot, paths: mapping.map(({ path, answer_database_id }) => ({ path, id: answer_database_id })),
      privatePaths: { dataset: realpathSync.native(options.dataset), source: original.db_root, score: run,
        ...(options.ordinaryHome && { ordinary_home: resolve(options.ordinaryHome) }) } });
    const record = { ...metadata, mapping, ...outcome };
    if (outcome.status !== 'completed') {
      writeJson(evidenceFile, record);
      return { run, evidence: evidenceFile, status: outcome.status };
    }

    let final;
    try { final = submission(JSON.parse(outcome.text)); } catch { /* No JSON submission. */ }
    const scoringSubmission = final && 'database_id' in final ? {
      ...final, database_id: mapping.find(({ answer_database_id }) => answer_database_id === final.database_id)?.scoring_database_id ??
        // An ID outside the answer catalog must stay unknown, even if it equals a private scoring ID.
        (mapping.some(({ scoring_database_id }) => scoring_database_id === final.database_id) ? `unmapped:${final.database_id}` : final.database_id),
    } : final;
    const status = final ? 'scored' : 'invalid_submission';
    writeJson(evidenceFile, { ...record, status, submission: final ?? null, scoring_submission: scoringSubmission ?? null });

    stage = 'score';
    await scoreRun(score, { ...grading, questions: [scoringQuestion] },
      JSON.stringify({ [scoringQuestion.question_id]: scoringSubmission ?? null }, null, 2) + '\n');
    return { run, evidence: evidenceFile, status, score, result: showResult(score, options.questionId) };
  } catch (error) {
    const file = stage === 'score' ? join(run, 'scoring-error.json') : evidenceFile;
    const report = { ...metadata, status: 'host_error', stage,
      ...(stage === 'snapshot' && { message: error instanceof Error ? error.message : String(error) }) };
    writeJson(file, report);
    return { run, evidence: file, status: report.status };
  }
}
