import type { Context } from '@deepseek-ai/cordis';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import { Button, IconChevronLeftOutlineRegular, ReferenceIconRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect, useState } from 'react';
import { AssetEditor } from './asset-editor.tsx';
import { ProposalReviews } from './proposal-reviews.tsx';
import { injectWorkbenchStyles } from './workbench-styles.ts';
import { isWorkbenchStatus, statusPath } from './status.ts';

const panelId = 'semantic-workbench' as MainPanelId;
const title = '语义工作台';

export const name = 'semantic-workbench';
export const inject = ['slots', 'layout'];

interface PanelActions {
  backToSession: () => void;
}

function WorkbenchPanel({ backToSession }: InjectFace<PanelActions>) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    async function loadStatus() {
      try {
        const response = await fetch(new URL(statusPath, document.baseURI), {
          signal: controller.signal,
          cache: 'no-store',
        });
        if (!response.ok || !isWorkbenchStatus(await response.json())) {
          throw new Error('Invalid workbench status');
        }
        if (!controller.signal.aborted) setStatus('ready');
      } catch {
        if (!controller.signal.aborted) setStatus('failed');
      }
    }
    void loadStatus();
    return () => controller.abort();
  }, []);

  const message = {
    loading: '正在读取语义服务状态…',
    ready: '语义服务已就绪',
    failed: '无法读取语义服务状态',
  }[status];

  return (
    <section aria-label={title} style={{ padding: 'clamp(16px, 4vw, 48px)', height: '100%', boxSizing: 'border-box', overflow: 'auto' }}>
      <Button variant="outline" size="sm" icon={<IconChevronLeftOutlineRegular size={16} />} onClick={backToSession}>
        返回会话
      </Button>
      <h1 style={{ fontSize: '1.5rem', fontWeight: 600, marginBlock: '24px 8px' }}>{title}</h1>
      <p role="status" style={{ margin: 0 }}>{message}</p>
      {status === 'ready' && <>
        <ProposalReviews kind="asset" />
        <ProposalReviews kind="asset-update" />
        <ProposalReviews kind="metric" />
        <AssetEditor />
      </>}
    </section>
  );
}

function WorkbenchIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <ReferenceIconRegular kind="file" size={size} />;
}

export function apply(ctx: Context): void {
  ctx.effect(() => injectWorkbenchStyles());

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: panelId,
    inject: (): PanelActions => ({ backToSession: () => ctx.layout.selectPanel(null) }),
  }, WorkbenchPanel));

  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: panelId,
    label: title,
  }, WorkbenchIcon));
}
