import manifest from '../../semantic-core/schema/field-model.json' with { type: 'json' };
import { createModelPathResolver } from '../../semantic-core/src/model-path.ts';

export const fieldModel = manifest;
export const resolveFieldPath = createModelPathResolver(fieldModel);
export const semanticTypes = Object.fromEntries(fieldModel.semantic_types.map(({ id, label }) => [id, label]));

/**
 * The field contract vocabulary an assistant needs before it may propose a
 * field, so a proposal is shaped correctly on the first submission.
 */
export const fieldVocabulary = [
  `Contract ${fieldModel.schema_version}.`,
  `Document keys: ${fieldModel.groups.flatMap(({ fields }) => fields.map(({ path }) => path)).join(', ')}.`,
  `semantic_type must be one of: ${fieldModel.semantic_types.map(({ id, label }) => `${id} (${label})`).join(', ')}.`,
  'name is globally unique, aliases are for lookup only, and enum_values is used by enum fields only.',
].join(' ');
