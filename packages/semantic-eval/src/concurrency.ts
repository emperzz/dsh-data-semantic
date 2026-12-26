export const maxConcurrentQuestions = 8;

export function validConcurrency(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxConcurrentQuestions;
}
