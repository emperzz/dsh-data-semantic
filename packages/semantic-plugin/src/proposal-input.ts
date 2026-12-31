import { ToolArgsError, valueSchemaSpecToJsonSchema, type JsonSchemaNode, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { CHANGE_DOCUMENT_TYPES, generateUlid } from 'dsh-semantic-core';
import { proposalPayload } from '../../semantic-core/src/catalog/store-batch.ts';
import { parseColumnPatch } from '../../semantic-core/src/changes/column-patch.ts';
import { isPlainObject, type JsonObject } from '../../semantic-core/src/document.ts';
import { beforeParameter, columnPatchParameter } from './proposal-tool-parameters.ts';
import { mapReferences } from '../../semantic-core/src/catalog/knowledge-references.ts';

const referenceHelp = ' Fields/metrics: official name or ID, not alias. Resolve with id: or name:.';

export const readParameter = {
  type: 'string', description: 'get_knowledge. No kind, operation, target or before.',
} as const;

export const candidateParameter = {
  type: 'string',
  description: 'Successful preflight only.',
} as const;

export function definitionPayload(kind: 'field' | 'domain' | 'metric', operation: string | undefined, payload: JsonObject) {
  const draft = proposalPayload(kind, operation, payload, (path, message) => new ToolArgsError([path + ' ' + message]));
  const normalize = (doc: JsonObject) => kind === 'field' ? normalizeFieldCodes(doc) : doc;
  return draft.operation === 'create'
    ? { operation: draft.operation, document: newDefinition(normalize(draft.document)) }
    : { operation: draft.operation, documentId: draft.target, before: draft.before, proposal: normalize(draft.proposal as JsonObject) };
}

const aliasList = { type: 'array', items: { type: 'string' } } as const;
const aliasPatch: JsonSchemaNode = { oneOf: [aliasList, { type: 'null' }] };
export const metricConstantExample = '{"kind":"number","value":"+100"}';
const metricHelp = ' Composite: two distinct metrics. Row/formula decimal strings: ' +
  metricConstantExample + '. Aggregate and window: fields only.';
const metricInputs = { calculation: { type: 'object' }, formula: { type: 'object' } } as const;
const nullableObject: JsonSchemaNode = { oneOf: [{ type: 'object' }, { type: 'null' }] };
const metricPatch = { calculation: nullableObject, formula: nullableObject };
const enumValues: JsonSchemaNode = {
  type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['value'],
    properties: {
      value: { type: 'string', description: 'Keep leading zeros.' },
      label: { type: 'string' },
    },
  },
};

const enumPatch: JsonSchemaNode = { oneOf: [enumValues, { type: 'null' }] };

// Advertise the canonical spelling without making defineTool reject a whole batch
// before an entry can diagnose a bad reference or normalize integer codes.
export function withProposalSchema(tool: ToolDefinition): ToolDefinition {
  const properties = structuredClone(tool.parameters.properties) as Record<string, JsonSchemaNode>;
  const { field, proposal, fields, metric, metrics, entries } = properties;
  // Advertise the preferred array form on creates. Execution still validates
  // the complete input, including aliases, before handling individual entries.
  for (const member of [field, properties.domain, metric, fields?.items, metrics?.items]) {
    if (member?.properties?.aliases) member.properties.aliases = aliasList;
  }
  if (proposal && (field || properties.domain || metric)) {
    (proposal.properties ??= {}).aliases = aliasPatch;
    (properties.before.properties ??= {}).aliases = aliasPatch;
  }
  if (field) (field.properties ??= {}).enum_values = enumValues;
  if (field && proposal) (proposal.properties ??= {}).enum_values = enumPatch;
  if (fields?.items) (fields.items.properties ??= {}).enum_values = enumValues;
  if (metric) {
    Object.assign(metric.properties ??= {}, metricInputs);
    Object.assign(proposal.properties ??= {}, metricPatch);
  }
  if (metrics?.items) Object.assign(metrics.items.properties ??= {}, metricInputs);
  const parameters = { ...tool.parameters, properties };
  return {
    ...tool, description: tool.description + (tool.name === 'submit_domain_proposal' ? '' : referenceHelp) +
      (metric || metrics || entries ? metricHelp : ''),
    parameters: entries ? batchParameters(parameters, tool.name === 'submit_proposal_batch') : parameters,
    async execute(args, exec) {
      try {
        return await tool.execute(args, exec);
      } catch (error) {
        if (!(error instanceof ToolArgsError) || !isPlainObject(args)) throw error;
        if (properties.column_patch && args.column_patch !== undefined && args.read_ref === undefined) {
          const issue = parseColumnPatch(args.column_patch);
          if ('path' in issue) throw new ToolArgsError([...error.violations, issue.path + ' ' + issue.message]);
        }
        throw error;
      }
    },
  };
}

