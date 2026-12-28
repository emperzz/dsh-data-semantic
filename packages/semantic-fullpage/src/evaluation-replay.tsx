import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { ConversationViewsProps } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { Modal, SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsRenderFactories, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect, useState } from 'react';
import { EvaluationError, evaluationRequest } from './evaluation-controls.tsx';

export type ReplayTarget = string | { jobId: string; questionId: number };

export const replaySlot = 'semantic-workbench.evaluation-replay';
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'semantic-workbench.evaluation-replay': { kind: 'single'; scope: 'session' };
  }
}

export type OpenEvaluationReplay = (id: string, signal: AbortSignal) => Promise<SessionReference>;
type ReplayDialogProps = PropsRenderSlots<typeof replaySlot> & {
  id: ReplayTarget; onRejected: (error: EvaluationError) => void; openReplay: OpenEvaluationReplay; onClose: () => void;
};

export function EvaluationReplay({ id, openReplay, onRejected, onClose, SessionProvider, renderSlot }: ReplayDialogProps) {
  const [reference, setReference] = useState<SessionReference>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function open() {
      const sessionId = typeof id === 'string' ? id :
        (await evaluationRequest<{ sessionId: string }>({}, signal, { action: 'review-session', ...id })).sessionId;
      signal.throwIfAborted();
      return openReplay(sessionId, signal);
    }
    void open().then(
      (session) => { if (!controller.signal.aborted) setReference(session); },
      error => {
        if (signal.aborted) return;
        if (error instanceof EvaluationError) return onRejected(error);
        setFailed(true);
      },
    );
    return () => controller.abort();
  }, [id, openReplay, onRejected]);
  const title = typeof id === 'string' ? '答题会话' : '复核会话';
  return <Modal open title={'DSH ' + title} closeLabel={'关闭' + title} onClose={onClose}
    className="sw-eval-replay" contentClassName="sw-eval-replay-content">
    {failed ? <p role="alert">无法打开此{title}。</p> : reference
      ? <SessionProvider session={reference}>{renderSlot(replaySlot, {})}</SessionProvider>
      : <p role="status">正在打开{title}…</p>}
  </Modal>;
}

const tabs = [
  { value: 'chat', label: '对话', id: 'sw-eval-chat', panelId: 'sw-eval-session' },
  { value: 'trajectory', label: '轨迹', id: 'sw-eval-trajectory', panelId: 'sw-eval-session' },
] as const;
const Chat = ({ renderSlot }: ConversationViewsProps) => renderSlot('conversation.session', { view: 'chat' });
const Trajectory = ({ renderSlot }: ConversationViewsProps) => renderSlot('conversation.session', { view: 'trajectory' });

export function EvaluationReplayBody({ renderFactorySlot }: PropsRenderFactories) {
  const [view, setView] = useState<(typeof tabs)[number]['value']>('chat');
  return <>
    <SegmentedTabs items={tabs} value={view} onChange={setView} label="会话视图" size="sm" />
    <div id="sw-eval-session" className="sw-eval-replay-view" role="tabpanel" aria-labelledby={'sw-eval-' + view}>
      {renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false },
        { slots: { views: view === 'chat' ? Chat : Trajectory } })}
    </div>
  </>;
}
