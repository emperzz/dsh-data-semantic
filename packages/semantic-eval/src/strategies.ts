// The declaration order is the presentation order. Only built-in contracts can be selected.
export const strategies = {
  A: { name: '基础工具', action: '基础工具', contract: 'basic' },
  B: { name: '可查原生说明', action: '可读原生说明', contract: 'native' },
  C: { name: '原生说明 + 题目提示', action: '原生说明 + 题目提示', contract: 'nativeEvidence' },
} as const;

export type Strategy = keyof typeof strategies;
type DescriptionStrategy = {
  [Id in Strategy]: typeof strategies[Id]['contract'] extends 'native' | 'nativeEvidence' ? Id : never
}[Strategy];
type BasicStrategy = Exclude<Strategy, DescriptionStrategy>;
export const strategyIds = Object.keys(strategies) as Strategy[];
export type ComparisonPair = { left: Strategy; right: Strategy };
export const comparisonPairs = strategyIds.flatMap((right, i) => strategyIds.slice(0, i).map(left => ({ left, right })));
export const defaultPair = comparisonPairs[0];
// Description tickets issued before explicit strategy binding are valid for B only.
export const nativeStrategy = 'B' satisfies DescriptionStrategy;

export function isStrategy(value: unknown): value is Strategy {
  return typeof value === 'string' && Object.hasOwn(strategies, value);
}

export function mapStrategies<T>(value: (id: Strategy) => T): Record<Strategy, T> {
  return Object.fromEntries(strategyIds.map(id => [id, value(id)])) as Record<Strategy, T>;
}

export function needsDescriptions(id: Strategy): id is DescriptionStrategy {
  return strategies[id].contract === 'native' || strategies[id].contract === 'nativeEvidence';
}

export function usesQuestionEvidence(id: Strategy) {
  return strategies[id].contract === 'nativeEvidence';
}

export type StrategySelection = { strategy: BasicStrategy; previewId?: never } |
  { strategy: DescriptionStrategy; previewId: string };
export type StrategyBinding = { strategy: BasicStrategy; material_version: null } |
  { strategy: DescriptionStrategy; material_version: string };
