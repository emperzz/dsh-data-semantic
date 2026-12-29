import { createHash } from 'node:crypto';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { JsonObject } from '../../semantic-core/src/document.ts';
import { invalidMetadata } from '../../semantic-core/src/catalog/store-shared.ts';
import { boundId, namedKind, restoreReferences, type BoundProposal, type KnowledgeBinding } from '../../semantic-core/src/catalog/knowledge-references.ts';
import { readPatch, type Reads } from './read-reference.ts';
import { newDefinition, preflightImport, prepareEntry } from './proposal-input.ts';

type Shape = 'single' | 'batch' | 'import';
type Candidate = { shape: Shape; payload: JsonObject; bindings: KnowledgeBinding[]; read?: BoundProposal['read'] };

// Bind both sides of the event pair, including the actual post-normalization
// intent. An update always replays the patch, never its projected document.
function reference(session: string, call: string, shape: Shape, input: JsonObject, payload: JsonObject, receipt: JsonObject) {
  return 'c_' + createHash('sha256').update(JSON.stringify([session, call, shape, input, payload, receipt])).digest('hex').slice(0, 24);
}

export function referencedReceipt<T extends JsonObject>(exec: ToolRunContext, shape: Shape, input: JsonObject,
  payload: JsonObject, receipt: T) {
  if (receipt.ok !== true) return receipt;
  return { ...receipt, candidate_ref: reference(exec.agent!.session.id, exec.callId, shape, input, payload, receipt) };
}

export function collectCandidates(session: string, call: string, args: JsonObject, body: JsonObject,
  wanted: Set<string>, found: Candidates, reads: Reads, seq: number) {
  const { include_candidate, entries, ...single } = args;
  const shape = entries !== undefined ? 'batch' : single.fields !== undefined ? 'import' : 'single';
  const inputs = shape === 'batch' ? entries : [single];
  const items = shape === 'batch' ? body.items : [body];
  if (!Array.isArray(inputs) || !Array.isArray(items) || inputs.length !== items.length ||
      (shape === 'batch' && Object.keys(single).length)) return;
  const keys = new Set(inputs.map(input => input.key));
  if (keys.size !== inputs.length) return;
  for (const [i, item] of items.entries()) {
    try {
      const { candidate_ref: ref, ...receipt } = item;
      if (!wanted.has(ref)) continue;
      const duplicate = found.has(ref);
      found.set(ref, null);
      if (duplicate || receipt.ok !== true || receipt.diagnostics.length ||
          !!receipt.candidate !== !!include_candidate) continue;
      const input = inputs[i];
      let payload: JsonObject;
      let read: BoundProposal['read'];
      if (shape === 'import') {
        const { pack, diagnostics } = preflightImport(input, receipt.local_ids ?? {});
        if (diagnostics.length) continue;
        payload = pack;
      } else {
        if (input.key !== receipt.key) continue;
        if (input.read_ref !== undefined) {
          const patch = readPatch(input, reads, seq);
          read = patch.read;
          payload = prepareEntry(patch.input, newDefinition);
        } else {
          payload = prepareEntry(input, document => newDefinition(document, () => receipt.document.id));
          if (input.operation === 'update' && !namedKind(input.kind)) {
            read = [{ ...receipt.document, generation: receipt.generation }];
          }
        }
      }
      if (Array.isArray(receipt.bindings) && reference(session, call, shape, input, payload, receipt) === ref) {
        found.set(ref, { shape, read, bindings: receipt.bindings, payload: restoreReferences(payload, receipt.bindings) });
      }
    } catch {
      // One lost source must not discard later independent preflights.
      continue;
    }
  }
}

export type Candidates = Map<string, Candidate | null>;
export type ProposalGuard = (exec: ToolRunContext, args: JsonObject) => string | undefined;

