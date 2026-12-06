import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { AskAboutObject, AssistantObject } from './assistant-object-context.ts';

type Result = Awaited<ReturnType<AskAboutObject>>;
type ErrorResult = Exclude<Result, 'applied'>;
const messages: Record<ErrorResult, string> = {
  changed: '对象或草稿目标已变化，请从当前对象重试。',
  missing: '对象已不存在，可能已删除或改名。',
  'lookup-failed': '无法确认已发布对象，请重试。',
  unavailable: '原生会话暂不可用，请打开会话后重试。',
  'input-unavailable': '会话输入暂不可用，请打开会话处理原生提示后重试。',
  'create-failed': '无法创建会话，请重试或先从侧栏打开会话。',
  blocked: '当前输入框暂时无法追加，请等当前操作结束后重试。',
};
type Feedback = AssistantObject & { result: ErrorResult | 'pending' };
const ObjectActions = createContext<{
  feedback: Feedback | undefined;
  ask: (object: AssistantObject, button: HTMLButtonElement) => void;
} | null>(null);

export function AssistantObjectActions({ children, activePage, insert }: {
  children: ReactNode; activePage: string | undefined; insert: AskAboutObject;
}) {
  const [feedback, setFeedback] = useState<Feedback>();
  const inFlight = useRef(false);
  const pageRevision = useRef(0);
  useLayoutEffect(() => () => { pageRevision.current++; }, [activePage]);

  function ask(object: AssistantObject, button: HTMLButtonElement) {
    if (inFlight.current) return;
    inFlight.current = true;
    const revision = pageRevision.current;
    const isCurrent = () => pageRevision.current === revision && button.isConnected &&
      button.checkVisibility({ visibilityProperty: true });
    setFeedback({ ...object, result: 'pending' });
    void insert(object, { isCurrent, restoreFocus: () => { if (isCurrent()) button.focus({ preventScroll: true }); } }).then((result) => {
      inFlight.current = false;
      setFeedback(result === 'applied' ? undefined : { ...object, result });
    });
  }

  return <ObjectActions.Provider value={{ ask, feedback }}>{children}</ObjectActions.Provider>;
}

export function AskAssistant({ kind, id, dirty = false, disabled = false, onReload }: AssistantObject & {
  dirty?: boolean; disabled?: boolean; onReload?: () => void;
}) {
  const actions = useContext(ObjectActions);
  const messageId = useId();
  if (!actions) return null;
  const { ask, feedback } = actions;
  const result = (feedback?.kind === kind && feedback.id === id || feedback?.result === 'changed') ? feedback.result : undefined;
  return <span className="sw-ask-assistant">
    <Button type="button" size="sm" variant="outline" disabled={disabled || feedback?.result === 'pending'}
      aria-describedby={dirty ? messageId : undefined} onClick={(event) => ask({ kind, id }, event.currentTarget)}>
      询问助手
    </Button>
    {dirty && <small id={messageId}>助手读取已发布版本。</small>}
    {result === 'pending' && <small role="status">正在带入对象…</small>}
    {result && result !== 'pending' && <small className="sw-error" role="alert">{messages[result]}</small>}
    {result === 'missing' && onReload && <button className="sw-change-link" type="button" onClick={onReload}>
      {dirty ? '放弃草稿并重新读取' : '重新读取详情'}
    </button>}
  </span>;
}
