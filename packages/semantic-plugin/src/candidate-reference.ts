import { createHash } from 'node:crypto';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { JsonObject } from '../../semantic-core/src/document.ts';
import { invalidMetadata } from '../../semantic-core/src/catalog/store-shared.ts';
import { namedKind, restoreReferences, type BoundProposal, type KnowledgeBinding } from '../../semantic-core/src/catalog/knowledge-references.ts';
import { repairImport, type Repairs } from './import-repair.ts';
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
  wanted: Set<string>, found: Candidates, reads: Reads, seq: number, repairs: Repairs) {
  const { include_candidate, entries, ...single } = args;
  const joint = single.fields !== undefined || single.repair_ref !== undefined;
  const shape = entries !== undefined ? 'batch' : joint ? 'import' : 'single';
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
        const full = input.repair_ref === undefined ? input : repairImport(input, repairs, seq).input;
        const { pack, diagnostics } = preflightImport(full, receipt.local_ids ?? {});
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
      const source = { ...args };
      if (!preview) { delete source.rationale; delete source.evidence; }
      if (assetTool) { delete source.request_id; delete source.replaces; }
      if (!batch && !preview && source.key !== undefined) {
        throw invalidMetadata(exec.name, '/read_ref', '单项提交请移除 /key。', 'READ_REFERENCE');
      }
      const { input, read } = readPatch(source, reads, Infinity, batch);
      const { request_id, replaces } = args;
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
    const extra = Object.keys(target).filter(k => !(batch && k === 'key') && !(assetTool && (k === 'request_id' || k === 'replaces')));
    if (extra.length) throw invalidMetadata(exec.name, '/candidate_ref',
      '请移除 ' + extra.map(k => '/' + k).join('、') + '。candidate_ref 只附 rationale 和 evidence，内容有变请重新预检。', 'CANDIDATE_REFERENCE');
    if (typeof candidate_ref === 'string' && candidate_ref.startsWith('f_')) {
      return fail('repair_ref 只能用于 validate_knowledge_candidate 纠正失败联合包，不能提交。');
    }
    if (typeof candidate_ref !== 'string' || !/^c_[a-f0-9]{24}$/u.test(candidate_ref)) return fail('candidate_ref 格式无效。');
    if (!found) return fail('无法核实当前会话的 candidate_ref。', 'CANDIDATE_SESSION_UNAVAILABLE');
    const candidate = found.get(candidate_ref);
    if (!candidate) return fail('找不到本会话先前匹配的成功预检 candidate_ref。');
    const { payload, shape, bindings, read } = candidate;
    let expanded: JsonObject;
    if (batch) {
      if (shape === 'import') return fail('联合包请用 submit_asset_proposal 整包提交。');
      if (shape === 'batch' && target.key !== payload.key && target.key !== candidate_ref) {
        return fail('/key 不匹配，请省略或沿用该项原 key。');
      }
      expanded = { ...payload, key: target.key, ...metadata };
    } else {
      const { kind, key, ...content } = payload;
      if (shape === 'import' ? !assetTool : exec.name !== 'submit_' + kind + '_proposal') {
        return fail('candidate_ref 与提交工具类型不符。');
      }
      if (Object.keys(target).length && content.operation !== 'update') {
        return fail('请移除 ' + Object.keys(target).join('、') + '，只有资产更新可重试或替代。');
      }
      expanded = { ...content, ...target, ...metadata };
    }
    authorize(expanded);
    return { input: expanded, bindings, read };
  };
}
