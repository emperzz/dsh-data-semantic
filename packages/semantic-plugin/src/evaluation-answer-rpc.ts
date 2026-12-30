import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { answerTimeoutMs, type AnswerContainerIdentity } from '../../semantic-eval/src/container.ts';
import { snapshotPublicationTimeoutMs } from '../../semantic-eval/src/docker-snapshot.ts';
import type { DshModelDescriptor } from '../../semantic-eval/src/model-gateway.ts';
import type { AnswerInput, AnswerOutcome } from '../../semantic-eval/src/single.ts';
import type { JudgeInput, JudgeResult } from './evaluation-judge.ts';

type Request =
  | { kind: 'review-question'; jobId: string; questionId: number; model: DshModelDescriptor; input: JudgeInput }
  | { kind: 'resolve-model'; model: DshModelDescriptor }
  | { kind: 'answer-question'; model: DshModelDescriptor; input: AnswerInput; identity: AnswerContainerIdentity };
export type EvaluationHostRequest = Request & { port: MessagePort };
type Endpoint = Pick<MessagePort, 'postMessage'>;

async function request<Result>(host: Endpoint, input: Request, timeout: number): Promise<Result> {
  const { port1, port2 } = new MessageChannel();
  try {
    const result = new Promise<Result>((resolve, reject) => {
      port1.once('message', (reply: Result | null) => {
        if (reply === null) reject(new Error('Evaluation host request failed'));
        else resolve(reply);
      });
      port1.once('close', () => reject(new Error('Evaluation host request closed')));
    });
    const timer = setTimeout(() => port1.close(), timeout);
    try {
      host.postMessage({ ...input, port: port2 } satisfies EvaluationHostRequest, [port2]);
      return await result;
    } finally {
      clearTimeout(timer);
    }
  } finally {
    port1.close();
  }
}

export function resolveDshModel(host: Endpoint, model: DshModelDescriptor) {
  return request<DshModelDescriptor>(host, { kind: 'resolve-model', model }, 30_000);
}

export function requestReview(host: Endpoint, jobId: string, questionId: number, model: DshModelDescriptor, input: JudgeInput) {
  return request<JudgeResult | { error: 'review_failed' | 'runtime_mismatch' | 'model_unavailable' }>(
    host, { kind: 'review-question', jobId, questionId, model, input }, 600_000);
}

export function requestAnswer(host: Endpoint, model: DshModelDescriptor, input: AnswerInput, identity: AnswerContainerIdentity) {
  // Cover model preparation, Docker preflight and teardown in addition to both timed stages.
  const timeout = snapshotPublicationTimeoutMs + answerTimeoutMs + 100_000;
  return request<AnswerOutcome>(host, { kind: 'answer-question', model, input, identity }, timeout);
}
