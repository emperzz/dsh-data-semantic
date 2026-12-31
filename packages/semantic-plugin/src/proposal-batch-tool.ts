import { submissionReferences, type QueryEvidenceHost } from './query-evidence.ts';
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { Worker } from 'node:worker_threads';
import { KnowledgeStorageError, type KnowledgeStore } from 'dsh-semantic-core';
import { invalidMetadata } from '../../semantic-core/src/catalog/store-shared.ts';
import { executeBatch, type BatchInput, type BatchChecks } from './proposal-batch-execution.ts';
import type { BatchMessage, BatchWork } from './proposal-batch-worker.ts';
import { withProposalSchema } from './proposal-input.ts';
import { bindingLines, changeMeta, proposalReceiptProperties, verificationLines, proposalToolError, proposalWarnings, warningLines } from './proposal-tool-parameters.ts';
import { proposalBatchLabels } from './review-api.ts';

export function proposalBatchTool(store: KnowledgeStore, queries?: QueryEvidenceHost, worker?: URL) {
  return withProposalSchema(defineTool({
    name: 'submit_proposal_batch',
    description: 'Use read_ref + one patch or successful candidate_ref. Add rationale and applicable evidence. Omit key for refs (defaults to ref). A supplied preflight key must match. Check each key before replay. New batch_key for corrections.',
    parameters: {
      batch_key: { type: 'string', required: true, description: 'Stable batch key scoped to this session.' },
      entries: {
        type: 'array', required: true,
        description: '1–50 independent items, unique keys, published dependencies only. No kind, target, before or operation with refs except confirmed deletion. Copy full read_ref with operation=delete, rationale, nonempty evidence, no patch. Disuse, missing samples or guesses do not prove invalidity. Same-session query_log takes query_ref and detail only. SQL alone cannot prove policy.',
        items: {
          type: 'object', additionalProperties: true,
          properties: { key: { type: 'string' } },
        },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          requestId: { type: 'string', required: true },
          sessionId: { type: 'string', required: true },
          createdAt: { type: 'string', required: true },
          counts: { type: 'object', required: true, additionalProperties: true },
          items: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                status: { type: 'string', required: true, enum: Object.keys(proposalBatchLabels) },
                changeId: { type: 'string' },
                document: { type: 'object', additionalProperties: false,
                  properties: { type: { type: 'string', required: true }, id: { type: 'string', required: true } } },
                operation: { type: 'string' },
                name: proposalReceiptProperties.name,
                bindings: proposalReceiptProperties.bindings,
                retryable: { type: 'boolean', required: true },
                warnings: proposalWarnings,
                verification: proposalReceiptProperties.verification,
                diagnostics: {
                  type: 'array', required: true,
                  items: { type: 'object', additionalProperties: false, properties: {
                    code: { type: 'string' }, path: { type: 'string' }, relatedId: { type: 'string' }, message: { type: 'string', required: true },
                  } },
                },
              },
            },
          },
        },
      },
      presentationMeta: (_args, { id, items }) => ({
        batch: id,
        changes: items.flatMap(({ changeId, key, document, operation, verification }) =>
          changeId && document && operation ? [{ key, ...changeMeta(changeId, document, operation, verification) }] : []),
        failed: items.filter(item => item.status === 'failed').length,
        unsubmitted: items.filter(item => item.status === 'unsubmitted').length,
      }),
      render: (_args, batch) => [{
        type: 'text',
        text: [
          `批量提案 ${batch.requestId} · ${Object.entries(batch.counts).map(([status, count]) =>
            `${proposalBatchLabels[status as keyof typeof proposalBatchLabels]} ${count} 条`).join(' / ')}`,
          ...batch.items.map((item) => [
            `• ${item.key}`, item.operation === 'delete' ? '删除' : undefined, item.document?.id,
            proposalBatchLabels[item.status as keyof typeof proposalBatchLabels], item.changeId,
            ...item.diagnostics.map(({ code, path, message }) => [code, path, message].filter(Boolean).join(' ')),
            ...bindingLines(item), ...warningLines(item.warnings), ...verificationLines(item.verification),
            item.retryable ? '可重试' : undefined,
          ].filter(Boolean).join(' · ')),
          ...(batch.counts.failed ? ['先核实受理情况。明确未受理的参数错误按路径修正，用新批次键只提交剩余项。可重试故障原样重放用原键和全部原条目。'] : []),
          `在「语义工作台 → 变更 → 批量提案」查看批次 ${batch.id}。verified=true 确认现状，删除项不可复用。其他已受理项按变更 ID 核实。`,
        ].join('\n'),
      }],
    },
    async execute({ batch_key, entries, ...extra }, exec) {
      const unexpected = Object.keys(extra);
      if (unexpected.length) throw new ToolArgsError(unexpected.map(key =>
        `/${key} 不适用于批量提交顶层。只传 batch_key 和 entries，单项参数放在各条目内。`));
      const session = exec.agent?.session.id;
      if (!session) throw new Error('submit_proposal_batch requires a DSH agent session');
      exec.signal.throwIfAborted();
      try {
        const checks = await submissionReferences(queries, exec, entries);
        const input = { session, batchKey: batch_key, entries, restricted: exec.agent?.session.header?.origin === 'subagent' };
        if (!worker) return executeBatch(store, input, checks, () => exec.signal.throwIfAborted());
        return await runWorker(worker, store.catalogRoot, input, {
          ...checks,
          // A builder's grant can expire while earlier entries are being applied.
          authorizeEntry(entry) {
            const denial = queries?.guard?.(exec, { entries: [entry] });
            if (denial !== undefined) throw invalidMetadata(exec.name, '/entries', denial, 'CANDIDATE_SCOPE');
          },
        }, exec.signal);
      } catch (error) {
        throw proposalToolError(error);
      }
    },
  }));
}

