import type { Context } from '@deepseek-ai/cordis';
import type { ILayout, PanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client';
import { SIDEBAR_AUTO_COLLAPSE } from '@deepseek-ai/dsh-client-ui-layout/src/client/columns.ts';
import { LayoutController } from '@deepseek-ai/dsh-client-ui-layout/src/client/service.ts';
import { createLayoutStore } from '@deepseek-ai/dsh-client-ui-layout/src/client/stores.ts';
import { ThemePresenter } from '@deepseek-ai/dsh-client-ui-layout/src/client/theme-presenter.ts';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-theme/client';
import type { HostObservable, InjectFace, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { readSelection, useSelection, writeSelection } from '../../semantic-plugin/src/browser-state.ts';
import { ProposalReviews } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { injectStyle } from '../../semantic-plugin/src/style.ts';
import { injectWorkbenchStyles } from '../../semantic-plugin/src/workbench-styles.ts';
import { AssetDirectory } from './asset-directory.tsx';
import { AssetReviews } from './asset-reviews.tsx';
import shellStyles from './shell.css';

export const name = 'semantic-workbench-fullpage';
export const inject = ['slots', 'theme'];

const children = {
  sidebar: { kind: 'single', scope: 'root' },
  main: { kind: 'keyed', scope: 'root' },
  rightbar: { kind: 'single', scope: 'root' },
  'shell.bottom': { kind: 'single', scope: 'root' },
  'shell.overlay': { kind: 'list', scope: 'root' },
  'shell.leading': { kind: 'single', scope: 'root' },
} as const;

const tabs = { assets: '资产目录', reviews: '资产审批', metrics: '指标提案' };
type Tab = keyof typeof tabs;
/** Marks the full-page shell stylesheet in the document. */
const shellStyleAttribute = 'data-semantic-workbench-shell-style';
type FrameControls = {
  conversation: HostObservable<boolean>;
  setConversation: (value: boolean) => void;
  showWorkbench: () => void;
  toggleSidebar: () => void;
};
type FrameProps = PropsRuntime<'root'> & PropsStore<ReturnType<typeof createLayoutStore>> &
  PropsRenderSlots<keyof typeof children> & InjectFace<FrameControls>;

function WorkbenchFrame({ renderSlot, usePanelInfo, useStore, actions, conversation, setConversation, showWorkbench, toggleSidebar }: FrameProps) {
  const [savedTab, setTab] = useSelection('tab');
  const tab = Object.hasOwn(tabs, savedTab) ? savedTab as Tab : 'assets';
  const [visited, setVisited] = useState<ReadonlySet<Tab>>(() => new Set([tab]));
  const [asset, selectAsset] = useSelection('asset');
  const [review, selectReview] = useSelection('asset-proposal');
  const [assetRevision, setAssetRevision] = useState(0);
  const activePanel = usePanelInfo((info) => info.activePanelId);
  const geometry = useStore((state) => state.layoutInfo);
  const chatOpen = useSyncExternalStore(conversation.subscribe, conversation.getSnapshot);
  const width = geometry.viewportWidth;
  const narrow = width < SIDEBAR_AUTO_COLLAPSE;
  const sidebarWidth = narrow ? Math.min(268, width - 48) : geometry.sidebar || 56;
  const sidebarCollapsed = narrow ? !geometry.narrowExpanded : geometry.sidebar === 0;
  const rightbarWidth = Math.min(geometry.rightbar ?? 360, Math.max(0, width - 390));
  const workbenchVisible = activePanel === null;

  useEffect(() => {
    const resize = () => actions.setViewportWidth(window.innerWidth);
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [actions]);

  function pick(next: Tab) {
    setTab(next);
    setVisited((value) => value.has(next) ? value : new Set([...value, next]));
    showWorkbench();
  }

  return (
    <div className="sw-frame" style={{
      '--sw-sidebar': `${sidebarWidth}px`,
      '--sw-rightbar': `${chatOpen && geometry.rightbarTrack ? rightbarWidth : 0}px`,
    } as React.CSSProperties} data-narrow={narrow || undefined} data-sidebar-collapsed={sidebarCollapsed || undefined}>
      <aside className="sw-sidebar" aria-label="工作台侧栏" hidden={narrow && sidebarCollapsed}>
        <nav aria-label="语义工作台导航" className="sw-nav" data-compact={sidebarCollapsed || undefined}>
          {(Object.entries(tabs) as [Tab, string][]).map(([key, label]) => (
            <button type="button" key={key} title={label} aria-label={label} aria-current={workbenchVisible && key === tab ? 'page' : undefined}
              onClick={() => pick(key)}>{sidebarCollapsed ? label.slice(0, 1) : label}</button>
          ))}
        </nav>
        <div className="sw-native-sidebar">
          {renderSlot('sidebar', { collapsed: sidebarCollapsed, width: sidebarWidth, drawer: narrow })}
        </div>
      </aside>
      <header className="sw-top">
        {narrow && <Button type="button" size="sm" variant="outline" aria-expanded={!sidebarCollapsed} onClick={toggleSidebar}>导航</Button>}
        <h1>语义工作台</h1>
        <Button type="button" size="sm" variant="outline" aria-expanded={chatOpen} aria-controls="sw-conversation"
          onClick={() => setConversation(!chatOpen)}>{chatOpen ? '收起会话' : '展开会话'}</Button>
      </header>
      <div className="sw-content" data-chat-open={chatOpen || undefined}>
        <main className="sw-main" aria-label="语义工作区">
          <div className="sw-panes" hidden={!workbenchVisible}>
            {visited.has('assets') && <div className="sw-pane" hidden={tab !== 'assets'}>
              <AssetDirectory selected={asset} onSelect={selectAsset} revision={assetRevision}
                onOpenReview={(value) => { selectReview(value); pick('reviews'); }} />
            </div>}
            {visited.has('reviews') && <div className="sw-pane" hidden={tab !== 'reviews'}>
              <AssetReviews active={workbenchVisible && tab === 'reviews'} selected={review} onSelect={selectReview}
                onSettled={() => setAssetRevision((revision) => revision + 1)} />
            </div>}
            {visited.has('metrics') && <div className="sw-pane sw-metric" hidden={tab !== 'metrics'}>
              <ProposalReviews kind="metric" rememberSelection />
            </div>}
          </div>
          {activePanel !== null && <div className="sw-native-panel">{renderSlot('main', {}, { entryKey: activePanel })}</div>}
        </main>
        <aside id="sw-conversation" className="sw-chat" aria-label="DSH 会话" hidden={!chatOpen}>
          {renderSlot('main', {}, { entryKey: 'conversation' })}
        </aside>
        <div className="sw-rightbar" hidden={!chatOpen}>
          {renderSlot('rightbar', { width: rightbarWidth, viewportWidth: width, canShow: width >= 850 })}
        </div>
      </div>
      <div className="sw-bottom">{renderSlot('shell.bottom', {})}</div>
      <div className="sw-overlay">{renderSlot('shell.overlay', {})}</div>
    </div>
  );
}

export function apply(ctx: Context): void {
  ctx.effect(() => {
    const disposeShared = injectWorkbenchStyles();
    const disposeShell = injectStyle(shellStyleAttribute, shellStyles);
    const presenter = new ThemePresenter();
    presenter.apply(ctx.theme.getTheme());
    const stopTheme = ctx.on('theme/change', (theme) => presenter.apply(theme));
    return () => { stopTheme(); presenter.dispose(); disposeShared(); disposeShell(); };
  });

  ctx.effect(() => {
    const handle = createLayoutStore();
    const instance = handle.create();
    const store = { ...handle, create: () => instance };
    const panelInfo: HostObservable<PanelInfo> = {
      getSnapshot: () => instance.getSnapshot().panelInfo,
      subscribe: (listener) => instance.subscribe(listener),
    };
    const native = new LayoutController(instance.actions,
      (id) => ctx.slots.entries('main').some((entry) => entry.options.key === id), panelInfo);
    const visibility = new EventTarget();
    let open = readSelection('conversation') === 'open';
    const conversation: HostObservable<boolean> = {
      getSnapshot: () => open,
      subscribe: (listener) => {
        visibility.addEventListener('change', listener);
        return () => visibility.removeEventListener('change', listener);
      },
    };
    const setConversation = (value: boolean) => {
      if (open === value) return;
      open = value;
      writeSelection('conversation', value ? 'open' : 'closed');
      visibility.dispatchEvent(new Event('change'));
    };
    const closeDrawer = () => {
      const { viewportWidth, narrowExpanded } = instance.getSnapshot().layoutInfo;
      if (viewportWidth < SIDEBAR_AUTO_COLLAPSE && narrowExpanded) native.toggleSidebar();
    };
    const layout: ILayout = {
      panelInfo,
      selectPanel: (id) => { native.selectPanel(id); closeDrawer(); if (id === null) setConversation(true); },
      beginNavigation: () => native.beginNavigation(),
      toggleSidebar: () => native.toggleSidebar(),
      openRightbar: (track, fullscreen) => native.openRightbar(track, fullscreen),
      closeRightbar: () => native.closeRightbar(),
    };
    const stopPanelInfo = ctx.slots.provideRoot({ hooks: { panelInfo } });
    const stopLayout = ctx.reflect.provide('layout', layout);
    const stopFrame = ctx.slots.register({
      name: 'root', children, store,
      inject: (): FrameControls => ({
        conversation, setConversation, toggleSidebar: layout.toggleSidebar,
        showWorkbench: () => { instance.actions.selectPanel(null); closeDrawer(); },
      }),
    }, WorkbenchFrame);
    const stopPanels = ctx.slots.subscribe('main', () =>
      instance.actions.retainMainPanels(ctx.slots.entries('main').flatMap(({ options }) => options.key ?? [])));
    return () => { stopPanels(); stopFrame(); stopPanelInfo(); native.dispose(); void stopLayout(); };
  });
}
