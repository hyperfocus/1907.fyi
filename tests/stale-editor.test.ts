import { describe, expect, it, vi } from 'vitest';
import { runBulkFollowUp, StaleEditorGuard } from '../src/lib/ui/stale-editor';

describe('StaleEditorGuard', () => {
  it('blocks writes until cleared after marking stale', () => {
    const guard = new StaleEditorGuard();
    expect(guard.needsReconcile).toBe(false);
    guard.markStale();
    expect(guard.needsReconcile).toBe(true);
    expect(guard.blockMessage()).toMatch(/Save and Publish stay blocked/i);
    guard.clear();
    expect(guard.needsReconcile).toBe(false);
  });
});

describe('runBulkFollowUp', () => {
  it('runs reconciliation even when list refresh fails', async () => {
    const reconcile = vi.fn(async () => undefined);
    const result = await runBulkFollowUp({
      refresh: async () => {
        throw new Error('list unavailable');
      },
      reconcile,
    });
    expect(result.refreshError).toBe('list unavailable');
    expect(reconcile).toHaveBeenCalledOnce();
  });

  it('runs reconciliation after a successful refresh', async () => {
    const refresh = vi.fn(async () => undefined);
    const reconcile = vi.fn(async () => undefined);
    const result = await runBulkFollowUp({ refresh, reconcile });
    expect(result.refreshError).toBeUndefined();
    expect(refresh).toHaveBeenCalledOnce();
    expect(reconcile).toHaveBeenCalledOnce();
  });
});
