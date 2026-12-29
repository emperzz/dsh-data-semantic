import { createHash } from 'node:crypto';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { JsonObject } from '../../semantic-core/src/document.ts';
import { invalidMetadata } from '../../semantic-core/src/catalog/store-shared.ts';
import { boundId, namedKind, restoreReferences, type BoundProposal, type KnowledgeBinding } from '../../semantic-core/src/catalog/knowledge-references.ts';
import { newDefinition, preflightImport, prepareEntry } from './proposal-input.ts';

type Shape = 'single' | 'batch' | 'import';
type Candidate = { shape: Shape; payload: JsonObject; bindings: KnowledgeBinding[] };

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
  wanted: Set<string>, found: Map<string, Candidate>) {
  const { include_candidate, entries, ...single } = args;
  const shape = entries !== undefined ? 'batch' : single.fields !== undefined ? 'import' : 'single';
  const inputs = shape === 'batch' ? entries : [single];
  const items = shape === 'batch' ? body.items : [body];
  if (!Array.isArray(inputs) || !Array.isArray(items) || inputs.length !== items.length ||
      (shape === 'batch' && Object.keys(single).length)) return;
  const keys = new Set(inputs.map(input => input.key));
  if (keys.size !== inputs.length) return;
  for (const [i, item] of items.entries()) {
    const { candidate_ref: ref, ...receipt } = item;
    if (!wanted.has(ref) || receipt.ok !== true || receipt.diagnostics.length ||
        !!receipt.candidate !== !!include_candidate) continue;
    const input = inputs[i];
    let payload: JsonObject;
    if (shape === 'import') {
      const { pack, diagnostics } = preflightImport(input, receipt.local_ids ?? {});
      if (diagnostics.length) continue;
      payload = pack;
    } else {
      if (input.key !== receipt.key) continue;
      payload = prepareEntry(input, document => newDefinition(document, () => receipt.document.id));
    }
    if (Array.isArray(receipt.bindings) && reference(session, call, shape, input, payload, receipt) === ref) {
      found.set(ref, { shape, bindings: receipt.bindings, payload: restoreReferences(payload, receipt.bindings) });
    }
  }
}

export type Candidates = Map<string, Candidate>;
export type ProposalGuard = (exec: ToolRunContext, args: JsonObject) => string | undefined;

export function candidateResolver(exec: ToolRunContext, found: Candidates | undefined, guard?: ProposalGuard) {
  return (args: JsonObject): BoundProposal => {
    const fail = (message: string, code = 'CANDIDATE_REFERENCE'): never => {
      throw invalidMetadata(exec.name, '/candidate_ref', message + ' 请回查原变更，未受理时在本会话重新预检。', code);
    };
    const { candidate_ref, rationale, evidence, ...target } = args;
    if (typeof candidate_ref !== 'string' || !/^c_[a-f0-9]{24}$/u.test(candidate_ref)) return fail('candidate_ref 格式无效。');
    if (!found) return fail('无法核实当前会话的 candidate_ref。', 'CANDIDATE_SESSION_UNAVAILABLE');
    const candidate = found.get(candidate_ref);
    if (!candidate) return fail('找不到本会话先前匹配的成功预检 candidate_ref。');
    const { payload, shape, bindings } = candidate;
    const metadata = { rationale, ...(evidence !== undefined && { evidence }) };
    let expanded: JsonObject;
    if (exec.name === 'submit_proposal_batch') {
      if (shape !== 'batch' || target.key !== payload.key || Object.keys(target).length !== 1) {
        return fail('请按原 key 使用对应的 candidate_ref，不要混入候选正文。');
      }
      expanded = { ...payload, ...metadata };
    } else if (exec.name === 'submit_asset_proposal' && shape === 'import') {
      if (Object.keys(target).length) return fail('请单独使用整包 candidate_ref。');
      expanded = { ...payload, ...metadata };
    } else {
      const { kind, operation, ...content } = payload;
      const asset = kind === 'asset';
      const tool = 'submit_' + kind + '_proposal';
      const id = kind + '_id';
      const requested = target[id];
      const targetId = namedKind(kind) && typeof requested === 'string' ? boundId(kind, requested, bindings) : requested;
      const allowed = new Set([...(asset ? [] : ['operation']), ...(operation === 'update' ? [id] : []),
        ...(asset && operation === 'update' ? ['request_id', 'replaces'] : [])]);
      if (shape !== 'single' || exec.name !== tool || (!asset && target.operation !== operation) ||
          (operation === 'update' && targetId !== content[id]) || Object.keys(target).some(key => !allowed.has(key))) {
        return fail('candidate_ref 与工具、操作或目标不符，或混入了候选正文。');
      }
      expanded = { ...target, ...content, ...metadata };
    }
    exec.signal.throwIfAborted();
    const denial = guard?.(exec, shape === 'batch' ? { entries: [expanded] } : expanded);
    if (denial !== undefined) return fail(denial || '当前范围不允许提交该候选。', 'CANDIDATE_SCOPE');
    return { input: expanded, bindings };
  };
}
