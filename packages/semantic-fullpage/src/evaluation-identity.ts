import type { EvaluationBatch, EvaluationResult } from '../../semantic-plugin/src/evaluation-api.ts';

export const activeQuestions = (ids: number[]) => '正在处理 #' + ids.join('、#');
export const shortId = (id: string) => id.replace(/^(batch|exec)-/u, '').slice(0, 8);
export const scopeId = (result: EvaluationResult) => result.resultId.startsWith('exec-') ? result.batchIds[0] : result.resultId;
export const roundLabel = (id: string) => id.startsWith('batch-') ? '全量固定批次 ' + shortId(id) : '轮次 ' + id.slice(-8);
export const batchLabel = (batch: EvaluationBatch) =>
  (batch.roundId ? roundLabel(batch.roundId) + ' · 批次 ' : '固定批次 ') + shortId(batch.batchId) +
  (batch.planned ? ' · ' + batch.planned + ' 题' : '');
export const timeLabel = (time?: string) => time ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : '';

// The batch list is in reverse allocation order. Never substitute a later
// batch's timestamp if the first frozen plan is unavailable.
export function roundTimes(batches: EvaluationBatch[]) {
  const times = new Map<string, string>();
  for (const batch of batches) {
    const date = timeLabel(batch.createdAt);
    times.set(batch.roundId ?? batch.batchId, date && (batch.roundId ? ' · 首批 ' : ' · 创建 ') + date);
  }
  return times;
}

export function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // Plain HTTP on a LAN still provides getRandomValues.
  const parts = Array.from(crypto.getRandomValues(new Uint16Array(8)), n => n.toString(16).padStart(4, '0'));
  return [parts[0] + parts[1], parts[2], parts[3], parts[4], parts.slice(5).join('')].join('-');
}
