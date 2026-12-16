import { generateUlid } from 'dsh-semantic-core';
import { isPlainObject, type JsonObject } from '../../semantic-core/src/document.ts';

const aliases = {
  description: 'Use an array of strings, even for one alias.',
  oneOf: [
    { type: 'array', items: { type: 'string' } },
    { type: 'object', additionalProperties: false, properties: { item: { type: 'string', required: true } } },
  ],
} as const;

export const createProperties = {
  id: { type: 'string', description: 'Reuse the ID from preflight. Omit for a new host-assigned ID.' },
  aliases,
} as const;

const importMember = {
  type: 'object', additionalProperties: true,
  properties: { id: { type: 'string', required: true }, aliases },
} as const;

export const importFields = { type: 'array', items: importMember,
  description: 'At least one complete new field with explicit id. Reference existing definitions by ID only.' } as const;
export const importMetrics = { type: 'array', items: importMember,
  description: 'Complete new metrics with explicit IDs. Use [] for a field-only import.' } as const;

export function importCandidate(asset: JsonObject, fields: JsonObject[], metrics: JsonObject[]) {
  return { asset, fields: fields.map(normalizeAliases), metrics: metrics.map(normalizeAliases) };
}

// Only the outer aliases of a new definition have this alternate spelling.
// References, conditions, evidence and update patches retain their exact shapes.
export function normalizeAliases(document: JsonObject): JsonObject {
  const { aliases } = document;
  return isPlainObject(aliases) && Object.keys(aliases).length === 1 && typeof aliases.item === 'string'
    ? { ...document, aliases: [aliases.item] } : document;
}

export function newDefinition(document: JsonObject): JsonObject {
  const draft = normalizeAliases(document);
  return Object.hasOwn(draft, 'id') ? draft : { ...draft, id: generateUlid(Date.now()) };
}

// Formal batches must reuse explicit IDs so replay cannot mint a different request.
export function prepareEntry(entry: JsonObject, prepare: (document: JsonObject) => JsonObject): JsonObject {
  const { operation, kind } = entry;
  if (operation !== 'create' || (kind !== 'field' && kind !== 'domain' && kind !== 'metric')) return entry;
  const document = entry[kind];
  return isPlainObject(document) ? { ...entry, [kind]: prepare(document) } : entry;
}
