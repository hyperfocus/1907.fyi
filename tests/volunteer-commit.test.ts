import { describe, expect, it, vi } from 'vitest';
import { resolveAfterCommit } from '../src/lib/firebase/volunteer-commit';

describe('resolveAfterCommit', () => {
  it('returns refreshed value when the post-commit read succeeds', async () => {
    const committed = { id: 'a', status: 'confirmed' as const };
    const refreshed = { id: 'a', status: 'confirmed' as const, displayName: 'Member' };
    const result = await resolveAfterCommit(committed, async () => refreshed);
    expect(result).toEqual({ value: refreshed });
  });

  it('keeps the committed registration outcome when refresh returns null', async () => {
    const committed = { id: 'a', status: 'confirmed' as const };
    const result = await resolveAfterCommit(committed, async () => null);
    expect(result.value).toEqual(committed);
    expect(result.refreshError).toMatch(/re-read/i);
  });

  it('keeps the committed cancellation outcome when refresh throws', async () => {
    const committed = { id: 'a', status: 'cancelled' as const };
    const result = await resolveAfterCommit(committed, async () => {
      throw new Error('offline');
    });
    expect(result.value).toEqual(committed);
    expect(result.refreshError).toBe('offline');
  });

  it('does not treat a successful write as failed when refresh rejects', async () => {
    const refresh = vi.fn(async () => {
      throw new Error('permission-denied');
    });
    const committed = { id: 'uid', status: 'confirmed' as const };
    const result = await resolveAfterCommit(committed, refresh);
    expect(refresh).toHaveBeenCalledOnce();
    expect(result.value.status).toBe('confirmed');
    expect(result.refreshError).toBe('permission-denied');
  });
});
