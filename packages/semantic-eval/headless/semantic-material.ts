import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DescriptionBinding } from './descriptions.ts';

export const semanticMount = '/bird-semantic.json';
export const semanticTools = {
  search_knowledge: 'Find published candidates by kind and one table name, business term or alias. For columns use kind=field and queries (1–20 items with unique key and query) instead of query. Verify hits with get_knowledge.',
  get_knowledge: 'Read by kind and id or 1–20 distinct ids. Use expand=references for outgoing links, expand=referenced_by for uses. Both include roots and default to one level of summaries. For calculations use references with recursive=true and view=full. Follow via paths, pass next_cursor as cursor if truncated. Check unresolved. Read too_large by id alone.',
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
