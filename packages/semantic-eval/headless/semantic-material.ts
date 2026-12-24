import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DescriptionBinding } from './descriptions.ts';

export const semanticMount = '/bird-semantic.json';
export const semanticTools = {
  search_knowledge: 'Find published candidates by kind and one table name, business term or alias. Verify hits with get_knowledge.',
  get_knowledge: 'Read by kind and id or 1–20 distinct ids. For asset columns use expand=bindings. For asset or metric calculations use expand=dependencies. Follow via, pass next_cursor as cursor if truncated. Read too_large by id alone.',
  resolve_knowledge_fields: 'Batch 1–20 column names or business terms with unique keys. Verify field definitions and column roles even for exact hits.',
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
