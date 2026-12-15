import type { ISessions, SessionListState, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { IWorkspaces, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client';
import type { IConversation } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client';
import { assetEditsPath, knowledgeObjectsPath, type KnowledgeObjectKind } from '../../semantic-plugin/src/review-api.ts';

export type AssistantObject = { kind: 'asset' | KnowledgeObjectKind; id: string };
type InsertResult = 'applied' | 'changed' | 'missing' | 'lookup-failed' | 'unavailable' | 'input-unavailable' | 'create-failed' | 'blocked';
export type AskAboutObject = (object: AssistantObject, origin: { isCurrent: () => boolean; restoreFocus: () => void }) => Promise<InsertResult>;

export function mainSession(sessions: SessionListState) {
  // DSH's Workspace browser identifies the main view by this retention source.
  return Object.values(sessions.byId).find(({ retainedBy }) => (retainedBy.mainView ?? 0) > 0);
}

export function targetWorkspace(workspaces: WorkspaceSnapshot, sessions: SessionListState, session: ReturnType<typeof mainSession>) {
  if (session) return workspaces.items.find(({ sessionIds }) => sessionIds.includes(session.id));
  // Match native New Session's recent-workspace choice, with host order breaking ties.
  let recent: WorkspaceSnapshot['items'][number] | undefined;
  let latest = -Infinity;
  for (const workspace of workspaces.items) {
    const sessionTime = workspace.sessionIds.reduce((time, id) => Math.max(time, sessions.byId[id]?.updatedAt ?? -Infinity), -Infinity);
    const lastUsed = sessionTime === -Infinity ? Date.parse(workspace.createdAt) : sessionTime;
    if (!recent || lastUsed > latest) {
      recent = workspace;
      latest = lastUsed;
    }
  }
  return recent;
}

export function createSemanticSession(sessions: ISessions, workspace: WorkspaceSnapshot['items'][number]) {
  // An unnamed create avoids reusing another blank composer and its draft.
  return sessions.create({ workspaceId: workspace.workspaceId, agentPreset: 'semantic' });
}

async function checkPublishedObject({ kind, id }: AssistantObject) {
  const url = new URL(kind === 'asset' ? assetEditsPath : knowledgeObjectsPath, document.baseURI);
  url.searchParams.set('id', id);
  url.searchParams.set('exists', '1');
  if (kind !== 'asset') url.searchParams.set('kind', kind);
  try {
    const response = await fetch(url, { cache: 'no-store' });
    return response.ok ? 'exists' : response.status === 404 ? 'missing' : 'lookup-failed';
  } catch {
    return 'lookup-failed';
  }
}

export function createAskAboutObject({ sessions, workspaces, conversation, uiWorkspace, navigationRevision, available, reveal, canFocus }: {
  sessions: ISessions;
  workspaces: IWorkspaces;
  conversation: Pick<IConversation, 'input' | 'blocks'>;
  uiWorkspace: UiWorkspace;
  navigationRevision: () => number;
  available: () => boolean;
  reveal: (restoreFocus: () => void) => void;
  canFocus: () => boolean;
}): AskAboutObject {
  const { input, blocks } = conversation;
  return async (object, origin) => {
    if (!available()) return 'unavailable';
    const revision = navigationRevision();
    const sessionList = sessions.list.getSnapshot();
    const current = mainSession(sessionList);
    const workspaceList = workspaces.list.getSnapshot();
    const workspace = targetWorkspace(workspaceList, sessionList, current);
    if (current && workspaceList.archivedSessionIds.includes(current.id)) return 'unavailable';

    let reference: SessionReference | undefined;
    let changed = false;
    // The session placeholder is synchronous, but workspace membership can arrive later.
    let attached = Boolean(current && workspace);
    function observeTarget() {
      const nextList = sessions.list.getSnapshot();
      const next = mainSession(nextList);
      const nextWorkspaces = workspaces.list.getSnapshot();
      changed ||= next?.id !== current?.id ||
        targetWorkspace(nextWorkspaces, nextList, next)?.workspaceId !== workspace?.workspaceId;
      const target = current?.id ?? reference?.sessionId;
      if (changed || !target) return;
      const owner = nextWorkspaces.items.find((item) => item.sessionIds.includes(target));
      changed = !nextList.byId[target] || nextWorkspaces.archivedSessionIds.includes(target) ||
        (owner ? owner.workspaceId !== workspace?.workspaceId : attached);
      attached ||= Boolean(owner);
    }
    const stopSessions = sessions.list.subscribe(observeTarget);
    const stopWorkspaces = workspaces.list.subscribe(observeTarget);
    const stillCurrent = () => {
      observeTarget();
      return !changed && navigationRevision() === revision && origin.isCurrent();
    };

    let stopDraft: (() => void) | undefined;
    function watchDraft(target: SessionReference) {
      const existingInput = input.for(target.binding.ctx);
      // Retaining and resolving the native input imports its draft synchronously.
      // Capture that currency before the first remote lookup can yield.
      const { draftRev, attachmentIds } = existingInput.state.getSnapshot();
      stopDraft = existingInput.state.subscribe(() => {
        const next = existingInput.state.getSnapshot();
        changed ||= next.draftRev !== draftRev || next.attachmentIds !== attachmentIds;
      });
    }
    try {
      if (current) {
        reference = sessions.retain(current.id, { source: 'semanticObjectContext' });
        watchDraft(reference);
      }
      const status = await checkPublishedObject(object);
      if (!stillCurrent()) return 'changed';
      if (status !== 'exists') return status;
      if (!available()) return 'unavailable';
      // The native blank composer asks for a workspace before accepting input.
      if (!workspace && current?.blank && workspaces.list.getSnapshot().phase === 'ready') return 'input-unavailable';

      if (!reference) {
        if (!workspace) return 'input-unavailable';
        try {
          const id = await createSemanticSession(sessions, workspace);
          if (!stillCurrent()) return 'changed';
          reference = sessions.retain(id, { source: 'semanticObjectContext' });
          watchDraft(reference);
          observeTarget();
          await reference.ready;
        } catch {
          return stillCurrent() ? 'create-failed' : 'changed';
        }
        if (!stillCurrent()) return 'changed';
        const refreshed = await checkPublishedObject(object);
        if (!stillCurrent()) return 'changed';
        if (refreshed !== 'exists') return refreshed;
        if (!available()) return 'unavailable';
      }

      const binding = reference.binding;
      if (blocks.storeFor(binding.sessionId).getSnapshot()) return 'input-unavailable';
      const editor = input.for(binding.ctx);
      const result = input.requestDraftInitialization(binding, {
        prompt: `知识对象 ${object.kind}: ${object.id}`, whenDraftExists: 'append',
      });
      if (result !== 'applied') return 'blocked';
      if (!current) uiWorkspace.openSession(binding.sessionId);
      reveal(origin.restoreFocus);
      const focusRevision = navigationRevision();
      requestAnimationFrame(() => {
        if (available() && canFocus() && navigationRevision() === focusRevision &&
            mainSession(sessions.list.getSnapshot())?.id === binding.sessionId) editor.focus();
      });
      return 'applied';
    } catch {
      return stillCurrent() ? 'unavailable' : 'changed';
    } finally {
      stopDraft?.();
      stopWorkspaces();
      stopSessions();
      reference?.release();
    }
  };
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    semanticObjectContext: unknown;
  }
}
