import type { Context } from '@deepseek-ai/cordis';
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
import type { ILayout, PanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client';
import {
  CENTER_MIN, computeColumns, RIGHTBAR_DEFAULT_RATIO, RIGHTBAR_MIN,
  SIDEBAR_AUTO_COLLAPSE, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN,
} from '@deepseek-ai/dsh-client-ui-layout/src/client/columns.ts';
import { LayoutController } from '@deepseek-ai/dsh-client-ui-layout/src/client/service.ts';
import { createLayoutStore } from '@deepseek-ai/dsh-client-ui-layout/src/client/stores.ts';
import { ThemePresenter } from '@deepseek-ai/dsh-client-ui-layout/src/client/theme-presenter.ts';
import {
  Button, IconChecklistOutlineRegular, IconCloseOutlineRegular, IconDatabaseOutlineRegular,
  IconLayersOutlineRegular, isBehindModal, useModalLayer,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-theme/client';
import type { HostObservable, InjectFace, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots';
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { readSelection, useSelection, writeSelection } from '../../semantic-plugin/src/browser-state.ts';
import { ProposalReviews } from '../../semantic-plugin/src/proposal-reviews.tsx';
import { injectStyle } from '../../semantic-plugin/src/style.ts';
import { injectWorkbenchStyles } from '../../semantic-plugin/src/workbench-styles.ts';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';
import { AssetDirectory } from './asset-directory.tsx';
import { AssetReviews } from './asset-reviews.tsx';
import { ColumnHandle } from './column-handle.tsx';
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

const tabs = {
  assets: { label: '资产目录', Icon: IconDatabaseOutlineRegular },
  reviews: { label: '资产审批', Icon: IconChecklistOutlineRegular },
  metrics: { label: '指标提案', Icon: IconLayersOutlineRegular },
};
type Tab = keyof typeof tabs;
/** Marks the full-page shell stylesheet in the document. */
const shellStyleAttribute = 'data-semantic-workbench-shell-style';
type WidthPreferences = { sidebar?: number; chat?: number };
type FrameControls = {
  conversation: HostObservable<boolean>;
  hasConversation: HostObservable<boolean>;
  setConversation: (value: boolean) => void;
  showWorkbench: () => void;
  toggleSidebar: () => void;
  widthPreferences: ReturnType<typeof createSnapshotStore<WidthPreferences>>;
};
type FrameProps = PropsRuntime<'root'> & PropsStore<ReturnType<typeof createLayoutStore>> &
  PropsRenderSlots<keyof typeof children> & InjectFace<FrameControls>;

function WorkbenchFrame({ renderSlot, usePanelInfo, useStore, actions, conversation, hasConversation, setConversation, showWorkbench,
  toggleSidebar, widthPreferences }: FrameProps) {
  const [savedTab, setTab] = useSelection('tab');
  const tab = Object.hasOwn(tabs, savedTab) ? savedTab as Tab : 'assets';
  const [visited, setVisited] = useState<ReadonlySet<Tab>>(() => new Set([tab]));
  const [asset, selectAsset] = useSelection('asset');
  const [review, selectReview] = useSelection('asset-proposal');
  const [assetRevision, setAssetRevision] = useState(0);
  const activePanel = usePanelInfo((info) => info.activePanelId);
  const geometry = useStore((state) => state.layoutInfo);
  const chatOpen = useSyncExternalStore(conversation.subscribe, conversation.getSnapshot);
  const chatAvailable = useSyncExternalStore(hasConversation.subscribe, hasConversation.getSnapshot);
  const [chatPreference, setChatPreference] = useState(() => {
    const saved = widthPreferences.getSnapshot()?.chat;
    return typeof saved === 'number' && Number.isFinite(saved) && saved >= RIGHTBAR_MIN ? saved : undefined;
  });
  const [sidebarPreview, setSidebarPreview] = useState<number>();
  const [chatPreview, setChatPreview] = useState<number>();
  const frame = useRef<HTMLDivElement>(null);
  const sidebarElement = useRef<HTMLElement>(null);
  const navTrigger = useRef<HTMLButtonElement>(null);
  const width = geometry.viewportWidth;
  const narrow = width < SIDEBAR_AUTO_COLLAPSE;
  const sidebarCollapsed = narrow ? !geometry.narrowExpanded : geometry.sidebar === 0;
  const drawerOpen = narrow && !sidebarCollapsed;
  const nativeTrackRequested = chatOpen && geometry.rightbarTrack;
  const twoTrackLimit = width - CENTER_MIN - 2 * RIGHTBAR_MIN;
  const reservedRight = nativeTrackRequested && twoTrackLimit >= SIDEBAR_MIN ? 2 * RIGHTBAR_MIN : RIGHTBAR_MIN;
  const sidebarMax = chatOpen ? Math.min(SIDEBAR_MAX, width - CENTER_MIN - reservedRight) : SIDEBAR_MAX;
  const sidebar = narrow || sidebarCollapsed ? 0 : Math.min(sidebarPreview ?? geometry.sidebar, sidebarMax);
  const rail = narrow ? 0 : undefined;
  const nativePreference = geometry.rightbar ?? width * RIGHTBAR_DEFAULT_RATIO;
  // Reserve enough for the conversation before giving a separate track to the native dock.
  const nativeDock = computeColumns(width - (chatOpen ? RIGHTBAR_MIN : 0), sidebar, nativePreference, rail).rightbar;
  const rightbarTrack = nativeTrackRequested ? nativeDock : 0;
  const chatMax = computeColumns(width - rightbarTrack, sidebar, width, rail).rightbar;
  const requestedChat = chatPreview ?? chatPreference ?? Math.min(530, width * 0.34);
  const columns = computeColumns(width - rightbarTrack, sidebar, chatOpen ? requestedChat : 0, rail);
  // When only one right-side track fits, let the native dock overlay that track.
  const nativeWidth = nativeDock || columns.rightbar;
  const sidebarWidth = narrow ? Math.min(geometry.sidebar || SIDEBAR_DEFAULT, Math.max(0, width - 48)) : columns.sidebar;
  const chatAsOverlay = chatOpen && columns.rightbar === 0;
  const chatOverlay = chatAsOverlay && chatAvailable;
  const workbenchVisible = activePanel === null;
  useModalLayer(sidebarElement, drawerOpen, toggleSidebar);
  const wasDrawerOpen = useRef(false);

  useLayoutEffect(() => {
    const trigger = navTrigger.current;
    if (wasDrawerOpen.current && !drawerOpen && trigger && !isBehindModal(trigger)) {
      trigger.focus({ preventScroll: true });
    }
    wasDrawerOpen.current = drawerOpen;
  }, [drawerOpen]);

  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      if (width > 0) actions.setViewportWidth(width);
    };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(element);
    return () => observer.disconnect();
  }, [actions]);

  function pick(next: Tab) {
    setTab(next);
    setVisited((value) => value.has(next) ? value : new Set([...value, next]));
    if (chatOverlay) setConversation(false);
    showWorkbench();
  }
  const openConversation = () => setConversation(true);

  return (
    <div ref={frame} className="sw-frame" style={{
      '--sw-sidebar': `${columns.sidebar}px`,
      '--sw-drawer': `${sidebarWidth}px`,
      '--sw-center-min': `${columns.rightbar > 0 ? CENTER_MIN : 0}px`,
      '--sw-chat': `${columns.rightbar}px`,
      '--sw-rightbar': `${rightbarTrack}px`,
    } as CSSProperties} data-narrow={narrow || undefined} data-sidebar-collapsed={sidebarCollapsed || undefined}>
      {drawerOpen && <div className="sw-drawer-mask" aria-hidden="true" onClick={toggleSidebar} />}
      <aside ref={sidebarElement} id="sw-sidebar" className="sw-sidebar" aria-label="工作台侧栏"
        role={narrow ? 'dialog' : undefined} aria-modal={drawerOpen || undefined} hidden={narrow && sidebarCollapsed}>
        {drawerOpen && <Button className="sw-drawer-close" type="button" size="sm" variant="outline"
          aria-label="关闭导航" data-modal-autofocus onClick={toggleSidebar}><IconCloseOutlineRegular size={16} /></Button>}
        <nav aria-label="语义工作台导航" className="sw-nav" data-compact={sidebarCollapsed || undefined}>
          {(Object.keys(tabs) as Tab[]).map((key) => {
            const { label, Icon } = tabs[key];
            return <button type="button" key={key} title={label} aria-label={label}
              aria-current={workbenchVisible && key === tab ? 'page' : undefined} onClick={() => pick(key)}>
              <Icon size={sidebarCollapsed ? 18 : 16} />{!sidebarCollapsed && <span>{label}</span>}
            </button>;
          })}
        </nav>
        <div className="sw-native-sidebar">
          {renderSlot('sidebar', { collapsed: sidebarCollapsed, width: sidebarWidth, drawer: false }, {
            fallback: <p className="sw-host-notice" role="status">原生侧栏暂不可用。</p>,
          })}
        </div>
        {!narrow && !sidebarCollapsed && <ColumnHandle side="sidebar" label="调整侧栏宽度" controls="sw-sidebar"
          width={columns.sidebar} min={SIDEBAR_MIN} max={sidebarMax} onPreview={setSidebarPreview} onCommit={(next) => {
            actions.setSidebar(next);
            widthPreferences.set({ ...widthPreferences.getSnapshot(), sidebar: next });
          }} />}
      </aside>
      <header className="sw-top" {...{ inert: drawerOpen ? '' : undefined }}>
        {narrow && <Button ref={navTrigger} type="button" size="sm" variant="outline" aria-expanded={drawerOpen}
          aria-controls="sw-sidebar" onClick={toggleSidebar}>导航</Button>}
        <h1>语义工作台</h1>
        <Button type="button" size="sm" variant="outline" aria-expanded={chatOpen} aria-controls="sw-conversation"
          onClick={() => setConversation(!chatOpen)}>{chatOpen ? '收起会话' : '展开会话'}</Button>
      </header>
      <div className="sw-content" data-chat-overlay={chatOverlay || undefined}
        data-chat-notice={chatAsOverlay && !chatAvailable || undefined} {...{ inert: drawerOpen ? '' : undefined }}>
        <main className="sw-main" aria-label="语义工作区" {...{ inert: chatOverlay ? '' : undefined }}>
          <div className="sw-panes" hidden={!workbenchVisible}>
            {visited.has('assets') && <div className="sw-pane" hidden={tab !== 'assets'}>
              <AssetDirectory selected={asset} onSelect={selectAsset} revision={assetRevision} onOpenConversation={openConversation}
                onOpenReview={(value) => { selectReview(value); pick('reviews'); }} />
            </div>}
            {visited.has('reviews') && <div className="sw-pane" hidden={tab !== 'reviews'}>
              <AssetReviews active={workbenchVisible && tab === 'reviews'} selected={review} onSelect={selectReview} onOpenConversation={openConversation}
                onSettled={() => setAssetRevision((revision) => revision + 1)} />
            </div>}
            {visited.has('metrics') && <div className="sw-pane" hidden={tab !== 'metrics'}>
              <ProposalReviews kind="metric" rememberSelection onOpenConversation={openConversation} />
            </div>}
          </div>
          {activePanel !== null && <div className="sw-native-panel">{renderSlot('main', {}, {
            entryKey: activePanel,
            fallback: <div className="sw-host-notice"><WorkbenchEmpty title="原生面板暂不可用。"
              action="返回工作区" onAction={showWorkbench} /></div>,
          })}</div>}
        </main>
        <aside id="sw-conversation" className="sw-chat" aria-label="DSH 会话" hidden={!chatOpen}>
          {renderSlot('main', {}, {
            entryKey: 'conversation',
            fallback: <div className="sw-host-notice"><WorkbenchEmpty title="原生会话暂不可用。"
              action="返回工作区" onAction={() => setConversation(false)} /></div>,
          })}
          {columns.rightbar > 0 && chatMax > RIGHTBAR_MIN && <ColumnHandle side="chat" label="调整会话栏宽度"
            controls="sw-conversation" width={columns.rightbar} min={RIGHTBAR_MIN} max={chatMax} onPreview={setChatPreview} onCommit={(next) => {
              setChatPreference(next);
              widthPreferences.set({ ...widthPreferences.getSnapshot(), chat: next });
            }} />}
        </aside>
        <div className="sw-rightbar" hidden={!chatOpen}>
          {renderSlot('rightbar', { width: nativeWidth, viewportWidth: width, canShow: nativeWidth >= RIGHTBAR_MIN })}
        </div>
      </div>
      <div className="sw-bottom" {...{ inert: drawerOpen ? '' : undefined }}>{renderSlot('shell.bottom', {})}</div>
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
    const widthPreferences = createSnapshotStore<WidthPreferences>({}, { persist: { name: 'dsh.semantic-workbench.column-widths' } });
    const restoreSidebarWidth = () => {
      const saved = widthPreferences.getSnapshot()?.sidebar;
      if (typeof saved === 'number' && Number.isFinite(saved)) instance.actions.setSidebar(saved);
    };
    restoreSidebarWidth();
    const panelInfo: HostObservable<PanelInfo> = {
      getSnapshot: () => instance.getSnapshot().panelInfo,
      subscribe: (listener) => instance.subscribe(listener),
    };
    const native = new LayoutController(instance.actions,
      (id) => ctx.slots.entries('main').some((entry) => entry.options.key === id), panelInfo);
    const hasConversation: HostObservable<boolean> = {
      subscribe: (listener) => ctx.slots.subscribe('main', listener),
      getSnapshot: () => ctx.slots.entries('main').some(({ options }) => options.key === 'conversation'),
    };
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
      selectPanel: (id) => {
        native.selectPanel(id);
        closeDrawer();
        if (id === null) setConversation(true);
        else if (instance.getSnapshot().layoutInfo.viewportWidth < CENTER_MIN + RIGHTBAR_MIN) setConversation(false);
      },
      beginNavigation: () => native.beginNavigation(),
      toggleSidebar: () => {
        const { viewportWidth, sidebar } = instance.getSnapshot().layoutInfo;
        native.toggleSidebar();
        if (sidebar === 0 && viewportWidth >= SIDEBAR_AUTO_COLLAPSE) restoreSidebarWidth();
      },
      openRightbar: (track, fullscreen) => native.openRightbar(track, fullscreen),
      closeRightbar: () => native.closeRightbar(),
    };
    const stopPanelInfo = ctx.slots.provideRoot({ hooks: { panelInfo } });
    const stopLayout = ctx.reflect.provide('layout', layout);
    const stopFrame = ctx.slots.register({
      name: 'root', children, store,
      inject: (): FrameControls => ({
        conversation, hasConversation, setConversation, toggleSidebar: layout.toggleSidebar, widthPreferences,
        showWorkbench: () => { native.selectPanel(null); closeDrawer(); },
      }),
    }, WorkbenchFrame);
    const stopPanels = ctx.slots.subscribe('main', () =>
      instance.actions.retainMainPanels(ctx.slots.entries('main').flatMap(({ options }) => options.key ?? [])));
    return () => { stopPanels(); stopFrame(); stopPanelInfo(); native.dispose(); void stopLayout(); };
  });
}
