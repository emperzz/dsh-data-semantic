import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  publishText, SQLiteSources, largeComparisonLimits, sqliteComparisonLimits, sqliteLimits, type SQLiteComparisonStage, type ValidatedPrediction,
} from 'dsh-semantic-core';
import { isRecord, parseJson, parsePredictions, readText, submission, type ScoringQuestion } from './inputs.ts';

export const scorer = {
  version: 'bird-column-projection-ex-v1' as const,
  official_script: 'https://github.com/AlibabaResearch/DAMO-ConvAI/blob/faf754671f5b850e1b4d1ff870db37a6a2480df6/bird/llm/src/evaluation.py',
  sqlite_version: process.versions.sqlite,
  limits: { sqlLength: sqliteLimits.sqlLength, ...sqliteComparisonLimits },
};
export function scorerFor(largeResults: boolean) {
  return largeResults ? { ...scorer, limits: { ...scorer.limits, ...largeComparisonLimits } } : scorer;
}
export type ScoringVersion = typeof scorer.version;

type Database = { database_id: string; path: string; db_id: string | null };
export type Discovery = { db_root: string; databases: Database[]; discovery_warning?: string };
type RunInput = Discovery & { questions: ScoringQuestion[] };
let sqliteWorker: URL | undefined;

export function configureEvaluationSQLiteWorker(url: URL) {
  sqliteWorker = url;
}

type Outcome = { status: 'correct'; ex: 1 } |
  { status: 'missing_submission' | 'invalid_submission' | 'abstained' | 'unknown_database' | 'wrong_database' | 'result_mismatch'; ex: 0 } |
  { status: 'prediction_sql_error' | 'reference_sql_error' | 'timeout' | 'resource_limit' | 'infrastructure_error';
    ex: 0 | null; stage: SQLiteComparisonStage; message: string };

function databaseIdFromPath(path: string): string | null {
  const [directory, filename, ...rest] = path.split('/');
  return !rest.length && directory && filename === `${directory}.sqlite` ? directory : null;
}

