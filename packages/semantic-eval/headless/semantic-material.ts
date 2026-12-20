import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DescriptionBinding } from './descriptions.ts';

export const semanticMount = '/bird-semantic.json';
export const semanticTools = {
  search_knowledge: 'Search published definitions by kind and one term such as physical table or column name, alias or keyword. Verify hits with get_knowledge.',
  get_knowledge: 'Read a published definition by kind and id, or use ids for 1–20 distinct IDs of the same kind. Retry too_large items individually.',
  resolve_knowledge_fields: 'Resolve 1–20 field terms with unique keys. Check candidate definitions and physical bindings.',
  match_metric: 'Match a derived metric scope. Pass parent_metric_ids and optional where in draft. Returns identical and broader registered scopes.',
};
export const semanticToolNames = Object.keys(semanticTools);
export type SemanticMaterial = {
  kind: 'asset' | 'field' | 'metric' | 'domain'; fileName: string; document: Record<string, unknown>;
}[];

export function loadSemantic({ file, sha256 }: DescriptionBinding): SemanticMaterial {
  const bytes = readFileSync(file);
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('semantic_digest');
  const documents = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(documents) || !documents.length) throw new Error('semantic_empty');
  return documents;
}
