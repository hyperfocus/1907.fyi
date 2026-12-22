import { randomUUID } from 'node:crypto';
import { pageAnnouncementFanout, type FanoutStats } from './announce.js';
import type { NotificationsConfig } from './config.js';
import { CURSOR_FIELDS, sameCursor } from './cursor.js';
import type { NotificationDb } from './db.js';
import { processClaimedWork, type DeliveryOutcome } from './deliver.js';
import { openDryRun } from './dry-run.js';
import type { FcmAdapter } from './fcm.js';
import { mergeOpsFields, readOpsControl, type EffectiveControl } from './firestore.js';
import { claimWork, recoverExpiredLeases, releaseForRetry } from './lease.js';
import { reconcile } from './reconcile.js';

export type TickSummary = {
  ok: true;
  killSwitch: boolean;
  dryRun: boolean;
  leasesRecovered: number;
  /** Rows read past the registrations high-water mark. */
  registrationsReconciled: number;
  /** Rows read past the calendar bookmarks high-water mark. */
  savedItemsReconciled: number;
  /** Rows read past the volunteer attendance high-water mark. */
  attendanceReconciled: number;
  /** Newest rows read while a high-water scan still has a backlog. */
  freshReconciled: number;
  /** Bookmarks and registrations re-reconciled because their event or opportunity changed. */
  sourceChangesReconciled: number;
  /** Bookmarks and registrations re-reconciled because the member's preferences changed. */
  preferenceChangesReconciled: number;
  /** Rows visited by the slow consistency sweep. */
  repairReconciled: number;
  announcementsEnqueued: number;
  announcementUsersPaged: number;
  claimed: number;
  delivered: number;
  /** Claimed reminders put back to pending because the start moved after they were scheduled. */
  rescheduled: number;
  deferred: number;
  suppressed: number;
  duplicates: number;
  failed: number;
  dryRunRecorded: number;
  cancelled: number;
};

export type TickDependencies = {
  db: NotificationDb;
  fcm: FcmAdapter;
  config: NotificationsConfig;
  now?: () => Date;
};

type PipelineInput = {
  db: NotificationDb;
  fcm: FcmAdapter;
  config: NotificationsConfig;
  control: EffectiveControl;
  now: Date;
  summary: TickSummary;
};

/** Dry runs never hold the real adapter. This one fails loudly if a dry path ever reaches a send. */
const dryRunFcm: FcmAdapter = {
  async send() {
    throw new Error('FCM is not available during a dry run');
  },
};

function blank(killSwitch: boolean, dryRun: boolean): TickSummary {
  return {
    ok: true,
    killSwitch,
    dryRun,
    leasesRecovered: 0,
    registrationsReconciled: 0,
    savedItemsReconciled: 0,
    attendanceReconciled: 0,
    freshReconciled: 0,
    sourceChangesReconciled: 0,
    preferenceChangesReconciled: 0,
    repairReconciled: 0,
    announcementsEnqueued: 0,
    announcementUsersPaged: 0,
    claimed: 0,
    delivered: 0,
    rescheduled: 0,
    deferred: 0,
    suppressed: 0,
    duplicates: 0,
    failed: 0,
    dryRunRecorded: 0,
    cancelled: 0,
  };
}

function addOutcome(summary: TickSummary, outcome: DeliveryOutcome): void {
  if (outcome === 'delivered') summary.delivered += 1;
  else if (outcome === 'dry_run') summary.dryRunRecorded += 1;
  else if (outcome === 'suppressed') summary.suppressed += 1;
  else if (outcome === 'deferred') summary.deferred += 1;
  else if (outcome === 'rescheduled') summary.rescheduled += 1;
  else if (outcome === 'duplicate') summary.duplicates += 1;
  else if (outcome === 'failed') summary.failed += 1;
  else summary.cancelled += 1;
}

