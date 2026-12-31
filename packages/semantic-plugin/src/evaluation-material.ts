import { relative } from 'node:path';
import { inspectDescriptions } from '../../semantic-eval/src/descriptions.ts';
import { inspectSemantic, SemanticSourceError, type SemanticSource } from '../../semantic-eval/src/semantic.ts';
import { usesSemantic, type Strategy } from '../../semantic-eval/src/strategies.ts';
import type { readPlan } from '../../semantic-eval/src/batch.ts';
import type { managedEvaluationConfig } from './evaluation-config.ts';
import { EvaluationError } from './evaluation-control.ts';

type Plan = ReturnType<typeof readPlan>;
type Config = ReturnType<typeof managedEvaluationConfig>;
export type SemanticInput = (plan: Plan) => SemanticSource;

async function inspect(strategy: Strategy, plan: Plan, config: () => Config, semantic: SemanticInput,
  previous?: ReturnType<typeof inspectSemantic>) {
  if (usesSemantic(strategy)) {
    try {
      const result = inspectSemantic(semantic(plan), previous);
      return { ...result, usable: result.material.documents.length > 0 };
    } catch (error) {
      if (error instanceof EvaluationError) throw error;
      if (error instanceof SemanticSourceError) throw new EvaluationError(error.code);
      throw new EvaluationError('semantic_source');
    }
  }
  const dataset = [...config().datasets.values()].find(d => relative(d.dbRoot, plan.source.databases) === '');
  if (!dataset) throw new EvaluationError('material_source');
  const { preview, material, datasetDigest } = await inspectDescriptions(dataset.dbRoot, plan.snapshot, plan.source.kind)
    .catch(() => { throw new EvaluationError('material_source'); });
  if (datasetDigest !== plan.source.digest) throw new EvaluationError('maintenance_source');
  return { preview, material, usable: preview.coverage.columns[0] > 0 };
}

export async function previewMaterial(strategy: Strategy, plan: Plan, config: Config, semantic: SemanticInput) {
  const { preview, usable } = await inspect(strategy, plan, () => config, semantic);
  return { ...preview, usable };
}

export function requireMaterial(strategy: Strategy, usable: boolean) {
  if (!usable) throw new EvaluationError(usesSemantic(strategy) ? 'semantic_empty' : 'material_empty');
}

export function answerMaterials(config: () => Config, semantic: SemanticInput) {
  let previous: ReturnType<typeof inspectSemantic> | undefined;
  return async (plan: Extract<Plan, { execution: object }>) => {
    const { strategy } = plan.execution;
    const current = await inspect(strategy, plan, config, semantic, previous);
    requireMaterial(strategy, current.usable);
    if ('inventory' in current) previous = current;
    return current.material;
  };
}