export function candidateResolver(exec: ToolRunContext, found: Candidates | undefined, reads: Reads | undefined, guard?: ProposalGuard) {
  return (args: JsonObject): BoundProposal => {
    const fail = (message: string, code = 'CANDIDATE_REFERENCE'): never => {
      throw invalidMetadata(exec.name, '/candidate_ref', message + ' 请回查原变更，未受理时在本会话重新预检。', code);
    };
    const batch = exec.name === 'submit_proposal_batch';
    const preview = exec.name === 'validate_knowledge_candidate';
    const assetTool = exec.name === 'submit_asset_proposal';
    const { candidate_ref, rationale, evidence, ...target } = args;
    const metadata = { rationale, ...(evidence !== undefined && { evidence }) };
    const authorize = (input: JsonObject) => {
      exec.signal.throwIfAborted();
      const denial = guard?.(exec, batch || (preview && input.key !== undefined) ? { entries: [input] } : input);
      if (denial !== undefined) throw invalidMetadata(exec.name, args.read_ref !== undefined ? '/read_ref' : '/candidate_ref',
        denial || '当前范围不允许提交该候选。', 'CANDIDATE_SCOPE');
    };
    if (args.read_ref !== undefined) {
      const { request_id, replaces, ...source } = target;
      if (candidate_ref !== undefined || (!assetTool && (request_id !== undefined || replaces !== undefined)) ||
          (!batch && !preview && target.key !== undefined) || (preview && (rationale !== undefined || evidence !== undefined))) {
        throw invalidMetadata(exec.name, '/read_ref', '读取引用不可混入其他提交参数。', 'READ_REFERENCE');
      }
      const { input, read } = readPatch(source, reads);
      const prepared = prepareEntry(input, newDefinition);
      if (preview) {
        authorize(prepared);
        return { input: prepared, read };
      }
      const { kind, ...content } = prepared;
      if (!batch && exec.name !== 'submit_' + kind + '_proposal') {
        throw invalidMetadata(exec.name, '/read_ref', '读取对象与工具类型不一致。', 'READ_REFERENCE');
      }
      const expanded = { ...(batch && { kind }), ...content, ...metadata,
        ...(request_id !== undefined && { request_id }), ...(replaces !== undefined && { replaces }) };
      authorize(expanded);
      return { input: expanded, read };
    }
    if (typeof candidate_ref !== 'string' || !/^c_[a-f0-9]{24}$/u.test(candidate_ref)) return fail('candidate_ref 格式无效。');
    if (!found) return fail('无法核实当前会话的 candidate_ref。', 'CANDIDATE_SESSION_UNAVAILABLE');
    const candidate = found.get(candidate_ref);
    if (!candidate) return fail('找不到本会话先前匹配的成功预检 candidate_ref。');
    const { payload, shape, bindings, read } = candidate;
    let expanded: JsonObject;
    if (exec.name === 'submit_proposal_batch') {
      if (shape === 'import' || (shape === 'batch' && target.key !== payload.key && target.key !== candidate_ref) || Object.keys(target).length !== 1) {
        return fail('请按原 key 使用对应的 candidate_ref，不要混入候选正文。');
      }
      expanded = { ...payload, key: target.key, ...metadata };
    } else if (exec.name === 'submit_asset_proposal' && shape === 'import') {
      if (Object.keys(target).some(k => k !== 'operation' || target.operation !== 'create')) {
        return fail('请单独使用整包 candidate_ref。');
      }
      expanded = { ...payload, ...metadata };
    } else {
      const { kind, operation, key, ...content } = payload;
      const asset = kind === 'asset';
      const tool = 'submit_' + kind + '_proposal';
      const id = kind + '_id';
      const requested = target[id];
      const targetId = namedKind(kind) && typeof requested === 'string' ? boundId(kind, requested, bindings) : requested;
      const allowed = new Set(['operation', ...(operation === 'update' ? [id] : []),
        ...(asset && operation === 'update' ? ['request_id', 'replaces'] : [])]);
      if (shape === 'import' || exec.name !== tool || (target.operation !== undefined && target.operation !== operation) ||
          (requested !== undefined && targetId !== content[id]) || Object.keys(target).some(key => !allowed.has(key))) {
        return fail('candidate_ref 与工具、操作或目标不符，或混入了候选正文。');
      }
      expanded = { ...target, operation, ...content, ...metadata };
    }
    authorize(expanded);
    return { input: expanded, bindings, read };
  };
}
