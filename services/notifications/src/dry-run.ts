import { OPS_CONTROL_PATH } from './config.js';
import { readCursors } from './cursor.js';
import type { DocData, NotificationDb, StoredDoc } from './db.js';
import type { EffectiveControl } from './firestore.js';
import { createOverlayDb, type OverlayChange, type OverlayDb } from './overlay-db.js';
import { toMillis } from './time.js';

export const DRY_RUN_COLLECTION = 'notificationDryRuns';
/** Dry-run reconcile cursors and the last run report. Never `notificationOps/control`. */
export const DRY_RUN_STATE_PATH = `${DRY_RUN_COLLECTION}/control`;

const WRITE_CONCURRENCY = 20;
const SIMULATED_KINDS = new Set(['reminderWork', 'announcementDispatch', 'notificationDeliveries']);

export type DryRunSession = {
  /** Copy-on-write view of live Firestore. Every write stays in memory until commit. */
  db: OverlayDb;
  /** Live control with dry-run reconcile cursors in place of the live ones. */
  control: EffectiveControl;
  /** Persist simulation rows under `notificationDryRuns`. Returns the number of documents written. */
  commit(summary: DocData): Promise<number>;
};

/** `reminderWork/abc` → `notificationDryRuns/reminderWork_abc`. */
export function simulationPath(livePath: string): string {
  return `${DRY_RUN_COLLECTION}/${livePath.split('/').join('_')}`;
}

function topCollection(path: string): string {
  return path.split('/')[0] ?? '';
}

function isMap(value: unknown): value is DocData {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function liveBase(row: { data: DocData } | null): { liveExists: boolean; liveUpdatedAtMs: number | null } {
  return { liveExists: row != null, liveUpdatedAtMs: row ? (toMillis(row.data.updatedAt) ?? null) : null };
}

/** A stored simulation applies only while the live document is still the one it started from. */
function baseMatches(record: DocData, row: StoredDoc | null): boolean {
  const base = liveBase(row);
  return record.liveExists === base.liveExists && (record.liveUpdatedAtMs ?? null) === base.liveUpdatedAtMs;
}

function sameValue(left: unknown, right: unknown): boolean {
  const leftMs = isMap(left) || left instanceof Date ? toMillis(left) : null;
  const rightMs = isMap(right) || right instanceof Date ? toMillis(right) : null;
  if (leftMs != null || rightMs != null) return leftMs === rightMs;
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function sameData(left: DocData | null, right: DocData | null): boolean {
  if (!left || !right) return left === right;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) if (!sameValue(left[key], right[key])) return false;
  return true;
}

function firestoreSafe(data: DocData): DocData {
  const out: DocData = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || key === 'token') continue;
    out[key] = value;
  }
  return out;
}

function simulationRecord(change: OverlayChange, runId: string, now: Date): DocData {
  const kind = SIMULATED_KINDS.has(topCollection(change.path)) ? topCollection(change.path) : 'other';
  const after = change.after;
  return {
    kind,
    livePath: change.path,
    change: change.before == null ? 'create' : after == null ? 'delete' : 'update',
    liveStatus: typeof change.before?.status === 'string' ? change.before.status : null,
    simulatedStatus: typeof after?.status === 'string' ? after.status : null,
    simulated: kind !== 'other' && after ? firestoreSafe(after) : null,
    active: kind === 'announcementDispatch' && after?.status === 'paging',
    ...liveBase(change.before ? { data: change.before } : null),
    runId,
    simulatedAt: now,
  };
}

/** Validate every path before writing any, so a bug cannot leave a partial write outside the dry-run collection. */
async function writeDryRunDocs(live: NotificationDb, records: Array<[string, DocData]>): Promise<void> {
  for (const [path] of records) {
    const parts = path.split('/');
    if (parts.length !== 2 || parts[0] !== DRY_RUN_COLLECTION || !parts[1]) {
      throw new Error('dry run may only write notificationDryRuns documents');
    }
  }
  for (let index = 0; index < records.length; index += WRITE_CONCURRENCY) {
    await Promise.all(records.slice(index, index + WRITE_CONCURRENCY).map(([path, data]) => live.set(path, data)));
  }
}

/**
 * Open an isolated simulation. Reads go to live Firestore through a copy-on-write
 * overlay; nothing reaches live documents. Dry-run cursors and announcement fan-out
 * progress are loaded from `notificationDryRuns` so consecutive dry ticks walk the
 * same pages a live scheduler would. A stored dispatch simulation is ignored once
 * its live document changes (`updatedAt` or existence).
 */
export async function openDryRun(
  live: NotificationDb,
  control: EffectiveControl,
  now: Date,
  runId: string,
): Promise<DryRunSession> {
  const db = createOverlayDb(live, async (path, row) => {
    const parts = path.split('/');
    if (parts.length !== 2 || parts[0] !== 'announcementDispatch') return undefined;
    const record = await live.get(simulationPath(path));
    if (!record || !baseMatches(record.data, row)) return undefined;
    if (record.data.change === 'delete') return null;
    return isMap(record.data.simulated) ? record.data.simulated : undefined;
  });

  // Two equality filters are served by single-field indexes; no composite index is needed.
  const active = await live.query({
    collection: DRY_RUN_COLLECTION,
    filters: [
      { field: 'kind', op: '==', value: 'announcementDispatch' },
      { field: 'active', op: '==', value: true },
    ],
    limit: control.maxReconcileBatch,
  });
  for (const record of active) {
    const livePath = typeof record.data.livePath === 'string' ? record.data.livePath : null;
    if (!livePath || !isMap(record.data.simulated)) continue;
    if (!baseMatches(record.data, await live.get(livePath))) continue;
    db.preload(livePath, record.data.simulated);
  }

  const state = await live.get(DRY_RUN_STATE_PATH);
  const dryControl: EffectiveControl = { ...control, ...(state ? { cursors: readCursors(state.data) } : {}) };

  return {
    db,
    control: dryControl,
    async commit(summary) {
      const records: Array<[string, DocData]> = [];
      let cursors = dryControl.cursors;
      for (const change of db.changes()) {
        if (change.path === OPS_CONTROL_PATH) {
          cursors = readCursors(change.after);
          continue;
        }
        if (topCollection(change.path) === DRY_RUN_COLLECTION) {
          if (change.after) records.push([change.path, { ...firestoreSafe(change.after), kind: 'delivery', runId }]);
          continue;
        }
        if (sameData(change.before, change.after)) continue;
        records.push([simulationPath(change.path), simulationRecord(change, runId, now)]);
      }
      records.push([
        DRY_RUN_STATE_PATH,
        { kind: 'control', ...cursors, lastRunId: runId, lastRunAt: now, lastSummary: summary, lastRecordCount: records.length },
      ]);
      await writeDryRunDocs(live, records);
      return records.length;
    },
  };
}
