import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord, parseJson, readText, scoringQuestions, type ScoringQuestion } from './inputs.ts';

export type DatasetKind = 'bird-dev' | 'kaggledbqa';

// Pinned release order, independent of the filesystem and of the optional split ordering.
export const kaggleDatabases = ['TheHistoryofBaseball', 'WorldSoccerDataBase', 'StudentMathScore', 'WhatCDHipHop',
  'Pesticide', 'USWildFires', 'GreaterManchesterCrime', 'GeoNuclearData'];
export const kaggleTotal = 272;
export const kaggleTest = 185;

export function completeCandidates(ids: (string | null)[], kind: DatasetKind) {
  return kind === 'kaggledbqa' ? ids.length === kaggleDatabases.length && kaggleDatabases.every(id => ids.includes(id))
    : ids.length === 11;
}

export const kaggleExamples = kaggleDatabases.flatMap(db => ['', '_test', '_fewshot'].map(suffix =>
  'examples/' + db + suffix + '.json'));

export function datasetKind(path: string): DatasetKind {
  return lstatSync(path).isDirectory() ? 'kaggledbqa' : 'bird-dev';
}

// The single BIRD JSON and the KaggleDBQA examples directory are both private inputs.
// Bind every file, including both split lists, even when only one question is selected.
export function datasetInput(path: string) {
  const kind = datasetKind(path);
  if (kind === 'bird-dev') return { kind, text: readText(path) };
  const files = new Map<string, string>();
  for (const name of kaggleExamples) {
    const file = join(path, name.slice('examples/'.length));
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('KaggleDBQA 题集文件无效。');
    files.set(name, readText(file));
  }
  return { kind, text: JSON.stringify([...files]), files };
}

function parseBirdDev(text: string): { prompts: { question: string }[]; questions: ScoringQuestion[] } {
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

export function readDataset(path: string) {
  const input = datasetInput(path);
  const { kind, text } = input;
  if (input.kind === 'bird-dev') return { kind, text, ...parseBirdDev(text) };
  const { files } = input;
  const prompts: { question: string }[] = [];
  const questions: ScoringQuestion[] = [];
  let tests = 0;
  for (const db_id of kaggleDatabases) {
    function rows(suffix: string) {
      const values = parseJson(files.get('examples/' + db_id + suffix + '.json')!);
      if (!Array.isArray(values) || !values.length) throw new Error('KaggleDBQA 题集为空或格式无效。');
      return values.map(row => {
        if (!isRecord(row) || row.db_id !== db_id || typeof row.question !== 'string' || !row.question.trim() ||
            typeof row.query !== 'string' || !row.query.trim()) throw new Error('KaggleDBQA 题目或参考 SQL 无效。');
        return { question: row.question, SQL: row.query, key: JSON.stringify([row.question, row.query]) };
      });
    }
    const membership = new Map<string, 'test' | 'fewshot'>();
    for (const split of ['test', 'fewshot'] as const) {
      for (const { key } of rows('_' + split)) {
        if (membership.has(key)) throw new Error('KaggleDBQA 划分中有重复题目。');
        membership.set(key, split);
        if (split === 'test') tests++;
      }
    }
    for (const [index, { question, SQL, key }] of rows('').entries()) {
      const split = membership.get(key);
      if (!split) throw new Error('KaggleDBQA 完整题集与划分不一致。');
      membership.delete(key);
      prompts.push({ question });
      questions.push({ question_id: questions.length, db_id, SQL, evidence: '', difficulty: '未标注',
        origin: { file: 'examples/' + db_id + '.json', record: index + 1, split } });
    }
    if (membership.size) throw new Error('KaggleDBQA 划分中存在额外题目。');
  }
  if (questions.length !== kaggleTotal || tests !== kaggleTest) throw new Error('KaggleDBQA 题集或划分数量不符。');
  return { kind, text, prompts, questions };
}