// Native ToolSchema parameters are JSON Schema. Keep references local to
// this declaration, outside defineTool's narrower execution schema.
function batchParameters(parameters: { properties: Record<string, JsonSchemaNode> }, submit: boolean) {
  const { properties } = parameters;
  const text = { type: 'string' };
  const common = { key: text, ...(submit && { rationale: text, evidence: { type: 'array' } }) };
  const branch = (shape: object, ...required: string[]) => ({
    type: 'object', additionalProperties: false, properties: { ...common, ...shape },
    required: [submit ? 'rationale' : 'key', ...required],
  });
  const proposal = { $ref: submit ? '#/$defs/proposal' : '#/properties/proposal' };
  const column = valueSchemaSpecToJsonSchema(columnPatchParameter);
  const readColumn = structuredClone(column);
  delete readColumn.description;
  delete readColumn.items!.properties!.before;
  const read = {
    ...branch({ read_ref: text, proposal, column_patch: readColumn }, 'read_ref'),
    oneOf: [{ required: ['proposal'] }, { required: ['column_patch'] }],
  };
  const explicit = {
    kind: { type: 'string', enum: CHANGE_DOCUMENT_TYPES }, operation: { type: 'string', enum: ['create', 'update'] },
    asset: { type: 'object' }, domain: { type: 'object' },
    metric: submit ? { type: 'object', properties: metricInputs } : { $ref: '#/properties/metric' },
    ...Object.fromEntries(CHANGE_DOCUMENT_TYPES.map(kind => [kind + '_id', text])),
    field: submit ? { type: 'object', properties: { enum_values: { $ref: '#/$defs/codes' } } } : { $ref: '#/properties/field' },
    before: submit ? { ...beforeParameter, properties: { aliases: aliasPatch } } : { $ref: '#/properties/before' },
    column_patch: submit ? column : { $ref: '#/properties/column_patch' }, proposal,
  };
  const items = { oneOf: [
    read,
    ...(submit ? [
      branch({ candidate_ref: text }, 'candidate_ref'),
      branch({ read_ref: text, operation: { const: 'delete' }, evidence: { type: 'array', minItems: 1 } },
        'read_ref', 'operation', 'evidence'),
    ] : []),
    branch(explicit, 'kind', 'operation', ...(submit ? ['key'] : [])),
  ] };
  return {
    ...parameters, properties: { ...properties, entries: { ...properties.entries, items } },
    ...(submit && { $defs: {
      codes: enumValues,
      proposal: { type: 'object', properties: {
        enum_values: { oneOf: [{ $ref: '#/$defs/codes' }, { type: 'null' }] }, aliases: aliasPatch, ...metricPatch,
      } },
    } }),
  };
}

function normalizeFieldCodes(document: JsonObject): JsonObject {
  const values = document.enum_values;
  if (!Array.isArray(values)) return document;
  return { ...document, enum_values: values.map(item =>
    isPlainObject(item) && Number.isSafeInteger(item.value) ? { ...item, value: String(item.value) } : item) };
}

const aliases = {
  description: 'String array.',
  oneOf: [
    aliasList,
    { type: 'object', additionalProperties: false, properties: { item: { type: 'string', required: true } } },
  ],
} as const;

export const createProperties = {
  id: { type: 'string', description: 'Use preflight to allocate a new ID.' },
  aliases,
} as const;

const importMember = {
  type: 'object', additionalProperties: true,
  properties: { id: { type: 'string', required: true }, aliases },
} as const;

export const importFields = { type: 'array', items: importMember,
  description: 'New fields with IDs. Required for joint creation.' } as const;
