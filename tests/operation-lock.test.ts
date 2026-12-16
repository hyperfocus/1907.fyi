import { describe, expect, it } from 'vitest';
import { OperationLock } from '../src/lib/ui/operation-lock';

describe('OperationLock', () => {
  it('rejects concurrent work while an operation is in flight', async () => {
    const lock = new OperationLock();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = lock.run(async () => {
      await gate;
      return 'first';
    });

    await Promise.resolve();
    expect(lock.isBusy).toBe(true);
    const second = await lock.run(async () => 'second');
    expect(second).toBeUndefined();

    release();
    await expect(first).resolves.toBe('first');
    expect(lock.isBusy).toBe(false);
  });
});
