import { createHash } from 'node:crypto';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { ChangeDocumentRef, ChangeDocumentType } from '../../semantic-core/src/changes/types.ts';
import { isPlainObject, type JsonObject } from '../../semantic-core/src/document.ts';
import { fileVersion, invalidMetadata } from '../../semantic-core/src/catalog/store-shared.ts';
import { knowledgeGenerations, mapReferences, namedKind, type ReadIdentity, type ReadSnapshot } from '../../semantic-core/src/catalog/knowledge-references.ts';

type Read = { seq: number; document: JsonObject; identities: ReadIdentity[]; names: Map<string, ReadIdentity> };
export type Reads = Map<string, Read | null>;
const digest = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const rows = (body: JsonObject): JsonObject[] => Array.isArray(body.items) ? body.items : [body];

// Check the original read at issuance and replay. Settlement after the fact
// cannot turn a pending definition into a valid update baseline.
function baselineDocument(body: JsonObject, row: JsonObject) {
  const { document } = row;
  if (!isPlainObject(document) || row.diagnostics || (row !== body && row.status !== 'ok')) return;
  if (Array.isArray(body.applying_changes) && body.applying_changes.some(change =>
    change.matched_documents.some((ref: ChangeDocumentRef) =>
      ref.type === (row.kind ?? body.kind) && ref.id === document.id))) return;
  return document;
}

// Keep document.id as the single visible ID of each complete object.
// Missing or damaged entries still need their outer locator.
export function readPresentation(body: JsonObject) {
  const compact = (row: JsonObject) => {
    if (!isPlainObject(row.document) || row.document.id !== row.id) return row;
    const { id, ...item } = row;
    return item;
  };
  return Array.isArray(body.items) ? { ...body, items: body.items.map(compact) } : compact(body);
}

// Store identities and target revision alongside the event. Old values come
// from the actual rendered result, including absence, nested values and arrays.
export function readReceipt<T extends JsonObject>(exec: ToolRunContext, args: JsonObject, body: T, snapshot: ReadSnapshot) {
  const generations = knowledgeGenerations(snapshot.changes);
  const identities: Record<string, ReadIdentity[]> = {};
  const session = exec.agent!.session.id;
  for (const row of rows(body)) {
    const document = baselineDocument(body, row);
    if (!document) continue;
    const original = snapshot.originals.get(document);
    if (!original || original.id !== row.id) continue;
    const identity = (type: ChangeDocumentType, id: string) => {
      const generation = generations.get(type + ':' + id);
      return { type, id, ...(generation && { generation }) };
    };
    // Only emitted full definitions need file identity. A same-content replacement
    // outside managed history must not inherit permission to delete the old file.
    const revision = fileVersion(original.source)?.revision;
    if (!revision) continue;
    const target = { ...identity((row.kind ?? body.kind) as ChangeDocumentType, row.id as string), revision };
    const ids: ReadIdentity[] = [target];
    mapReferences(structuredClone(original.document), (type, id) => {
      ids.push(identity(type, id));
      return id;
    });
    const hash = digest(session, exec.callId, target);
    const ref = 'r_' + String(parseInt(hash.slice(0, 13), 16) % 1e12).padStart(12, '0');
    if (Object.hasOwn(identities, ref)) throw new RangeError('读取引用冲突，请分开读取。');
    row.read_ref = ref;
    identities[ref] = ids;
  }
  const visible = readPresentation(body);
  if (body.items && Buffer.byteLength(JSON.stringify(visible)) > 64 * 1024) {
    throw new RangeError('Use a smaller page or ids batch, or a single id');
  }
  const checksum = digest(session, exec.callId, args, visible, identities);
  return { ...body, read_meta: { identities, checksum } };
}

