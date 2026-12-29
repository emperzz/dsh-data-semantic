import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ToolArgsError } from '@deepseek-ai/dsh-tools';
import { PROPOSAL_KEYS } from 'dsh-semantic-core';
import type { JsonObject } from '../../semantic-core/src/document.ts';
import { boundId, mapReferences, type KnowledgeBinding } from '../../semantic-core/src/catalog/knowledge-references.ts';

type Import = { kind: 'asset'; operation: 'create'; asset: JsonObject; fields: JsonObject[]; metrics?: JsonObject[] };
type Source = { seq: number; input: Import; bindings: KnowledgeBinding[] };
export type Repairs = Map<string, Source | null>;

// Only a full failed attempt can be a source. Further corrections are cumulative
// against that same input, so verification never depends on a chain of drafts.
export function repairReference(session: string, call: string, args: JsonObject, receipt: JsonObject) {
  return 'f_' + createHash('sha256').update(JSON.stringify([session, call, args, receipt])).digest('hex').slice(0, 24);
}

export function collectRepair(repairs: Repairs, session: string, call: string, args: JsonObject, body: JsonObject, seq: number) {
  const { repair_ref, ...receipt } = body;
  if (typeof repair_ref !== 'string') return;
  const duplicate = repairs.has(repair_ref);
  repairs.set(repair_ref, null);
  if (duplicate || receipt.ok !== false || !Array.isArray(receipt.diagnostics) || !receipt.diagnostics.length ||
      !Array.isArray(receipt.bindings) || receipt.candidate_ref !== undefined || args.repair_ref !== undefined || args.kind !== 'asset' || args.operation !== 'create' ||
      !args.asset || !Array.isArray(args.fields) || repairReference(session, call, args, receipt) !== repair_ref) return;
  const { include_candidate, ...input } = args;
  repairs.set(repair_ref, { seq, input: input as Import, bindings: receipt.bindings });
}

function invalid(path: string, message: string): never {
  throw new ToolArgsError([path + ' ' + message]);
}

export function repairImport(args: JsonObject, repairs?: Repairs, beforeSeq = Infinity) {
  const { repair_ref, remove = [], fields = [], metrics = [], asset_patch = {}, ...extra } = args;
  const source = typeof repair_ref === 'string' && repairs?.get(repair_ref);
  if (!source || source.seq >= beforeSeq) invalid('/repair_ref', '找不到本会话在先的完整失败联合预检，请重新整包预检。');
  for (const key of Object.keys(extra)) invalid('/' + key, '请移除。repair_ref 只配合 remove、fields、metrics、asset_patch。');
  const original = source.input;
  const asset = { ...original.asset };
  for (const [key, value] of Object.entries(asset_patch as JsonObject)) {
    if (!(PROPOSAL_KEYS.asset as readonly string[]).includes(key)) invalid('/asset_patch/' + key, '只可修改资产非身份属性。');
    if (value === null) delete asset[key];
    else asset[key] = value;
  }
  const edits = new Map<unknown, JsonObject | null>();
  const removed = new Set<string>();
  function edit(id: unknown, path: string, replacement: JsonObject | null, type?: 'fields' | 'metrics') {
    if (edits.has(id)) invalid(path, '同一成员只能移除或替换一次。');
    const matches = (['fields', 'metrics'] as const).flatMap(k => (original[k] ?? []).filter(m => m.id === id).map(() => k));
    if (matches.length !== 1 || (type && matches[0] !== type)) {
      invalid(path, '请用原包唯一的同类 ID 或 @标识。新增、歧义或改 ID 请完整预检。');
    }
    if (!replacement) removed.add(matches[0] + ':' + id);
    edits.set(id, replacement);
  }
  (remove as string[]).forEach((id, i) => edit(id, '/remove/' + i, null));
  for (const [type, replacements] of [['fields', fields], ['metrics', metrics]] as const) {
    (replacements as JsonObject[]).forEach((m, i) => edit(m.id, '/' + type + '/' + i + '/id', m, type));
  }
  const apply = (members: JsonObject[]) => members.flatMap<JsonObject>(m => edits.has(m.id) ? edits.get(m.id) ?? [] : m);
  const input = { ...original, asset, fields: apply(original.fields), ...(original.metrics && { metrics: apply(original.metrics) }) };
  // A concurrent publication must not turn a removed draft into a reused
  // dependency. Local @ references are already checked by preflightImport.
  if (removed.size) mapReferences(structuredClone(input), (kind, value, path) => {
    if (!value.startsWith('@') && removed.has(kind + 's:' + value.replace(/^id:/u, ''))) {
      invalid(path, '仍引用已移除成员，请核对并修改绑定。');
    }
    return value;
  });
  if (isDeepStrictEqual(input, original)) invalid('/repair_ref', '没有实际修正，请按诊断更改，勿原样重试。');
  return { original, input, bindings: source.bindings };
}

// A reused spelling must not silently select a new published dependency.
export function checkRepairBindings(pack: JsonObject, previous: KnowledgeBinding[], current: KnowledgeBinding[]) {
  if (!previous.length) return;
  mapReferences(structuredClone(pack), (type, value, path) => {
    const id = boundId(type, value, previous);
    const prior = previous.find(b => b.type === type && b.id === id);
    if (prior && (boundId(type, value, current) !== prior.id ||
        !current.some(b => b.type === type && b.id === prior.id && b.deletion === prior.deletion))) {
      invalid(path, '原依赖身份已变化，请重新核实并用明确 ID 完整预检。');
    }
    return value;
  });
}
