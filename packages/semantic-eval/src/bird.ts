import { readFileSync } from 'node:fs';

export type ScoringQuestion = {
  question_id: number;
  db_id: string;
  SQL: string;
  evidence: string;
  difficulty: string;
  origin?: { file: string; record: number; split: 'test' | 'fewshot' };
};

export type Submission = { abstain: true } | { database_id: string; sql: string };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readText(file: string): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
}

export function parseJson(text: string): unknown {
  return JSON.parse(text.replace(/^\uFEFF/u, ''));
}

export function scoringQuestions(data: unknown): ScoringQuestion[] {
  if (!Array.isArray(data)) throw new Error('BIRD 题目必须是 JSON 数组。');
  const seen = new Set<number>();
  return data.map((value: unknown, index) => {
    if (!isRecord(value) || typeof value.question_id !== 'number' || !Number.isSafeInteger(value.question_id) || value.question_id < 0 ||
        typeof value.db_id !== 'string' || !/^[^/\\\0:]+$/u.test(value.db_id) || value.db_id === '.' || value.db_id === '..' ||
        typeof value.SQL !== 'string' || !value.SQL.trim() || typeof value.evidence !== 'string' ||
        typeof value.difficulty !== 'string' || !value.difficulty.trim()) {
      throw new Error(`BIRD 题目第 ${index + 1} 项的评分字段无效。`);
    }
    const { question_id, db_id, SQL, evidence, difficulty } = value;
    if (seen.has(question_id)) throw new Error(`BIRD question_id 重复（${question_id}）。`);
    seen.add(question_id);
    const origin = value.origin;
    if (origin === undefined) return { question_id, db_id, SQL, evidence, difficulty };
    if (!isRecord(origin) || Object.keys(origin).length !== 3 || typeof origin.file !== 'string' ||
        origin.file !== 'examples/' + db_id + '.json' || !Number.isSafeInteger(origin.record) ||
        typeof origin.record !== 'number' || origin.record < 1 || (origin.split !== 'test' && origin.split !== 'fewshot') ||
        evidence !== '') throw new Error('题目来源无效。');
    return { question_id, db_id, SQL, evidence, difficulty,
      origin: { file: origin.file, record: origin.record, split: origin.split } };
  });
}

export function loadDataset(file: string): { prompts: { question: string }[]; questions: ScoringQuestion[] } {
  return parseDataset(readText(file));
}

export function parseDataset(text: string): { prompts: { question: string }[]; questions: ScoringQuestion[] } {
  const data = parseJson(text);
  if (!Array.isArray(data)) throw new Error('BIRD Dev 必须是 JSON 数组。');
  const prompts = data.map((value: unknown, index) => {
    if (!isRecord(value) || typeof value.question !== 'string' || !value.question.trim()) {
      throw new Error(`BIRD 题目第 ${index + 1} 项的 question 无效。`);
    }
    value.evidence ??= '';
    delete value.origin; // BIRD input cannot opt into another dataset's scoring profile.
    return { question: value.question };
  });
  return { prompts, questions: scoringQuestions(data) };
}

export function parsePredictions(text: string, questions: ScoringQuestion[]): Record<string, unknown> {
  const data = parseJson(text);
  if (!isRecord(data)) throw new Error('预测必须是以 question_id 为键的 JSON 对象。');
  const ids = new Set(questions.map(({ question_id }) => String(question_id)));
  const unknown = Object.keys(data).find((id) => !ids.has(id));
  if (unknown !== undefined) throw new Error(`预测包含未知 question_id（${JSON.stringify(unknown)}）。`);
  return data;
}

export function submission(value: unknown): Submission | undefined {
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length === 1 && value.abstain === true) return { abstain: true };
  if (keys.length === 2 && typeof value.database_id === 'string' && value.database_id.trim() &&
      typeof value.sql === 'string' && value.sql.trim()) {
    return { database_id: value.database_id, sql: value.sql };
  }
  return undefined;
}