export function collectReads(session: string, call: string, args: JsonObject, result: { seq: number; text: string; meta?: unknown },
  reads: Reads) {
  const body = JSON.parse(result.text.slice(result.text.lastIndexOf('\n') + 1));
  const meta = result.meta;
  const valid = isPlainObject(meta) && isPlainObject(meta.identities) &&
    meta.checksum === digest(session, call, args, body, meta.identities);
  for (const row of rows(body)) {
    const ref = row.read_ref;
    if (typeof ref !== 'string') continue;
    const duplicate = reads.has(ref);
    reads.set(ref, null);
    if (duplicate || !valid) continue;
    const baseline = baselineDocument(body, row);
    if (!baseline) continue;
    const identities = (meta.identities as Record<string, ReadIdentity[]>)[ref];
    const target = identities[0];
    if (target.id !== baseline.id || target.type !== (row.kind ?? body.kind)) continue;
    // Force exact IDs through the normal name resolver, even if a name has
    // since been reused. Only the new patch may introduce new references.
    const document = structuredClone(baseline);
    let index = 1;
    const names = new Map<string, ReadIdentity>();
    mapReferences(document, (type, displayed) => {
      const item = identities[index++];
      if (item.type !== type) throw new Error('Invalid read identity');
      names.set(type + ':' + displayed, item);
      return 'id:' + item.id;
    });
    if (index === identities.length) reads.set(ref, { seq: result.seq, document, identities, names });
  }
}

export function readPatch(args: JsonObject, reads: Reads | undefined, beforeSeq = Infinity, batchSubmit = false) {
  const { read_ref, proposal, column_patch, key, ...extra } = args;
  const fail = (message: string, path = '/read_ref'): never => {
    throw invalidMetadata('get_knowledge', path, message, 'READ_REFERENCE');
  };
  const deleting = batchSubmit && extra.operation === 'delete';
  if (deleting) {
    delete extra.operation;
    const invalid = Object.keys(extra)[0] ?? (proposal !== undefined ? 'proposal' : column_patch !== undefined ? 'column_patch' : undefined);
    if (invalid !== undefined) return fail('删除只传 operation=delete、read_ref、理由和证据，可附 key。', '/' + invalid);
  } else if (Object.keys(extra).length) {
    return fail('请移除 ' + Object.keys(extra).map(k => '/' + k).join('、') +
      '。read_ref 只附新 proposal 或 column_patch，目标不符请重新读取。');
  }
  if (!deleting && (proposal !== undefined) === (column_patch !== undefined)) {
    return fail('read_ref 只附一份新 proposal 或 column_patch，不另传目标、操作或原值。');
  }
  if (typeof read_ref !== 'string' || !/^r_[0-9]{12}$/u.test(read_ref)) return fail('请从完整读取回执复制 read_ref。');
  if (!reads) throw invalidMetadata('get_knowledge', '/read_ref', '无法核实本会话读取，请在原会话重试。', 'CANDIDATE_SESSION_UNAVAILABLE');
  const read = reads.get(read_ref);
  if (!read || read.seq >= beforeSeq) return fail('找不到在先且唯一的有效读取，请在本会话重新读取并核对 read_ref。');
  const { document, identities } = read;
  const { type: kind, id } = identities[0];
  const input: JsonObject = { ...(key !== undefined && { key }), kind, operation: 'update',
    [kind + '_id']: namedKind(kind) ? 'id:' + id : id };
  if (deleting) return { input: { ...input, operation: 'delete', before: document }, read: identities };
  if (proposal !== undefined) {
    if (!isPlainObject(proposal)) return fail('请传对象补丁。', '/proposal');
    input.proposal = structuredClone(proposal);
    input.before = Object.fromEntries(Object.keys(proposal).map(k => [k, Object.hasOwn(document, k) ? document[k] : null]));
  } else {
    const columns = document.columns;
    if (kind !== 'asset' || !Array.isArray(columns) || !Array.isArray(column_patch)) return fail('仅资产支持列补丁。', '/column_patch');
    input.column_patch = column_patch.map((item, i) => {
      const path = '/column_patch/' + i;
      if (!isPlainObject(item) || Object.hasOwn(item, 'before') || typeof item.property !== 'string') {
        return fail('请移除 before，仅传 name、property、after。', path);
      }
      const matches = columns.filter(c => c.name === item.name);
      if (matches.length !== 1) return fail('读取时列名缺失或重复。', path + '/name');
      return { ...item, before: Object.hasOwn(matches[0], item.property) ? matches[0][item.property] : null };
    });
  }
  // A structural edit often copies most of a displayed array. Preserve those
  // bindings across renames, but let explicitly selected new IDs through.
  const used = new Set([identities[0]]);
  const byId = new Map(identities.map(item => [item.type + ':' + item.id, item]));
  mapReferences(input, (type, value) => {
    const known = value.startsWith('id:') ? byId.get(type + ':' + value.slice(3)) : read.names.get(type + ':' + value);
    if (!known) return value;
    used.add(known);
    return 'id:' + known.id;
  });
  return { input, read: [...used] };
}
