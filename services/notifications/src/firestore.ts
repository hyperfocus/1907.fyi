import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import {
  FieldPath,
  getFirestore,
  type DocumentData,
  type Firestore,
  type Query,
  type Transaction,
  type UpdateData,
} from 'firebase-admin/firestore';
import { OPS_CONTROL_PATH, type NotificationsConfig } from './config.js';
import type { DocData, DocTransaction, NotificationDb, QuerySpec, StoredDoc } from './db.js';

/**
 * Admin SDK via Application Default Credentials.
 * The emulator host skips ADC so local runs do not need a service-account file.
 * Never pass a raw private key into this process from request data.
 */
export function initFirestore(projectId: string): Firestore {
  if (getApps().length === 0) {
    if (process.env.FIRESTORE_EMULATOR_HOST) {
      initializeApp({ projectId });
    } else {
      initializeApp({ credential: applicationDefault(), projectId });
    }
  }
  return getFirestore();
}

function asDoc(path: string, id: string, data: DocumentData | undefined): StoredDoc | null {
  if (!data) return null;
  return { path, id, data: data as DocData };
}

export function createAdminNotificationDb(config: NotificationsConfig): NotificationDb {
  const fs = initFirestore(config.projectId);

  const transactionApi = (tx: Transaction): DocTransaction => ({
    get: async (path) => {
      const snap = await tx.get(fs.doc(path));
      return snap.exists ? asDoc(path, snap.id, snap.data()) : null;
    },
    set: (path, data, options) => {
      tx.set(fs.doc(path), data, { merge: options?.merge ?? false });
    },
    update: (path, data) => {
      tx.update(fs.doc(path), data as UpdateData<DocumentData>);
    },
    delete: (path) => {
      tx.delete(fs.doc(path));
    },
  });

  return {
    async get(path) {
      const snap = await fs.doc(path).get();
      return snap.exists ? asDoc(path, snap.id, snap.data()) : null;
    },
    async set(path, data, options) {
      await fs.doc(path).set(data, { merge: options?.merge ?? false });
    },
    async update(path, data) {
      await fs.doc(path).update(data as UpdateData<DocumentData>);
    },
    async delete(path) {
      await fs.doc(path).delete();
    },
    async query(spec) {
      return runQuery(fs, spec);
    },
    runTransaction(fn) {
      return fs.runTransaction(async (tx) => fn(transactionApi(tx)));
    },
  };
}

async function runQuery(fs: Firestore, spec: QuerySpec): Promise<StoredDoc[]> {
  let query: Query = spec.group ? fs.collectionGroup(spec.collection) : fs.collection(spec.collection);
  for (const filter of spec.filters ?? []) {
    query = query.where(filter.field, filter.op, filter.value);
  }
  const orders: Array<{ field: string; direction: 'asc' | 'desc' }> = [];
  if (spec.orderBy) orders.push(spec.orderBy);
  if (spec.orderBySecondary) orders.push(spec.orderBySecondary);
  for (const order of orders) {
    if (order.field === '__name__') query = query.orderBy(FieldPath.documentId(), order.direction);
    else query = query.orderBy(order.field, order.direction);
  }
  if (spec.startAfter !== undefined && spec.startAfter !== null) {
    const raw = Array.isArray(spec.startAfter) ? spec.startAfter : [spec.startAfter];
    const bound = raw.map((value, index) => {
      if (orders[index]?.field !== '__name__' || typeof value !== 'string' || !spec.group) return value;
      return fs.doc(value);
    });
    query = query.startAfter(...bound);
  }
  if (spec.limit != null) query = query.limit(spec.limit);
  const snap = await query.get();
  return snap.docs.map((doc) => ({
    path: doc.ref.path,
    id: doc.id,
    data: doc.data() as DocData,
  }));
}

export type EffectiveControl = {
  killSwitch: boolean;
  dryRun: boolean;
  maxDeliveriesPerTick: number;
  maxReconcileBatch: number;
  /**
   * `${millis}|${documentPath}` cursor for the registrations collection group.
   * Replaces numeric `registrationsCursorMs`, which skipped rows that shared a timestamp.
   */
  registrationsCursor: string | null;
  /** `${millis}|${documentPath}` cursor for the savedItems collection group. Replaces `savedItemsCursorMs`. */
  savedItemsCursor: string | null;
  /**
   * `${millis}|${documentId}` cursor for pinned announcement enqueue.
   * Replaces `announcementWatermarkMs`.
   */
  announcementEnqueueCursor: string | null;
};

function bounded(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 500) return fallback;
  return value;
}

function cursorString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const splitAt = value.indexOf('|');
  if (splitAt <= 0) return null;
  const ms = Number(value.slice(0, splitAt));
  const name = value.slice(splitAt + 1);
  if (!Number.isFinite(ms) || !name) return null;
  return value;
}

/**
 * Env kill-switch and dry-run are OR-merged with notificationOps/control.
 * Either source can stop delivery. Batch sizes fall back to env when the doc omits them.
 */
export async function readOpsControl(db: NotificationDb, env: NotificationsConfig): Promise<EffectiveControl> {
  const snap = await db.get(OPS_CONTROL_PATH);
  const data = snap?.data ?? {};
  return {
    killSwitch: env.killSwitch || data.killSwitch === true,
    dryRun: env.dryRun || data.dryRun === true,
    maxDeliveriesPerTick: bounded(data.maxDeliveriesPerTick, env.maxDeliveriesPerTick),
    maxReconcileBatch: bounded(data.maxReconcileBatch, env.maxReconcileBatch),
    registrationsCursor: cursorString(data.registrationsCursor),
    savedItemsCursor: cursorString(data.savedItemsCursor),
    announcementEnqueueCursor: cursorString(data.announcementEnqueueCursor),
  };
}

export async function mergeOpsFields(db: NotificationDb, fields: DocData): Promise<void> {
  await db.set(OPS_CONTROL_PATH, fields, { merge: true });
}