// Only the host can consult the live DSH session, tool guards and SQLite grant.
// A worker has at most one outstanding check and waits off the event loop.
async function runWorker(url: URL, root: string, input: BatchInput, checks: BatchChecks, signal: AbortSignal) {
  signal.throwIfAborted();
  const flags = new Int32Array(new SharedArrayBuffer(8));
  const workerData: BatchWork = { root, input, flags, guardedUser: !!checks.evidenceChecks.canCiteUser };
  const worker = new Worker(url, { workerData, env: {} });
  const cancel = () => Atomics.store(flags, 1, 1);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await new Promise<ReturnType<typeof executeBatch>>((resolve, reject) => {
      let receipt: ReturnType<typeof executeBatch> | undefined;
      let failure: unknown;
      worker.on('message', (request: BatchMessage) => {
        if (request.type === 'result') { receipt = request.receipt; return; }
        try {
          let value;
          switch (request.type) {
            case 'candidate': value = checks.candidate(request.entry); break;
            case 'entry': checks.authorizeEntry!(request.entry); break;
            case 'authorize': checks.authorize(...request.args); break;
            case 'query': value = checks.evidenceChecks.query(input.session, request.ref); break;
            case 'user': value = checks.evidenceChecks.canCiteUser!(); break;
          }
          worker.postMessage({ value });
        } catch (error) {
          worker.postMessage({ failed: true, diagnostics: error instanceof KnowledgeStorageError ? error.diagnostics : undefined });
        } finally {
          Atomics.store(flags, 0, 1);
          Atomics.notify(flags, 0);
        }
      });
      worker.once('error', error => { failure = error; });
      worker.once('exit', code => {
        if (!code && receipt && !failure) resolve(receipt);
        else reject(failure ?? new Error('批次执行中断，请先核对原批次和变更记录。'));
      });
    });
  } finally {
    signal.removeEventListener('abort', cancel);
    signal.throwIfAborted();
  }
}
