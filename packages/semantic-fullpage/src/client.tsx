import type { Context } from '@deepseek-ai/cordis';
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ILayout, PanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client';
import {
  CENTER_MIN, computeColumns, RIGHTBAR_DEFAULT_RATIO, RIGHTBAR_MIN,
  SIDEBAR_AUTO_COLLAPSE, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN,
} from '@deepseek-ai/dsh-client-ui-layout/src/client/columns.ts';
import { LayoutController } from '@deepseek-ai/dsh-client-ui-layout/src/client/service.ts';
import { createLayoutStore } from '@deepseek-ai/dsh-client-ui-layout/src/client/stores.ts';
import { ThemePresenter } from '@deepseek-ai/dsh-client-ui-layout/src/client/theme-presenter.ts';
import {
  Button, IconCloseOutlineRegular, IconDatabaseOutlineRegular, isBehindModal, useModalLayer,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-theme/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type { HostObservable, InjectFace, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { readSelection, writeSelection } from '../../semantic-plugin/src/browser-state.ts';
import { datasetLabels, environmentPath, isDatasetId, type DatasetId } from '../../semantic-plugin/src/evaluation-api.ts';
import { injectStyle } from '../../semantic-plugin/src/style.ts';
import { injectWorkbenchStyles, injectWorkbenchTokens } from '../../semantic-plugin/src/workbench-styles.ts';
import { WorkbenchEmpty } from '../../semantic-plugin/src/workbench-empty.tsx';
import { createAskAboutObject, createSemanticSession, mainSession, targetWorkspace } from './assistant-object-context.ts';
import { ColumnHandle } from './column-handle.tsx';
import { EvaluationReplayBody, replaySlot, type OpenEvaluationReplay } from './evaluation-replay.tsx';
import { WorkbenchPanel, workbenchPanelId, type WorkbenchControls } from './workbench-panel.tsx';
import evaluationStyles from './evaluation.css';
import shellStyles from './shell.css';

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap { semanticEvaluation: unknown; semanticAttachmentDraft: unknown }
}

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

/** Marks the full-page shell stylesheet in the document. */
const shellStyleAttribute = 'data-semantic-workbench-shell-style';
type WidthPreferences = { sidebar?: number; chat?: number };
type FrameControls = {
  environment: WorkbenchControls['environment'];
  conversation: HostObservable<boolean>;
  hasConversation: HostObservable<boolean>;
  setConversation: (value: boolean) => void;
  openBusiness: (fresh: boolean, maintenanceDraft?: boolean) => void;
  creation: HostObservable<'idle' | 'pending' | 'failed'>;
  showWorkbench: () => void;
  toggleSidebar: () => void;
  widthPreferences: ReturnType<typeof createSnapshotStore<WidthPreferences>>;
};
type FrameProps = PropsRuntime<'root'> & PropsStore<ReturnType<typeof createLayoutStore>> &
  PropsRenderSlots<keyof typeof children> & InjectFace<FrameControls>;

function WorkbenchFrame({ environment, renderSlot, usePanelInfo, useStore, actions, conversation, hasConversation, setConversation, showWorkbench,
  toggleSidebar, widthPreferences, openBusiness, creation }: FrameProps) {
  const activePanel = usePanelInfo((info) => info.activePanelId);
  const conversationOnly = activePanel === null;
  const workbenchVisible = activePanel === workbenchPanelId;
  const geometry = useStore((state) => state.layoutInfo);
  const creating = useSyncExternalStore(creation.subscribe, creation.getSnapshot);
  const mode = useSyncExternalStore(environment.subscribe, environment.getSnapshot);
  const chatRequested = useSyncExternalStore(conversation.subscribe, conversation.getSnapshot);
  const chatOpen = conversationOnly || chatRequested;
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
  const reservedRight = !conversationOnly && nativeTrackRequested && twoTrackLimit >= SIDEBAR_MIN ? 2 * RIGHTBAR_MIN : RIGHTBAR_MIN;
  const sidebarMax = chatOpen ? Math.min(SIDEBAR_MAX, width - CENTER_MIN - reservedRight) : SIDEBAR_MAX;
  const sidebar = narrow || sidebarCollapsed ? 0 : Math.min(sidebarPreview ?? geometry.sidebar, sidebarMax);
  const rail = narrow ? 0 : undefined;
  const nativePreference = geometry.rightbar ?? width * RIGHTBAR_DEFAULT_RATIO;
  // Reserve enough for the conversation before giving a separate track to the native dock.
  const nativeDock = computeColumns(width - (chatOpen && !conversationOnly ? RIGHTBAR_MIN : 0), sidebar, nativePreference, rail).rightbar;
  const rightbarTrack = nativeTrackRequested ? nativeDock : 0;
  const chatMax = computeColumns(width - rightbarTrack, sidebar, width, rail).rightbar;
  const requestedChat = chatPreview ?? chatPreference ?? Math.min(530, width * 0.34);
  const columns = computeColumns(width - rightbarTrack, sidebar, chatOpen && !conversationOnly ? requestedChat : 0, rail);
  // When only one right-side track fits, let the native dock overlay that track.
  const nativeWidth = nativeDock || columns.rightbar;
  const sidebarWidth = narrow ? Math.min(geometry.sidebar || SIDEBAR_DEFAULT, Math.max(0, width - 48)) : columns.sidebar;
  const chatAsOverlay = chatOpen && !conversationOnly && columns.rightbar === 0;
  const chatOverlay = chatAsOverlay && chatAvailable;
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
        <span className="sw-environment" data-evaluation={isDatasetId(mode) || undefined}>
          {isDatasetId(mode) ? datasetLabels[mode] + ' 评测' : mode === 'formal' ? '正式环境' : '环境未确认'}
        </span>
        {workbenchVisible && <Button type="button" size="sm" variant="outline" disabled={creating === 'pending'}
          title="默认使用 Semantic，已在原生选择器暂存的模式优先" onClick={() => openBusiness(true, isDatasetId(mode))}>新建 Semantic</Button>}
        {creating === 'failed' && <span className="sw-session-error" role="alert">创建会话失败，请检查工作区后重试。</span>}
        {conversationOnly
          ? <Button type="button" size="sm" variant="outline" onClick={showWorkbench}>返回语义工作台</Button>
          : <Button type="button" size="sm" variant="outline" aria-expanded={chatOpen} aria-controls="sw-conversation"
              onClick={() => chatOpen ? setConversation(false) : openBusiness(false)}>{chatOpen ? '收起会话' : '展开会话'}</Button>}
      </header>
      <div className="sw-content" data-chat-overlay={chatOverlay || undefined} data-conversation-only={conversationOnly || undefined}
        data-chat-notice={chatAsOverlay && !chatAvailable || undefined} {...{ inert: drawerOpen ? '' : undefined }}>
        <main className="sw-main" hidden={conversationOnly} aria-label="语义工作区" {...{ inert: chatOverlay ? '' : undefined }}>
          <div className="sw-workbench-mount" hidden={!workbenchVisible}>
            {renderSlot('main', {}, { entryKey: workbenchPanelId })}
          </div>
          {activePanel !== null && !workbenchVisible && <div className="sw-native-panel">{renderSlot('main', {}, {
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
    const disposeTokens = injectWorkbenchTokens();
    const disposeShared = injectWorkbenchStyles();
    const disposeShell = injectStyle(shellStyleAttribute, shellStyles + evaluationStyles);
    const presenter = new ThemePresenter();
    presenter.apply(ctx.theme.getTheme());
    const stopTheme = ctx.on('theme/change', (theme) => presenter.apply(theme));
    return () => { stopTheme(); presenter.dispose(); disposeTokens(); disposeShared(); disposeShell(); };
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
    let returnToObject: (() => void) | undefined;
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
      if (!value && returnToObject) {
        requestAnimationFrame(returnToObject);
        returnToObject = undefined;
      }
    };
    // The locked dock treats null as an on-screen conversation. Keep the real
    // panel selection for navigation while reporting the side conversation to
    // the host's conversation controls and dock.
    const conversationOnScreen: PanelInfo = { activePanelId: null };
    const conversationPanelInfo: HostObservable<PanelInfo> = {
      getSnapshot: () => {
        const selected = panelInfo.getSnapshot();
        return selected.activePanelId === workbenchPanelId && open ? conversationOnScreen : selected;
      },
      subscribe: (listener) => {
        const stopPanel = panelInfo.subscribe(listener);
        const stopConversation = conversation.subscribe(listener);
        return () => { stopPanel(); stopConversation(); };
      },
    };
    const closeDrawer = () => {
      const { viewportWidth, narrowExpanded } = instance.getSnapshot().layoutInfo;
      if (viewportWidth < SIDEBAR_AUTO_COLLAPSE && narrowExpanded) native.toggleSidebar();
    };
    let navigationRevision = 0;
    const layout: ILayout = {
      panelInfo: conversationPanelInfo,
      selectPanel: (id) => {
        navigationRevision++;
        // In the workbench, selecting a session reveals its side pane.
        const next = id === null && panelInfo.getSnapshot().activePanelId === workbenchPanelId ? workbenchPanelId : id;
        native.selectPanel(next);
        closeDrawer();
        if (id === null) setConversation(true);
        else if (instance.getSnapshot().layoutInfo.viewportWidth < CENTER_MIN + RIGHTBAR_MIN) setConversation(false);
      },
      beginNavigation: () => { navigationRevision++; return native.beginNavigation(); },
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
    const unavailable: WorkbenchControls['askAboutObject'] = async () => 'unavailable';
    let askAboutObject = unavailable;
    const creation = createSnapshotStore<'idle' | 'pending' | 'failed'>('idle');
    const environment = createSnapshotStore<'formal' | DatasetId | 'unknown'>('unknown');
    void fetch(new URL(environmentPath, document.baseURI), { cache: 'no-store' })
      .then(async response => {
        if (!response.ok) return;
        const { environment: mode } = await response.json();
        if (isDatasetId(mode) || mode === 'formal') environment.set(mode);
      }).catch(() => {});
    const unavailableSession = () => creation.set('failed');
    let openBusiness: FrameControls['openBusiness'] = unavailableSession;
    let openSource: WorkbenchControls['openSourceSession'] = () => false;
    const replayUnavailable: OpenEvaluationReplay = async () => { throw new Error('DSH session unavailable'); };
    let openReplay = replayUnavailable;
    const stopSessions = ctx.inject(['uiWorkspace', 'sessions', 'workspaces', 'conversation'], (scope) => {
      let installed = true;
      const { sessions, workspaces, uiWorkspace } = scope;
      // DSH persists text but disposes runtime attachments with the last binding.
      // Keep only displaced composers with attachments until the main view returns.
      const drafts = new Map<SessionId, SessionReference>();
      function releaseDrafts() {
        const { byId } = sessions.list.getSnapshot();
        const { archivedSessionIds } = workspaces.list.getSnapshot();
        for (const [id, reference] of drafts) {
          if (byId[id] && !byId[id].retainedBy.mainView && !archivedSessionIds.includes(id)) continue;
          drafts.delete(id);
          reference.release();
        }
      }
      const stopList = sessions.list.subscribe(releaseDrafts);
      const stopGroups = workspaces.list.subscribe(releaseDrafts);
      function openSession(id: SessionId) {
        const previous = mainSession(sessions.list.getSnapshot())?.id;
        const binding = previous && previous !== id && sessions.binding(previous);
        const keep = binding && scope.conversation.input.for(binding.ctx).state.getSnapshot().attachmentIds.length
          ? sessions.retain(binding.sessionId, { source: 'semanticAttachmentDraft' }) : undefined;
        try {
          uiWorkspace.openSession(id);
          setConversation(true);
        } finally {
          if (keep) {
            drafts.set(keep.sessionId, keep);
            releaseDrafts();
          }
        }
      }
      openBusiness = (fresh, maintenanceDraft) => {
        const list = sessions.list.getSnapshot();
        const current = mainSession(list);
        if (!fresh && current) {
          if (creation.getSnapshot() === 'failed') creation.set('idle');
          setConversation(true);
          return;
        }
        if (creation.getSnapshot() === 'pending') return;
        const groups = workspaces.list.getSnapshot();
        const workspace = targetWorkspace(groups, list, current) ?? targetWorkspace(groups, list, undefined);
        if (!workspace) return creation.set('failed');
        const navigation = layout.beginNavigation();
        creation.set('pending');
        void createSemanticSession(sessions, workspace).then((id) => {
          if (!installed) return;
          const latest = sessions.list.getSnapshot();
          const selected = mainSession(latest);
          if (navigation.aborted || selected?.id !== current?.id) return creation.set('idle');
          const groups = workspaces.list.getSnapshot();
          const destination = targetWorkspace(groups, latest, selected) ?? targetWorkspace(groups, latest, undefined);
          if (!latest.byId[id] || groups.archivedSessionIds.includes(id) ||
              destination?.workspaceId !== workspace.workspaceId ||
              groups.items.some((item) => item.workspaceId !== workspace.workspaceId && item.sessionIds.includes(id))) {
            return creation.set('failed');
          }
          openSession(id);
          const binding = sessions.binding(id);
          if (maintenanceDraft && binding && latest.byId[id].blank) {
            scope.conversation.input.requestDraftInitialization(binding, {
              prompt: '请维护当前已授权数据库的 Semantic 知识。先核对已有定义、人工决定和待处理变更，再阅读工作区业务文档。\n' +
                '如已开放维护问答，按库分批阅读。题意和提示中明确的业务说明可作为依据，参考 SQL 用于核对。' +
                '核实适用范围，维护有据且可复用的统计口径，包括只出现一次的简单计数。区分固定条件与临时参数。\n' +
                '复用有效证据。仅对影响维护决定且数据能回答的缺口，用获准的 SQLite 只读查询核实，只取判断所需的最少信息。\n' +
                '优先复用已有知识，只为有依据的缺口提交变更，补齐必要依赖。回查审批和发布状态，对照材料检查遗漏，说明仍需澄清的问题。',
              whenDraftExists: 'keep',
            });
          }
          creation.set('idle');
        }).catch(() => { if (installed) creation.set(navigation.aborted ? 'idle' : 'failed'); });
      };
      askAboutObject = createAskAboutObject({
        uiWorkspace: scope.uiWorkspace, sessions: scope.sessions, workspaces: scope.workspaces, conversation: scope.conversation,
        navigationRevision: () => navigationRevision,
        available: () => installed && hasConversation.getSnapshot(),
        reveal: (restoreFocus) => {
          const revision = navigationRevision;
          returnToObject = () => { if (!open && navigationRevision === revision) restoreFocus(); };
          setConversation(true);
        },
        canFocus: () => open && panelInfo.getSnapshot().activePanelId === workbenchPanelId,
      });
      openSource = (id) => {
        const sessionId = id as SessionId;
        if (!Object.hasOwn(sessions.list.getSnapshot().byId, sessionId) ||
            workspaces.list.getSnapshot().archivedSessionIds.includes(sessionId)) return false;
        openSession(sessionId);
        return true;
      };
      openReplay = async (id, signal) => {
        const sessionId = id as SessionId;
        if (!Object.hasOwn(sessions.list.getSnapshot().byId, sessionId)) await sessions.refresh();
        signal.throwIfAborted();
        if (!workspaces.list.getSnapshot().archivedSessionIds.includes(sessionId)) throw new Error('DSH session is not archived');
        const reference = sessions.retain(sessionId, { source: 'semanticEvaluation', signal });
        const blocks = scope.conversation.blocks;
        const previous = blocks.storeFor(sessionId).getSnapshot();
        const block = { reason: '评测会话仅供查看。' };
        blocks.set(sessionId, block);
        const release = () => {
          signal.removeEventListener('abort', release);
          if (blocks.storeFor(sessionId).getSnapshot() === block) blocks.set(sessionId, previous);
          reference.release();
        };
        signal.addEventListener('abort', release, { once: true });
        try { await reference.ready; return reference; }
        catch (error) { release(); throw error; }
      };
      return () => {
        installed = false;
        creation.set('idle');
        askAboutObject = unavailable;
        openBusiness = unavailableSession;
        openSource = () => false;
        openReplay = replayUnavailable;
        stopList();
        stopGroups();
        for (const reference of drafts.values()) reference.release();
      };
    });
    const stopWorkbench = ctx.slots.inject('main', () => {
      const unregister = ctx.slots.register({
        name: 'main', key: workbenchPanelId, children: { [replaySlot]: { kind: 'single', scope: 'session' } },
        inject: (): WorkbenchControls => ({
          environment,
          startProposal: () => openBusiness(true), openConversation: () => openBusiness(false),
          openSourceSession: (id) => openSource(id),
          askAboutObject: (object, origin) => askAboutObject(object, origin),
          openEvaluationReplay: (id, signal) => openReplay(id, signal),
        }),
      }, WorkbenchPanel);
      instance.actions.selectPanel(workbenchPanelId);
      return unregister;
    });
    const stopReplay = ctx.slots.inject(replaySlot, () => ctx.slots.register({ name: replaySlot }, EvaluationReplayBody));
    const stopEntry = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id: workbenchPanelId, order: -1, label: '语义工作台',
    }, ({ size }) => <IconDatabaseOutlineRegular size={size} />));
    // The replacement root owns this slot. The locked renderer supports a
    // child hook override, although the stock rightbar declaration omits it.
    const rightbar = { ...children.rightbar, inject: { hooks: { panelInfo: conversationPanelInfo } } };
    const stopFrame = ctx.slots.register({
      name: 'root', store,
      children: { ...children, rightbar: rightbar as typeof children.rightbar },
      inject: (): FrameControls => ({
        environment,
        conversation, hasConversation, setConversation, creation, openBusiness: (fresh, draft) => openBusiness(fresh, draft), toggleSidebar: layout.toggleSidebar, widthPreferences,
        showWorkbench: () => layout.selectPanel(workbenchPanelId),
      }),
    }, WorkbenchFrame);
    const stopPanels = ctx.slots.subscribe('main', () =>
      instance.actions.retainMainPanels(ctx.slots.entries('main').flatMap(({ options }) => options.key ?? [])));
    return () => {
      stopPanels(); stopEntry(); stopReplay(); stopWorkbench(); stopFrame(); stopPanelInfo(); native.dispose();
      void stopSessions.dispose(); void stopLayout();
    };
  });
}
