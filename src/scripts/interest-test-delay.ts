import { FIREBASE_USE_EMULATORS } from '../lib/firebase/config';

/**
 * Emulator-only: lets browser tests hold an interest or volunteer operation after its server response arrives and
 * before the page handles it, so account changes and access checks can be placed in between. A point
 * marked in `fail` rejects once released, standing in for a failed server read. Does nothing in
 * production builds.
 */

export type InterestDelayPoint =
  | 'member-load'
  | 'submit'
  | 'submit-recheck'
  | 'withdraw'
  | 'sharing'
  | 'my-committees'
  | 'admin-review'
  | 'coordinator-list'
  | 'coordinator-search'
  | 'coordinator-start'
  | 'coordinator-write'
  | 'finder-check'
  | 'finder-list'
  | 'finder-search'
  | 'finder-start'
  | 'finder-write'
  | 'attendance-list'
  | 'attendance-search'
  | 'attendance-start'
  | 'attendance-write'
  | 'attendance-check'
  | 'attendance-record'
  | 'mine-attendance'
  | 'volunteer-load'
  | 'volunteer-register'
  | 'volunteer-cancel'
  | 'volunteer-mine'
  | 'volunteer-mine-cancel'
  | 'my1907-commitments'
  | 'my1907-cancel';

const waiters = new Map<InterestDelayPoint, Array<() => void>>();

/** A test may preset `{ hold: { … } }` in an init script to hold the first load after navigation. */
export function installInterestTestDelay(): void {
  if (!FIREBASE_USE_EMULATORS || typeof window === 'undefined') return;
  const preset = window.__1907InterestDelay;
  if (typeof preset?.release === 'function') return;
  const gate: NonNullable<Window['__1907InterestDelay']> = {
    hold: { ...(preset?.hold ?? {}) },
    fail: { ...(preset?.fail ?? {}) },
    waiting: {},
    release(point) {
      gate.hold[point] = false;
      gate.waiting[point] = 0;
      const pending = waiters.get(point) ?? [];
      waiters.delete(point);
      for (const resolve of pending) resolve();
    },
    releaseOne(point) {
      const pending = waiters.get(point) ?? [];
      const first = pending.shift();
      if (!first) return;
      gate.waiting[point] = pending.length;
      first();
    },
  };
  window.__1907InterestDelay = gate;
}

export async function interestTestPause(point: InterestDelayPoint): Promise<void> {
  if (!FIREBASE_USE_EMULATORS || typeof window === 'undefined') return;
  const gate = window.__1907InterestDelay;
  if (!gate) return;
  if (gate.hold[point]) {
    gate.waiting[point] = (gate.waiting[point] ?? 0) + 1;
    await new Promise<void>((resolve) => {
      const pending = waiters.get(point) ?? [];
      pending.push(resolve);
      waiters.set(point, pending);
    });
  }
  if (gate.fail?.[point]) throw new Error('Simulated server failure (emulator test).');
}
