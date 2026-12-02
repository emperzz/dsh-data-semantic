import type { ModelManifest } from '../../semantic-core/src/model-manifest.ts';
import { createModelPathResolver } from '../../semantic-core/src/model-path.ts';

declare const __SEMANTIC_ASSET_MODEL__: ModelManifest;

export const assetModel = __SEMANTIC_ASSET_MODEL__;
export const resolveAssetPath = createModelPathResolver(assetModel);