export async function withSQLite<T>(action: (sources: SQLiteSources) => Promise<T>): Promise<T> {
  const temporary = mkdtempSync(join(realpathSync.native(tmpdir()), 'semantic-eval-source-'));
  try {
    return await action(new SQLiteSources(join(temporary, 'source.json'), sqliteWorker));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export async function discoverDatabases(root: string): Promise<Discovery> {
  return await withSQLite(async (sources) => {
    const { path: db_root } = sources.configure({ kind: 'directory', path: resolve(root) });
    const { databases, warning } = await sources.list();
    return { db_root, databases: databases.map(({ id, path }) => ({ database_id: id, path, db_id: databaseIdFromPath(path) })),
      ...(warning && { discovery_warning: warning }) };
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function validateAnswerSql(root: string, databaseId: string, sql: string, largeResults = false,
    onValidated?: (prediction: ValidatedPrediction) => void) {
  try {
    const result = await withSQLite(async (sources) => {
      sources.configure({ kind: 'directory', path: root });
      // The comparison worker steps through the prediction completely within the scoring budget.
      return await sources.compare(databaseId, sql, 'SELECT 1 WHERE 0', { largeResults, onValidated });
    });
    if ('equal' in result) return { status: 'verified' } as const;
    return { status: result.stage === 'prediction' ? result.kind : 'infrastructure_error', message: result.message } as const;
  } catch (error) {
    return { status: 'infrastructure_error', message: errorMessage(error) } as const;
  }
}

function infrastructureError(message: string): Outcome {
  return { status: 'infrastructure_error', ex: null, stage: 'infrastructure', message };
}

async function executeRun(input: RunInput, predictions: Record<string, unknown>, validated?: ValidatedPrediction) {
  const discovered = new Map(input.databases.map((database) => [database.database_id, database]));
  const byDatabaseId = new Map(input.databases.filter(({ db_id }) => db_id !== null).map((database) => [database.db_id, database]));
  return await withSQLite(async (sources) => {
    let sourceError: string | undefined;
    try {
      sources.configure({ kind: 'directory', path: input.db_root });
    } catch (error) {
      sourceError = errorMessage(error);
    }

    const results = [];
    for (const question of input.questions) {
      const { question_id, db_id, difficulty } = question;
      const missing = !Object.hasOwn(predictions, question_id);
      const raw = predictions[question_id];
      const answer = submission(raw);
      const selectedId = answer && 'database_id' in answer ? answer.database_id : null;
      const selected = selectedId === null ? undefined : discovered.get(selectedId);
      const target = byDatabaseId.get(db_id);
      let outcome: Outcome;
      let birdEx: 0 | 1 | undefined;
      if (missing) outcome = { status: 'missing_submission', ex: 0 };
      else if (!answer) outcome = { status: 'invalid_submission', ex: 0 };
      else if ('abstain' in answer) outcome = { status: 'abstained', ex: 0 };
      else if (selected && selected.db_id !== db_id) outcome = { status: 'wrong_database', ex: 0 };
      else if (!target) outcome = infrastructureError(`未发现题目的目标库（${db_id}）。`);
      else if (!selected) outcome = { status: 'unknown_database', ex: 0 };
      else if (sourceError !== undefined) outcome = infrastructureError(sourceError);
      else {
        try {
          const result = await sources.compare(selected.database_id, answer.sql, question.SQL, { projectColumns: true, largeResults: !!question.origin, validated });
          if (result.birdEqual !== undefined) birdEx = result.birdEqual ? 1 : 0;
          if ('equal' in result) {
            outcome = result.equal ? { status: 'correct', ex: 1 } : { status: 'result_mismatch', ex: 0 };
          }
          else {
            const { kind, stage, message } = result;
            const status = kind === 'sql_error' ? (stage === 'prediction' ? 'prediction_sql_error' : 'reference_sql_error') : kind;
            outcome = { status, stage, message, ex: stage === 'prediction' ? 0 : null };
          }
        } catch (error) {
          outcome = infrastructureError(errorMessage(error));
        }
      }
      results.push({ question_id, difficulty, target_db_id: db_id, target_database_id: target?.database_id ?? null,
        selected_database_id: selectedId, selected_db_id: selected?.db_id ?? null, scorer_version: scorer.version, ...outcome,
        bird_ex: birdEx ?? outcome.ex });
    }
    return results;
  });
}

export type ScoreResult = Awaited<ReturnType<typeof executeRun>>[number];

export function writeJson(file: string, data: unknown): void {
  publishText(file, JSON.stringify(data, null, 2) + '\n', 'create');
}

export class ScoreDirectoryChanged extends Error {}

export async function scoreRun(directory: string, input: RunInput, predictionText: string,
  verifyInputs?: () => void, validated?: ValidatedPrediction) {
  const predictions = parsePredictions(predictionText, input.questions);
  const run = resolve(directory);
  mkdirSync(run);
  const created = lstatSync(run);
  const originalPath = realpathSync.native(run);
  publishText(join(run, 'predictions.json'), predictionText, 'create');
  writeJson(join(run, 'run.json'), { format_version: 1, scorer: scorerFor(!!input.questions[0]?.origin),
    ...input, created_at: new Date().toISOString() });
  const results = await executeRun(input, predictions, input.questions.length === 1 ? validated : undefined);
  function verifyDirectory() {
    const current = lstatSync(run, { throwIfNoEntry: false });
    if (!current?.isDirectory() || current.dev !== created.dev || current.ino !== created.ino ||
        originalPath !== realpathSync.native(run)) throw new ScoreDirectoryChanged('评分目录已变化。');
  }
  verifyDirectory();
  verifyInputs?.();
  verifyDirectory();
  writeJson(join(run, 'results.json'), results);
  return { run, questions: results.length, results: join(run, 'results.json') };
}

export function showResult(directory: string, id: string): unknown {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(id) || !Number.isSafeInteger(Number(id))) throw new Error('question_id 必须是非负整数。');
  const results = parseJson(readText(join(directory, 'results.json')));
  if (!Array.isArray(results)) throw new Error('逐题结果必须是 JSON 数组。');
  const result: unknown = results.find((row: unknown) => isRecord(row) && row.question_id === Number(id));
  if (result === undefined) throw new Error(`运行中没有 question_id ${id} 的结果。`);
  return result;
}