export const importMetrics = { type: 'array', items: importMember,
  description: 'Only new metrics reachable from asset columns. Omit independent KPIs.' } as const;

export function importCandidate(asset: JsonObject, fields: JsonObject[], metrics: JsonObject[] = []) {
  return { asset, fields: fields.map(field => normalizeFieldCodes(normalizeAliases(field))), metrics: metrics.map(normalizeAliases) };
}

// Apply the same envelope checks when reconstructing a preflight from session events.
export function preflightImport(input: {
  kind?: string; operation?: string; asset?: JsonObject; fields?: JsonObject[]; metrics?: JsonObject[];
}, assigned?: JsonObject) {
  const { kind, operation, asset, fields, metrics, ...extra } = input;
  if (kind !== 'asset' || operation !== 'create') {
    throw new ToolArgsError(['联合建档预检需要 kind=asset 和 operation=create。']);
  }
  if (Object.keys(extra).length) {
    throw new ToolArgsError(Object.keys(extra).map(key => `/${key} 不适用于联合预检。请传 kind=asset、operation=create、asset、fields 和可选的 metrics、include_candidate。`));
  }
  if (!asset || !fields) throw new ToolArgsError(['Joint creation requires asset and nonempty fields']);
  const pack = structuredClone(importCandidate(asset, fields, metrics));
  const labels = new Map<string, { kind: string; id: string }>();
  const diagnostics: { code: string; path: string; message: string }[] = [];
  for (const kind of ['field', 'metric'] as const) {
    for (const [i, member] of pack[`${kind}s`].entries()) {
      const label = member.id;
      if (typeof label !== 'string' || !label.startsWith('@')) continue;
      const path = `/${kind}s/${i}/id`;
      if (!/^@[\p{L}\p{N}_.-]{1,64}$/u.test(label)) {
        diagnostics.push({ code: 'INVALID_LOCAL_ID', path, message: '请在 @ 后使用 1–64 个字母、数字、点、下划线或短横线。' });
      } else if (labels.has(label)) {
        diagnostics.push({ code: 'DUPLICATE_LOCAL_ID', path, message: `包内临时标识 ${label} 重复。` });
      } else {
        const id = assigned ? assigned[label] : generateUlid(Date.now());
        if (typeof id !== 'string') throw new Error('Missing allocated ID');
        labels.set(label, { kind, id });
        pack[`${kind}s`][i] = { ...member, id };
      }
    }
  }
  function resolve(kind: string, value: string, path: string) {
    if (!value.startsWith('@')) return value;
    const ref = labels.get(value);
    if (ref?.kind === kind) return ref.id;
    diagnostics.push({ code: 'INVALID_LOCAL_REFERENCE', path, message: `未在本包声明 ${kind} 临时标识 ${value}。` });
    return value;
  }
  mapReferences(pack, resolve);
  return { pack, labels, diagnostics };
}

// Only the outer aliases of a new definition have this alternate spelling.
// References, conditions, evidence and update patches retain their exact shapes.
export function normalizeAliases(document: JsonObject): JsonObject {
  const { aliases } = document;
  return isPlainObject(aliases) && Object.keys(aliases).length === 1 && typeof aliases.item === 'string'
    ? { ...document, aliases: [aliases.item] } : document;
}

export function newDefinition(document: JsonObject, allocate = () => generateUlid(Date.now())): JsonObject {
  const draft = normalizeAliases(document);
  return Object.hasOwn(draft, 'id') ? draft : { ...draft, id: allocate() };
}

// Formal batches must reuse explicit IDs so replay cannot mint a different request.
export function prepareEntry(entry: JsonObject, prepare: (document: JsonObject) => JsonObject): JsonObject {
  const { operation, kind } = entry;
  if (kind === 'field' && operation === 'update' && isPlainObject(entry.proposal)) {
    return { ...entry, proposal: normalizeFieldCodes(entry.proposal) };
  }
  if (operation !== 'create' || (kind !== 'field' && kind !== 'domain' && kind !== 'metric')) return entry;
  const document = entry[kind];
  if (!isPlainObject(document)) return entry;
  return { ...entry, [kind]: prepare(kind === 'field' ? normalizeFieldCodes(document) : document) };
}
