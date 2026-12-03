import manifest from '../../semantic-core/schema/field-model.json' with { type: 'json' };
import { createModelPathResolver } from '../../semantic-core/src/model-path.ts';

export const fieldModel = manifest;
export const resolveFieldPath = createModelPathResolver(fieldModel);
export const semanticTypes = Object.fromEntries(fieldModel.semantic_types.map(({ id, label }) => [id, label]));
