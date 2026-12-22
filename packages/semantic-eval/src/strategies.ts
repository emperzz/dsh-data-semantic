// The declaration order is the presentation order. Only built-in contracts can be selected.
export const strategies = {
  A: { name: '基础工具', contract: 'basic' },
  B: { name: '额外文本资料', contract: 'nativeEvidence' },
  C: { name: '本地 Semantic 知识', contract: 'semantic' },
} as const;

export type Strategy = keyof typeof strategies;
type BasicStrategy = 'A';
type MaterialStrategy = Exclude<Strategy, BasicStrategy>;
export const strategyIds = Object.keys(strategies) as Strategy[];
export type ComparisonPair = { left: Strategy; right: Strategy };
export const comparisonPairs = strategyIds.flatMap((right, i) => strategyIds.slice(0, i).map(left => ({ left, right })));
export const defaultPair = comparisonPairs[0];

export function isStrategy(value: unknown): value is Strategy {
  return typeof value === 'string' && Object.hasOwn(strategies, value);
}

export function mapStrategies<T>(value: (id: Strategy) => T): Record<Strategy, T> {
  return Object.fromEntries(strategyIds.map(id => [id, value(id)])) as Record<Strategy, T>;
}

export function needsMaterial(id: Strategy): id is MaterialStrategy {
  return strategies[id].contract !== 'basic';
}

export function usesTextMaterials(id: Strategy) {
  return strategies[id].contract === 'nativeEvidence';
}

export function usesSemantic(id: Strategy) {
  return strategies[id].contract === 'semantic';
}

export type StrategySelection = { strategy: BasicStrategy; previewId?: never } |
  { strategy: MaterialStrategy; previewId: string };
export type StrategyBinding = { strategy: BasicStrategy; material_version: null } |
  { strategy: MaterialStrategy; material_version: string };
