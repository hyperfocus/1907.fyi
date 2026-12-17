import type { NotificationDb } from './db.js';
import { toDate } from './time.js';

const MAX_ATTEMPTS = 3;

export async function claimWork(
  db: NotificationDb,
  path: string,
  owner: string,
  now: Date,
  leaseSeconds: number,
): Promise<{ claimed: true; generation: number } | { claimed: false }> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(path);
    if (!snap || snap.data.status !== 'pending') return { claimed: false };
    const due = toDate(snap.data.dueAt);
    if (!due || due.getTime() > now.getTime()) return { claimed: false };
    const generation = (typeof snap.data.claimGeneration === 'number' ? snap.data.claimGeneration : 0) + 1;
    tx.update(path, {
      status: 'claimed',
      leaseOwner: owner,
      leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1000),
      claimGeneration: generation,
      updatedAt: now,
    });
    return { claimed: true, generation };
  });
}

/** Claimed work whose lease has expired becomes pending so another tick can take it. */
export async function recoverExpiredLeases(db: NotificationDb, now: Date, limit: number): Promise<number> {
  const rows = await db.query({
    collection: 'reminderWork',
    filters: [
      { field: 'status', op: '==', value: 'claimed' },
      { field: 'leaseExpiresAt', op: '<', value: now },
    ],
    orderBy: { field: 'leaseExpiresAt', direction: 'asc' },
    limit,
  });
  let recovered = 0;
  for (const row of rows) {
    const released = await db.runTransaction(async (tx) => {
      const snap = await tx.get(row.path);
      if (!snap || snap.data.status !== 'claimed') return false;
      const expires = toDate(snap.data.leaseExpiresAt);
      if (!expires || expires.getTime() >= now.getTime()) return false;
      tx.update(row.path, {
        status: 'pending',
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      });
      return true;
    });
    if (released) recovered += 1;
  }
  return recovered;
}

export async function finishWork(
  db: NotificationDb,
  path: string,
  generation: number,
  now: Date,
  patch: Record<string, unknown>,
): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(path);
    if (!snap || snap.data.status !== 'claimed' || snap.data.claimGeneration !== generation) return false;
    tx.update(path, {
      ...patch,
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    return true;
  });
}

/** Bounded retry. Quiet-hours deferrals do not use this and do not burn an attempt. */
export async function releaseForRetry(
  db: NotificationDb,
  path: string,
  generation: number,
  now: Date,
): Promise<'retry' | 'exhausted'> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(path);
    if (!snap || snap.data.status !== 'claimed' || snap.data.claimGeneration !== generation) return 'exhausted';
    const attempts = (typeof snap.data.attemptCount === 'number' ? snap.data.attemptCount : 0) + 1;
    if (attempts >= MAX_ATTEMPTS) {
      tx.update(path, {
        status: 'done',
        attemptCount: attempts,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      });
      return 'exhausted';
    }
    const delay = Math.min(15 * 60_000, 30_000 * 2 ** (attempts - 1));
    tx.update(path, {
      status: 'pending',
      dueAt: new Date(now.getTime() + delay),
      attemptCount: attempts,
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    return 'retry';
  });
}
