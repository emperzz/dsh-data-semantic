import { relative } from 'node:path';
import { frozenCoverage, inspectDescriptions, publishDescriptions } from '../../semantic-eval/src/descriptions.ts';
import { MaterialSourceChanged } from '../../semantic-eval/src/material.ts';
import { frozenSemantic, inspectSemantic, publishSemantic, SemanticSourceError, type SemanticSource } from '../../semantic-eval/src/semantic.ts';
import { usesSemantic, type Strategy } from '../../semantic-eval/src/strategies.ts';
import type { readPlan } from '../../semantic-eval/src/batch.ts';
import type { MaintenanceAssignment } from '../../semantic-eval/src/maintenance-split.ts';
import type { managedEvaluationConfig } from './evaluation-config.ts';
import { EvaluationError } from './evaluation-control.ts';

type Plan = ReturnType<typeof readPlan>;
type Config = ReturnType<typeof managedEvaluationConfig>;
export type SemanticInput = (plan: Plan) => SemanticSource & { maintenance: MaintenanceAssignment };

function databaseRoot(config: Config, plan: Plan) {
  const dataset = [...config.datasets.values()].find(d => relative(d.dbRoot, plan.source.databases) === '');
  if (!dataset) throw new EvaluationError('material_source');
  return dataset.dbRoot;
}

export async function previewMaterial(strategy: Strategy, plan: Plan, config: Config, semantic: SemanticInput) {
  if (usesSemantic(strategy)) {
    try {
      const { maintenance, ...source } = semantic(plan);
      const { preview, material } = inspectSemantic(source, plan.snapshot);
      return { ...preview, usable: material.length > 0, maintenance };
    } catch (error) {
      if (error instanceof EvaluationError) throw error;
      if (error instanceof SemanticSourceError) throw new EvaluationError(error.code);
      throw new EvaluationError('semantic_source');
    }
  }
  const { preview } = await inspectDescriptions(databaseRoot(config, plan), plan.snapshot, plan.source.kind)
    .catch(() => { throw new EvaluationError('material_source'); });
  return { ...preview, usable: preview.coverage.columns[0] > 0, maintenance: undefined };
}

export async function freezeMaterial(strategy: Strategy, plan: Plan, config: Config, semantic: SemanticInput,
  version: string, maintenance?: MaintenanceAssignment) {
  try {
    if (usesSemantic(strategy)) {
      const { maintenance: current, ...source } = semantic(plan);
      if (JSON.stringify(current) !== JSON.stringify(maintenance)) throw new EvaluationError('material_stale', 409);
      publishSemantic(config.runRoot, source, plan.snapshot, version);
    } else await publishDescriptions(config.runRoot, databaseRoot(config, plan), plan.snapshot, version, plan.source.kind);
  } catch (error) {
    if (error instanceof MaterialSourceChanged) throw new EvaluationError('material_stale', 409);
    if (error instanceof EvaluationError) throw error;
    throw new EvaluationError('material_publish');
  }
}

export function frozenMaterial(strategy: Strategy, root: string, plan: Plan, version: string) {
  return usesSemantic(strategy) ? frozenSemantic(root, plan.snapshot, version) :
    { version, coverage: frozenCoverage(root, plan.snapshot, version) };
}
