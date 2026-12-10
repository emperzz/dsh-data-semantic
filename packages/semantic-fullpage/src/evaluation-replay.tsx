import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { ConversationViewsProps } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { Modal, SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsRenderFactories, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect, useState } from 'react';

export const replaySlot = 'semantic-workbench.evaluation-replay';
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'semantic-workbench.evaluation-replay': { kind: 'single'; scope: 'session' };
  }
}

export type OpenEvaluationReplay = (id: string, signal: AbortSignal) => Promise<SessionReference>;
type ReplayDialogProps = PropsRenderSlots<typeof replaySlot> & {
  id: string; openReplay: OpenEvaluationReplay; onClose: () => void;
};

export function EvaluationReplay({ id, openReplay, onClose, SessionProvider, renderSlot }: ReplayDialogProps) {
  const [reference, setReference] = useState<SessionReference>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void openReplay(id, controller.signal).then(
      (session) => { if (!controller.signal.aborted) setReference(session); },
      () => { if (!controller.signal.aborted) setFailed(true); },
    );
    return () => controller.abort();
  }, [id, openReplay]);
  return <Modal open title="DSH 答题会话" closeLabel="关闭答题会话" onClose={onClose}
    className="sw-eval-replay" contentClassName="sw-eval-replay-content">
    {failed ? <p role="alert">无法打开此答题会话。</p> : reference
      ? <SessionProvider session={reference}>{renderSlot(replaySlot, {})}</SessionProvider>
      : <p role="status">正在打开答题会话…</p>}
  </Modal>;
}

const tabs = [
  { value: 'chat', label: '对话', id: 'sw-bird-chat', panelId: 'sw-bird-session' },
  { value: 'trajectory', label: '轨迹', id: 'sw-bird-trajectory', panelId: 'sw-bird-session' },
] as const;
const Chat = ({ renderSlot }: ConversationViewsProps) => renderSlot('conversation.session', { view: 'chat' });
const Trajectory = ({ renderSlot }: ConversationViewsProps) => renderSlot('conversation.session', { view: 'trajectory' });

export function EvaluationReplayBody({ renderFactorySlot }: PropsRenderFactories) {
  const [view, setView] = useState<(typeof tabs)[number]['value']>('chat');
  return <>
    <SegmentedTabs items={tabs} value={view} onChange={setView} label="答题会话视图" size="sm" />
    <div id="sw-bird-session" className="sw-eval-replay-view" role="tabpanel" aria-labelledby={'sw-bird-' + view}>
      {renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false },
        { slots: { views: view === 'chat' ? Chat : Trajectory } })}
    </div>
  </>;
}
