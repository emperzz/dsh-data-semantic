import { readParameter, candidateParameter, importCandidate, importFields, importMetrics, withProposalSchema } from './proposal-input.ts';
import { submissionReferences, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { type KnowledgeStore } from 'dsh-semantic-core';
import { assetParameter, warningLines, assetReceiptSchema, beforeParameter, columnPatchParameter, evidenceParameter, bindingLines, changeMeta, proposalReceipt, verificationLines, rationaleParameter, proposalToolError } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function assetProposalTool(store: KnowledgeStore, queries?: QueryEvidenceHost) {
  return withProposalSchema(defineTool({
    name: 'submit_asset_proposal',
    description: 'Choose {read_ref,proposal}, {read_ref,column_patch} or {candidate_ref} plus rationale and evidence. Joint imports stay whole. Retry keys only for updates.',
    parameters: {
      operation: { type: 'string', enum: ['create', 'update'] },
      asset: assetParameter, fields: importFields, metrics: importMetrics,
      asset_id: { type: 'string', description: 'The ID of an existing asset.' },
      proposal: {
        type: 'object', additionalProperties: true,
        description: 'Top-level changes. Replace arrays in full. Null removes.',
      },
      before: beforeParameter,
      candidate_ref: candidateParameter, read_ref: readParameter,
      rationale: rationaleParameter,
      evidence: evidenceParameter,
      column_patch: columnPatchParameter,
      request_id: { type: 'string', description: 'Stable request identifier to reuse only when retrying the same submission.' },
      replaces: { type: 'string', description: 'Explicit ID of a pending proposal from this session. Requires request_id.' },
    },
    output: {
      schema: assetReceiptSchema,
      presentationMeta: (_args, value) => ({
        changes: [changeMeta(value.id, { type: 'asset', id: value.asset_id }, value.operation, value.verification)],
      }),
      render: (_args, value) => [{
        type: 'text', text: [`资产提案 ${value.id} · ${value.asset_id} · ${proposalBatchLabels[value.status]}`,
          ...bindingLines(value), ...verificationLines(value.verification), ...(value.diagnostics ?? []), ...warningLines(value.warnings)].join('\n'),
      }],
    },
    async execute(request, exec) {
      const { operation, ...input } = request;
      const { asset_id, proposal, before, rationale, evidence, column_patch, request_id, replaces, candidate_ref, read_ref,
        asset, fields, metrics, ...extra } = input;
      const referenced = candidate_ref !== undefined || read_ref !== undefined;
      const unexpected = Object.keys(extra);
      if (!referenced && unexpected.length) throw new ToolArgsError(unexpected.map(key => '/' + key + ' 不适用于资产提案。'));
      const dshSessionId = exec.agent?.session.id;
      if (!dshSessionId) throw new Error('submit_asset_proposal requires a DSH agent session');
      const update = referenced ? read_ref !== undefined || request_id !== undefined : asset_id !== undefined;
      if (!referenced && operation !== undefined && operation !== (update ? 'update' : 'create')) {
        throw new ToolArgsError(['/operation 不匹配。更新需要 asset_id，创建时省略 asset_id。']);
      }
      if (!referenced && update && (asset || fields || metrics)) throw new ToolArgsError(['资产更新不能混入 asset、fields 或 metrics。']);
      if (!referenced && !update && [proposal, before, column_patch, request_id, replaces].some(value => value !== undefined)) {
        throw new ToolArgsError(['/asset_id 更新补丁或重试需要目标资产 ID。']);
      }
      exec.signal.throwIfAborted();
      try {
        const { evidenceChecks, candidate } = await submissionReferences(queries, exec, [input]);
        exec.signal.throwIfAborted();
        // With a request ID, the store can reconcile an accepted update even when
        // history is unavailable. Only resolve early if we need to route a candidate.
        const resolved = referenced && !update ? candidate(request) : undefined;
        if (update || resolved?.input.operation === 'update') {
          const { record, diagnostics, bindings } = store.submitAssistantAssetUpdate({ rationale, evidence,
            ...(!referenced && { assetId: asset_id, proposal, before, columnPatch: column_patch }), requestId: request_id, replaces, dshSessionId }, evidenceChecks,
            referenced ? { request, resolve: () => resolved ?? candidate(request) } : undefined);
          return { ...proposalReceipt(store, dshSessionId, record, diagnostics, undefined, bindings), asset_id: record.document.id };
        }
        const create = (resolved?.input ?? input) as typeof input;
        if (!create.asset) throw new ToolArgsError(['Provide a creation candidate_ref or asset']);
        const metadata = { rationale, evidence, dshSessionId };
        if (create.metrics && !create.fields) throw new ToolArgsError(['Joint creation requires nonempty fields']);
        const check = { pinned: resolved?.bindings };
        const { record, diagnostics, warnings, bindings } = create.fields
          ? store.submitAssistantAssetImport({ ...importCandidate(create.asset, create.fields, create.metrics), ...metadata }, evidenceChecks, check)
          : store.submitAssistantAssetCreation({ asset: create.asset, ...metadata }, evidenceChecks, check);
        return { ...proposalReceipt(store, dshSessionId, record, diagnostics, warnings, bindings), asset_id: record.document.id };
      } catch (error) {
        if (error instanceof ToolArgsError) throw error;
        throw proposalToolError(error);
      }
    },
  }));
}
