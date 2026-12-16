/**
 * Tracks when the open calendar editor is out of date with a committed bulk write.
 * Local edits may stay visible, but Save/Publish must wait until the record is reconciled.
 */
export class StaleEditorGuard {
  private stale = false;

  get needsReconcile(): boolean {
    return this.stale;
  }

  markStale(): void {
    this.stale = true;
  }

  clear(): void {
    this.stale = false;
  }

  blockMessage(): string {
    return 'The open event changed outside this form. Your edits are preserved, but Save and Publish stay blocked until you reload the selected event.';
  }
}

/**
 * Run list refresh and editor reconciliation independently so a refresh failure
 * cannot skip stale-editor protection.
 */
export async function runBulkFollowUp(options: {
  refresh: () => Promise<void>;
  reconcile: () => Promise<void>;
}): Promise<{ refreshError?: string }> {
  let refreshError: string | undefined;
  try {
    await options.refresh();
  } catch (error) {
    refreshError = error instanceof Error ? error.message : 'List refresh failed.';
  }
  await options.reconcile();
  return { refreshError };
}
