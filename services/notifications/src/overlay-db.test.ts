import { describe, expect, it } from 'vitest';
import { createMemoryDb } from './memory-db.js';
import { createOverlayDb } from './overlay-db.js';

const T0 = new Date('2026-06-15T15:00:00.000Z');

function at(minutes: number): Date {
  return new Date(T0.getTime() + minutes * 60_000);
}

describe('dry-run overlay', () => {
  it('widens live queries so simulated changes cannot hide rows that should appear', async () => {
    const live = createMemoryDb({
      'reminderWork/a': { status: 'pending', dueAt: at(1) },
      'reminderWork/b': { status: 'pending', dueAt: at(2) },
      'reminderWork/c': { status: 'pending', dueAt: at(3) },
      'reminderWork/d': { status: 'pending', dueAt: at(4) },
    });
    const overlay = createOverlayDb(live);
    await overlay.update('reminderWork/a', { status: 'claimed' });
    await overlay.update('reminderWork/b', { status: 'claimed' });
    await overlay.set('reminderWork/e', { status: 'pending', dueAt: at(0) });
    const rows = await overlay.query({
      collection: 'reminderWork',
      filters: [{ field: 'status', op: '==', value: 'pending' }],
      orderBy: { field: 'dueAt', direction: 'asc' },
      limit: 2,
    });
    expect(rows.map((row) => row.id)).toEqual(['e', 'c']);
    expect((await live.get('reminderWork/a'))?.data.status).toBe('pending');
    expect(await live.get('reminderWork/e')).toBeNull();
  });

  it('applies a transaction all at once or not at all', async () => {
    const live = createMemoryDb({ 'reminderWork/a': { status: 'pending' } });
    const overlay = createOverlayDb(live);
    await expect(
      overlay.runTransaction(async (tx) => {
        tx.update('reminderWork/a', { status: 'claimed' });
        tx.update('reminderWork/missing', { status: 'claimed' });
      }),
    ).rejects.toThrow('No document at reminderWork/missing');
    expect((await overlay.get('reminderWork/a'))?.data.status).toBe('pending');
    expect(overlay.changes()).toEqual([]);
  });

  it('reports the live document and the simulated result for each changed path', async () => {
    const live = createMemoryDb({
      'reminderWork/a': { status: 'pending' },
      'reminderWork/b': { status: 'pending' },
    });
    const overlay = createOverlayDb(live);
    await overlay.update('reminderWork/a', { status: 'claimed' });
    await overlay.update('reminderWork/a', { status: 'done' });
    await overlay.delete('reminderWork/b');
    await overlay.set('reminderWork/c', { status: 'pending' });
    expect(overlay.changes()).toEqual([
      { path: 'reminderWork/a', before: { status: 'pending' }, after: { status: 'done' } },
      { path: 'reminderWork/b', before: { status: 'pending' }, after: null },
      { path: 'reminderWork/c', before: null, after: { status: 'pending' } },
    ]);
    expect(await overlay.get('reminderWork/b')).toBeNull();
    expect(await live.query({ collection: 'reminderWork' })).toHaveLength(2);
  });

  it('serves seeded documents in place of live ones without counting them as changes', async () => {
    const live = createMemoryDb({
      'announcementDispatch/x': { status: 'paging', cursor: null },
      'announcementDispatch/y': { status: 'paging', cursor: null },
    });
    const overlay = createOverlayDb(live, async (path) =>
      path === 'announcementDispatch/y' ? { status: 'done', cursor: 'z' } : undefined,
    );
    overlay.preload('announcementDispatch/x', { status: 'paging', cursor: 'm' });
    const paging = await overlay.query({
      collection: 'announcementDispatch',
      filters: [{ field: 'status', op: '==', value: 'paging' }],
      limit: 5,
    });
    expect(paging.map((row) => [row.id, row.data.cursor])).toEqual([['x', 'm']]);
    expect((await overlay.get('announcementDispatch/y'))?.data.status).toBe('done');
    expect(overlay.changes()).toEqual([]);
  });
});
