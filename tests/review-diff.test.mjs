import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareSnapshots, locateSnapshotPath } from '../packages/semantic-plugin/src/review-diff.ts';

test('appending a column and reordering the same columns report distinct changes', () => {
  const id = { name: 'id', field_id: 'shared' };
  const status = { name: 'status', field_id: 'shared' };
  const added = { name: 'created_at' };
  const before = { columns: [id, status] };
  assert.deepEqual(compareSnapshots(before, { columns: [id, status, added] }, 'asset'), [
    { path: '/columns/2', columnName: 'created_at', before: undefined, after: added },
  ]);
  assert.deepEqual(compareSnapshots(before, { columns: [status, id] }, 'asset'), [
    { path: '/columns', columnOrder: true, before: ['id', 'status'], after: ['status', 'id'] },
  ]);
});

test('duplicate names do not discard changes in a historical snapshot', () => {
  const first = { name: 'duplicate', notes: 'Before' };
  const second = { name: 'duplicate', notes: 'Unchanged' };
  assert.deepEqual(compareSnapshots({ columns: [first, second] }, {
    columns: [{ ...first, notes: 'After' }, second],
  }, 'asset'), [{ path: '/columns/0/notes', columnName: undefined, before: 'Before', after: 'After' }]);
});

test('nested changes keep escaped paths and a deleted element uses its parent even when its index is occupied', () => {
  const formula = { items: [{ 'a~/b': false }] };
  const changes = compareSnapshots({ formula }, { formula: { items: [{ 'a~/b': null }] } }, 'metric');
  assert.deepEqual(changes, [{ path: '/formula/items/0/a~0~1b', columnName: undefined, before: false, after: null }]);
  const snapshot = { columns: [{ name: 'remaining' }] };
  assert.deepEqual(locateSnapshotPath(snapshot, '/columns/0', true), { path: '/columns', value: snapshot.columns });
  assert.deepEqual(locateSnapshotPath(snapshot, '/columns/0/missing'), { path: '/columns/0', value: snapshot.columns[0] });
});