function addFanout(summary: TickSummary, stats: FanoutStats): void {
  summary.announcementUsersPaged += stats.usersPaged;
  summary.delivered += stats.delivered;
  summary.dryRunRecorded += stats.dryRunRecorded;
  summary.suppressed += stats.suppressed;
  summary.deferred += stats.deferred;
  summary.failed += stats.failed;
  summary.duplicates += stats.duplicates;
  summary.cancelled += stats.cancelled;
}

/**
 * One scheduler tick. Kill switch returns before any reads of the queue or any writes.
 *
 * A live tick reconciles, recovers leases, fans out, and claims due work with an
 * expiring lease so a crashed worker cannot hold an item and a second worker cannot
 * send it.
 *
 * A dry tick runs the same pipeline against a copy-on-write overlay of Firestore
 * (`openDryRun`). It reads live preferences, sources, devices, and queue state, but
 * every write lands in the overlay. At the end only `notificationDryRuns/*` is written.
 * `reminderWork`, `announcementDispatch`, `notificationDeliveries`, inbox rows, and
 * `notificationOps/control` are never created, changed, or deleted, and FCM is never called.
 */
export async function runTick(deps: TickDependencies): Promise<TickSummary> {
  const now = deps.now?.() ?? new Date();
  const control = await readOpsControl(deps.db, deps.config);
  const summary = blank(control.killSwitch, control.dryRun);
  if (control.killSwitch) return summary;

  if (!control.dryRun) {
    await runPipeline({ db: deps.db, fcm: deps.fcm, config: deps.config, control, now, summary });
    return summary;
  }

  const session = await openDryRun(deps.db, control, now, `${now.toISOString()}|${deps.config.leaseOwner}`);
  await runPipeline({ db: session.db, fcm: dryRunFcm, config: deps.config, control: session.control, now, summary });
  await session.commit({ ...summary });
  return summary;
}

async function runPipeline({ db, fcm, config, control, now, summary }: PipelineInput): Promise<void> {
  // Cloud Run serves several requests per process, so the lease owner names this tick, not the process.
  const leaseOwner = `${config.leaseOwner}/${randomUUID().slice(0, 8)}`;
  summary.leasesRecovered = await recoverExpiredLeases(db, now, control.maxDeliveriesPerTick);

  const { cursors, stats } = await reconcile(db, control, now);
  summary.registrationsReconciled = stats.registrations;
  summary.savedItemsReconciled = stats.savedItems;
  summary.attendanceReconciled = stats.attendance;
  summary.freshReconciled = stats.fresh;
  summary.sourceChangesReconciled = stats.sourceChanges;
  summary.preferenceChangesReconciled = stats.preferenceChanges;
  summary.repairReconciled = stats.repaired;
  summary.announcementsEnqueued = stats.announcementsEnqueued;
  // Every cursor field is written together so a dry run never mixes in live values on merge.
  if (CURSOR_FIELDS.some((field) => !sameCursor(cursors[field], control.cursors[field]))) {
    await mergeOpsFields(db, { ...cursors });
  }

  addFanout(
    summary,
    await pageAnnouncementFanout(db, fcm, control, now, {
      owner: leaseOwner,
      seconds: config.leaseSeconds,
    }),
  );

  const due = await db.query({
    collection: 'reminderWork',
    filters: [
      { field: 'status', op: '==', value: 'pending' },
      { field: 'dueAt', op: '<=', value: now },
    ],
    orderBy: { field: 'dueAt', direction: 'asc' },
    limit: control.maxDeliveriesPerTick,
  });

  for (const row of due) {
    const claim = await claimWork(db, row.path, leaseOwner, now, config.leaseSeconds);
    if (!claim.claimed) continue;
    summary.claimed += 1;
    try {
      const outcome = await processClaimedWork({
        db,
        fcm,
        now,
        dryRun: control.dryRun,
        path: row.path,
        generation: claim.generation,
        leaseOwner,
        leaseSeconds: config.leaseSeconds,
      });
      addOutcome(summary, outcome);
    } catch {
      summary.failed += 1;
      await releaseForRetry(db, row.path, claim.generation, now);
    }
  }
}
