import { candidateParameter, withProposalSchema } from './proposal-input.ts';
import { submissionReferences, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { type KnowledgeStore } from 'dsh-semantic-core';
import { assetReceiptSchema, beforeParameter, columnPatchParameter, evidenceParameter, changeMeta, proposalReceipt, verificationLines, rationaleParameter, proposalToolError } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function assetUpdateTool(store: KnowledgeStore, queries?: QueryEvidenceHost) {
  return withProposalSchema(defineTool({
    name: 'submit_asset_update',
    description: 'Submit verified changes directly with asset_id and either proposal + before or column_patch. If preflighted, replace the patch with candidate_ref. Owner policy controls approval.',
    parameters: {
      asset_id: { type: 'string', required: true, description: 'The ID of an existing asset.' },
      proposal: {
        type: 'object', additionalProperties: true,
        description: 'Top-level changes. Replace arrays in full for structural edits. Use null to remove an optional dimension. Omit for column_patch.',
      },
      before: beforeParameter,
      candidate_ref: candidateParameter,
      rationale: rationaleParameter,
      evidence: evidenceParameter,
      column_patch: columnPatchParameter,
      request_id: { type: 'string', description: 'Stable request identifier to reuse only when retrying the same submission.' },
      replaces: { type: 'string', description: 'Explicit ID of a pending proposal from this session. Requires request_id.' },
    },
    output: {
      schema: assetReceiptSchema,
      presentationMeta: (_args, value) => ({
        changes: [changeMeta(value.id, { type: 'asset', id: value.asset_id }, 'update', value.verification)],
      }),
      render: (_args, value) => [{
        type: 'text', text: [`资产更新提案 ${value.id} · ${value.asset_id} · ${proposalBatchLabels[value.status]}`,
          ...verificationLines(value.verification), ...(value.diagnostics ?? [])].join('\n'),
      }],
    },
    async execute(input, exec) {
      const { asset_id, proposal, before, rationale, evidence, column_patch, request_id, replaces, candidate_ref, ...extra } = input;
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map(key =>
        `/${key} 不适用于资产更新。请传 asset_id 和 proposal、column_patch 或本会话 candidate_ref，省略 kind 和 operation。`));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error('submit_asset_update requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const { queryEvidence, candidate } = await submissionReferences(queries, exec, [input]);
        exec.signal.throwIfAborted();
        const { record, diagnostics } = store.submitAssistantAssetUpdate({ assetId: asset_id, proposal, before, rationale, evidence,
          columnPatch: column_patch, requestId: request_id, replaces, dshSessionId }, queryEvidence,
          candidate_ref === undefined ? undefined : { ref: candidate_ref, resolve: () => candidate(input) });
        return { ...proposalReceipt(store, dshSessionId, record, diagnostics), asset_id: record.document.id };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  }));
}

export function withdrawAssetUpdateTool(store: KnowledgeStore) {
  return defineTool({
    name: 'withdraw_asset_update',
    description: 'Withdraw a pending asset update submitted by this DSH session.',
    parameters: {
      id: { type: 'string', required: true, description: 'ID of the pending asset update.' },
      note: { type: 'string', description: 'Optional reason for withdrawal.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { id: { type: 'string', required: true }, status: { type: 'string', required: true, const: 'withdrawn' } },
      },
      render: (_args, value) => [{ type: 'text', text: `Update proposal ${value.id} was withdrawn.` }],
    },
    async execute({ id, note, ...extra }, exec) {
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map((key) => `unexpected argument ${key}`));
      const sessionId = exec.agent?.session.id;
      if (!sessionId) throw new Error('withdraw_asset_update requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const record = store.withdrawAssetUpdate(id, { by: 'dsh-assistant', sessionId }, note);
        return { id: record.id, status: 'withdrawn' as const };
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  });
}
