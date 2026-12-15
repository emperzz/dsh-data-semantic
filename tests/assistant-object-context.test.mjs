import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAskAboutObject } from '../packages/semantic-fullpage/src/assistant-object-context.ts';

const object = { kind: 'asset', id: 'analytics.orders' };
const session = { id: 'existing', updatedAt: 0, retainedBy: { mainView: 1 } };
const workspace = (workspaceId, sessionIds, createdAt = '2026-12-05T00:00:00Z') => ({ workspaceId, sessionIds, createdAt });

function observable(value) {
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    set(next) { value = next; for (const listener of listeners) listener(); },
  };
}

function fixture(t, { current = session, create = async () => 'new', result = 'applied', composerBlock, ready } = {}) {
  const groups = observable({ items: [workspace('orders', current ? [current.id] : [])], archivedSessionIds: [] });
  const list = observable({ byId: current ? { [current.id]: current } : {} });
  const editor = { state: observable({ draftRev: 0, attachmentIds: [], draft: '原草稿' }), focus: t.mock.fn() };
  const append = t.mock.fn(() => result);
  const open = t.mock.fn();
  const reveal = t.mock.fn();
  globalThis.document = { baseURI: 'http://localhost/' };
  t.after(() => { delete globalThis.document; });
  const lookup = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 200 }));
  const ask = createAskAboutObject({
    sessions: { list, create: async (options) => {
      const id = await create(options);
      list.set({ byId: { ...list.getSnapshot().byId, [id]: { id, blank: true, retainedBy: {} } } });
      return id;
    }, retain: (id) => ({ sessionId: id, ready: ready?.(), binding: { sessionId: id, ctx: {} }, release() {} }) },
    workspaces: { list: groups },
    conversation: { input: { for: () => editor, requestDraftInitialization: append }, blocks: { storeFor: () => observable(composerBlock) } },
    uiWorkspace: { openSession: open },
    navigationRevision: () => 0, available: () => true, canFocus: () => true, reveal,
  });
  return { ask: () => ask(object, { isCurrent: () => true, restoreFocus() {} }), list, groups, editor, append, open, reveal, lookup };
}

test('session creation failure leaves the workbench in place', async (t) => {
  const { ask, lookup, append, open, reveal } = fixture(t, {
    current: null,
    create: async () => { throw new Error('Host refused to create the session'); },
  });
  assert.equal(await ask(), 'create-failed');
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(append.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
  assert.equal(reveal.mock.callCount(), 0);
});

test('a native composer block prevents any append before revealing the input', async (t) => {
  const { ask, append, reveal } = fixture(t, { composerBlock: { reason: 'Choose a model' }, result: 'blocked' });
  assert.equal(await ask(), 'input-unavailable');
  assert.equal(append.mock.callCount(), 0);
  assert.equal(reveal.mock.callCount(), 0);
});

test('a blank session without a workspace cannot receive a reference into an inert composer', async (t) => {
  const { ask, groups, append, reveal } = fixture(t, { current: { ...session, blank: true }, result: 'blocked' });
  groups.set({ items: [], archivedSessionIds: [], phase: 'ready' });
  assert.equal(await ask(), 'input-unavailable');
  assert.equal(append.mock.callCount(), 0);
  assert.equal(reveal.mock.callCount(), 0);
});

test('the recent workspace considers the creation date when it has no prior sessions', async (t) => {
  const create = t.mock.fn(async () => { throw new Error('Stop after recording the workspace'); });
  const { ask, groups } = fixture(t, { current: null, create });
  groups.set({ items: [workspace('old', []), workspace('newer', [], '2026-12-06T00:00:00Z')], archivedSessionIds: [] });
  assert.equal(await ask(), 'create-failed');
  assert.deepEqual(create.mock.calls[0].arguments, [{ workspaceId: 'newer', agentPreset: 'semantic' }]);
});

test('a host-blocked append leaves the current draft in place and surfaces a retryable result', async (t) => {
  const { ask, append, reveal, editor } = fixture(t, { result: 'blocked' });
  assert.equal(await ask(), 'blocked');
  assert.equal(append.mock.callCount(), 1);
  assert.equal(reveal.mock.callCount(), 0);
  assert.equal(editor.state.getSnapshot().draft, '原草稿');
});

test('selecting a session while creation is pending cancels the original append even after switching back', async (t) => {
  const creating = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { ask, list, append, open } = fixture(t, { current: null, create: () => { creating.resolve(); return release.promise; } });
  const result = ask();
  await creating.promise;
  list.set({ byId: { existing: session } });
  list.set({ byId: {} });
  release.resolve('new');
  assert.equal(await result, 'changed');
  assert.equal(append.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
});

test('moving the target session to a different workspace during the lookup cancels the append', async (t) => {
  const response = Promise.withResolvers();
  const { ask, lookup, groups, append } = fixture(t);
  lookup.mock.mockImplementation(() => response.promise);
  const result = ask();
  groups.set({ items: [workspace('different', [session.id])], archivedSessionIds: [] });
  response.resolve(new Response(null, { status: 200 }));
  assert.equal(await result, 'changed');
  assert.equal(append.mock.callCount(), 0);
});

test('an object removed while the host creates a session is checked again before selecting the session', async (t) => {
  const { ask, lookup, append, open } = fixture(t, { current: null });
  lookup.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }), 1);
  assert.equal(await ask(), 'missing');
  assert.equal(lookup.mock.callCount(), 2);
  for (const { arguments: [url] } of lookup.mock.calls) assert.equal(url.searchParams.get('exists'), '1');
  assert.equal(append.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
});

for (const update of [{ draftRev: 1 }, { attachmentIds: ['new-image'] }]) {
  test('new Semantic draft guard during recheck: ' + Object.keys(update)[0], async (t) => {
    const create = t.mock.fn(async () => 'new');
    const { ask, lookup, editor, open, append } = fixture(t, { current: null, create });
    lookup.mock.mockImplementationOnce(async () => {
      editor.state.set({ ...editor.state.getSnapshot(), ...update });
      return new Response(null, { status: 200 });
    }, 1);
    assert.equal(await ask(), 'changed');
    assert.deepEqual(create.mock.calls[0].arguments, [{ workspaceId: 'orders', agentPreset: 'semantic' }]);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(append.mock.callCount(), 0);
  });
}

test('a failed native opening never appends a reference into an unusable new composer', async (t) => {
  const { ask, append, open } = fixture(t, { current: null, ready: () => Promise.reject(new Error('unavailable')) });
  assert.equal(await ask(), 'create-failed');
  assert.equal(append.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
});

for (const change of ['archive', 'move', 'remove', 'detach']) {
  test('new Semantic target is invalidated on ' + change + ' during recheck', async (t) => {
    const { ask, groups, list, lookup, open, append } = fixture(t, { current: null });
    lookup.mock.mockImplementationOnce(async () => {
      groups.set({ items: [workspace('orders', ['new'])], archivedSessionIds: [] });
      if (change === 'remove') list.set({ byId: {} });
      else groups.set({
        items: [workspace('orders', []), workspace('other', change === 'move' ? ['new'] : [])],
        archivedSessionIds: change === 'archive' ? ['new'] : [],
      });
      return new Response(null, { status: 200 });
    }, 1);
    assert.equal(await ask(), 'changed');
    assert.equal(open.mock.callCount(), 0);
    assert.equal(append.mock.callCount(), 0);
  });
}
