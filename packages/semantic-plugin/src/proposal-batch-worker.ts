import { parentPort, receiveMessageOnPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { KnowledgeStorageError, KnowledgeStore, loadSchemaBundle } from 'dsh-semantic-core';
import { executeBatch, type BatchChecks, type BatchInput } from './proposal-batch-execution.ts';
import { proposalToolError } from './proposal-tool-parameters.ts';

export type BatchWork = { root: string; input: BatchInput; flags: Int32Array; guardedUser: boolean };
type Check =
  | { type: 'candidate'; entry: Record<string, unknown> }
  | { type: 'entry'; entry: Record<string, unknown> }
  | { type: 'authorize'; args: Parameters<BatchChecks['authorize']> }
  | { type: 'user' }
  | { type: 'query'; ref: string };
export type BatchMessage = Check | { type: 'result'; receipt: ReturnType<typeof executeBatch> };

const { root, input, flags, guardedUser }: BatchWork = workerData;
const port = parentPort!;
function checkCancelled() {
  if (Atomics.load(flags, 1)) throw new Error('已取消批量提交。');
}

function check(request: Check) {
  checkCancelled();
  Atomics.store(flags, 0, 0);
  port.postMessage(request);
  Atomics.wait(flags, 0, 0);
  const reply = receiveMessageOnPort(port)?.message;
  if (!reply || reply.failed) {
    if (reply?.diagnostics) throw new KnowledgeStorageError(reply.diagnostics);
    throw new Error('无法核实当前会话授权或证据。');
  }
  return reply.value;
}

try {
  const bundle = loadSchemaBundle(fileURLToPath(new URL('./schema/', import.meta.url)));
  const store = new KnowledgeStore(root, { bundle, openExisting: true });
  const receipt = executeBatch(store, input, {
    authorize: (...args) => check({ type: 'authorize', args }),
    authorizeEntry: input.restricted ? entry => check({ type: 'entry', entry }) : undefined,
    candidate: entry => check({ type: 'candidate', entry }),
    evidenceChecks: {
      query: (_, ref) => check({ type: 'query', ref }),
      canCiteUser: guardedUser ? () => check({ type: 'user' }) : undefined,
    },
  }, checkCancelled);
  port.postMessage({ type: 'result', receipt } satisfies BatchMessage);
} catch (error) {
  throw proposalToolError(error);
}
