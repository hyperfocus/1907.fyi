/**
 * Shared exclusive lock for admin mutations and selection changes.
 * Prevents concurrent Save / Publish / Cancel / Archive / selection races.
 */
export class OperationLock {
  private busy = false;
  private readonly listeners = new Set<(busy: boolean) => void>();

  get isBusy(): boolean {
    return this.busy;
  }

  subscribe(listener: (busy: boolean) => void): () => void {
    this.listeners.add(listener);
    listener(this.busy);
    return () => this.listeners.delete(listener);
  }

  async run<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (this.busy) return undefined;
    this.setBusy(true);
    try {
      return await work();
    } finally {
      this.setBusy(false);
    }
  }

  private setBusy(next: boolean): void {
    this.busy = next;
    for (const listener of this.listeners) listener(next);
  }
}
