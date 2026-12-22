import {
  collection,
  doc,
  documentId,
  getDocFromServer,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  startAfter,
  where,
  type DocumentData,
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import {
  ATTENDANCE_AUDITS_COLLECTION,
  ATTENDANCE_COLLECTION,
  attendanceAuditId,
  attendanceOpen,
  attendanceStatusOf,
  attendanceVersionOf,
  planAttendanceChange,
  toAttendanceRosterEntry,
  type AttendanceChangeRefusal,
  type AttendanceRosterEntry,
  type AttendanceStatus,
  type VolunteerAttendanceAuditRecord,
  type VolunteerAttendanceDoc,
  type VolunteerAttendanceRecord,
} from '../volunteers/attendance';
import type { VolunteerOpportunityRecord, VolunteerRegistrationRecord } from '../volunteers/types';

/**
 * Milestone 4B attendance reads and writes. Rules authorize every one of them against the website role
 * or a current `record-attendance` grant for the date's sponsor, and the date's start. It takes its
 * Firestore instance so rules tests run this code.
 */

const OPPORTUNITIES = 'volunteerOpportunities';
const PAGE_SIZE = 200;

export type RecordAttendanceOutcome =
  | { kind: 'recorded'; record: VolunteerAttendanceDoc }
  /** Someone else changed this member's attendance first; nothing was written. */
  | { kind: 'conflict'; current: VolunteerAttendanceDoc | null }
  | { kind: 'refused'; reason: AttendanceChangeRefusal | 'missing' }
  /** The write may or may not have reached the server, and reading it back failed too. */
  | { kind: 'unconfirmed' };

export type AttendanceFault = { mode: 'before-write' | 'after-write'; readBack?: 'fail' };
let fault: AttendanceFault | null = null;
let readBackFault = false;

/** Emulator tests only (the browser reaches it through the gated `__1907TestAuth`). */
export function armVolunteerAttendanceFaultForTests(next: AttendanceFault | null): void {
  fault = next;
  readBackFault = false;
}

async function withFault(work: () => Promise<void>): Promise<void> {
  const armed = fault;
  if (!armed) return work();
  fault = null;
  readBackFault = armed.readBack === 'fail';
  if (armed.mode === 'before-write') throw new Error('Simulated interruption before the write.');
  await work();
  throw new Error('Simulated lost response after the write.');
}

class Conflict extends Error {
  constructor(readonly current: VolunteerAttendanceDoc | null) {
    super('Attendance changed meanwhile.');
  }
}

class Refused extends Error {
  constructor(readonly reason: AttendanceChangeRefusal | 'missing') {
    super(`Attendance not recorded (${reason}).`);
  }
}

const permissionDenied = (error: unknown) =>
  Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'permission-denied');

export function volunteerAttendanceStore(db: Firestore) {
  const attendanceRef = (opportunityId: string, uid: string) => doc(db, OPPORTUNITIES, opportunityId, ATTENDANCE_COLLECTION, uid);

  async function readAll<T>(
    opportunityId: string,
    sub: string,
    map: (row: QueryDocumentSnapshot<DocumentData>) => T,
  ): Promise<T[]> {
    const rows: T[] = [];
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    for (;;) {
      const constraints: QueryConstraint[] = [orderBy('uid', 'asc'), limit(PAGE_SIZE), ...(cursor ? [startAfter(cursor)] : [])];
      const snap: QuerySnapshot<DocumentData> = await getDocsFromServer(query(collection(db, OPPORTUNITIES, opportunityId, sub), ...constraints));
      rows.push(...snap.docs.map(map));
      if (snap.docs.length < PAGE_SIZE) return rows;
      cursor = snap.docs[snap.docs.length - 1] ?? null;
    }
  }

  async function readRecord(opportunityId: string, uid: string): Promise<VolunteerAttendanceDoc | null> {
    const snap = await getDocFromServer(attendanceRef(opportunityId, uid));
    return snap.exists() ? { id: snap.id, ...(snap.data() as VolunteerAttendanceRecord) } : null;
  }

  return {
    /**
     * The roster for one date, from the server: confirmed sign-ups, plus cancelled ones that already
     * have attendance (`attendance`, from `list`) so they can be corrected. The rules give attendance
     * coordinators exactly these; only uid, name, role and status are kept.
     */
    async roster(opportunityId: string, attendance: ReadonlyMap<string, unknown>): Promise<AttendanceRosterEntry[]> {
      const rows: AttendanceRosterEntry[] = [];
      let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
      for (;;) {
        const constraints: QueryConstraint[] = [
          where('status', '==', 'confirmed'),
          orderBy(documentId(), 'asc'),
          limit(PAGE_SIZE),
          ...(cursor ? [startAfter(cursor)] : []),
        ];
        const snap: QuerySnapshot<DocumentData> = await getDocsFromServer(
          query(collection(db, OPPORTUNITIES, opportunityId, 'registrations'), ...constraints),
        );
        rows.push(...snap.docs.map((row) => toAttendanceRosterEntry(row.id, row.data() as VolunteerRegistrationRecord)));
        if (snap.docs.length < PAGE_SIZE) break;
        cursor = snap.docs[snap.docs.length - 1] ?? null;
      }
      const confirmed = new Set(rows.map((row) => row.uid));
      for (const uid of [...attendance.keys()].filter((key) => !confirmed.has(key)).sort()) {
        const snap = await getDocFromServer(doc(db, OPPORTUNITIES, opportunityId, 'registrations', uid));
        if (snap.exists()) rows.push(toAttendanceRosterEntry(uid, snap.data() as VolunteerRegistrationRecord));
      }
      return rows;
    },

    /** Every attendance record for one date, from the server, keyed by member uid. */
    async list(opportunityId: string): Promise<Map<string, VolunteerAttendanceDoc>> {
      const rows = await readAll(opportunityId, ATTENDANCE_COLLECTION, (row) => ({
        id: row.id,
        ...(row.data() as VolunteerAttendanceRecord),
      }));
      return new Map(rows.map((row) => [row.id, row]));
    },

    /** One member's attendance for one date; null while nothing has been recorded. */
    get: readRecord,

    /**
     * Records one member's attendance for one date, as the organizer saw it (`expectedVersion`, 0 while
     * nothing is recorded). One transaction writes the attendance document and its audit, both keyed by
     * the next version, so a retry never writes twice and a stale page never overwrites a newer
     * decision. Registrations and staffing counts are never written.
     *
     * When the outcome is unknown (the connection dropped after sending, or a retried transaction
     * found its own earlier write), the record is read back from the server. It counts as recorded only
     * if it carries this change's audit id, author and status; otherwise nothing is claimed.
     */
    async record(input: {
      opportunityId: string;
      memberUid: string;
      actorUid: string;
      target: AttendanceStatus;
      expectedVersion: number;
    }): Promise<RecordAttendanceOutcome> {
      const { opportunityId, memberUid, actorUid, target, expectedVersion } = input;
      const opportunityRef = doc(db, OPPORTUNITIES, opportunityId);
      const registrationRef = doc(db, OPPORTUNITIES, opportunityId, 'registrations', memberUid);
      const ref = attendanceRef(opportunityId, memberUid);
      const nextVersion = expectedVersion + 1;
      const auditId = attendanceAuditId(memberUid, nextVersion);

      const readBack = async (): Promise<VolunteerAttendanceDoc | null | 'failed'> => {
        if (readBackFault) {
          readBackFault = false;
          return 'failed';
        }
        try {
          return await readRecord(opportunityId, memberUid);
        } catch {
          return 'failed';
        }
      };
      const mine = (record: VolunteerAttendanceDoc | null): record is VolunteerAttendanceDoc =>
        Boolean(
          record &&
            record.version === nextVersion &&
            record.lastAuditId === auditId &&
            record.recordedByUid === actorUid &&
            attendanceStatusOf(record) === target,
        );

      try {
        await withFault(() =>
          runTransaction(db, async (tx) => {
            const opportunitySnap = await tx.get(opportunityRef);
            if (!opportunitySnap.exists()) throw new Refused('missing');
            const opportunity = opportunitySnap.data() as VolunteerOpportunityRecord;
            const registrationSnap = await tx.get(registrationRef);
            const registration = registrationSnap.exists() ? (registrationSnap.data() as VolunteerRegistrationRecord) : null;
            const attendanceSnap = await tx.get(ref);
            const current: VolunteerAttendanceDoc | null = attendanceSnap.exists()
              ? { id: attendanceSnap.id, ...(attendanceSnap.data() as VolunteerAttendanceRecord) }
              : null;
            if (attendanceVersionOf(current) !== expectedVersion) throw new Conflict(current);
            const plan = planAttendanceChange({
              actorUid,
              memberUid,
              current,
              registration,
              target,
              started: attendanceOpen(opportunity),
            });
            if (plan.kind === 'refused') throw new Refused(plan.reason);
            const now = serverTimestamp();
            tx.set(ref, {
              opportunityId,
              uid: memberUid,
              status: target,
              version: plan.version,
              recordedByUid: actorUid,
              recordedAt: now,
              lastAuditId: plan.auditId,
              createdAt: current ? current.createdAt : now,
              updatedAt: now,
            });
            const audit: Omit<VolunteerAttendanceAuditRecord, 'at'> & { at: unknown } = {
              opportunityId,
              uid: memberUid,
              version: plan.version,
              status: target,
              previousStatus: plan.previousStatus,
              byUid: actorUid,
              at: now,
            };
            tx.set(doc(db, OPPORTUNITIES, opportunityId, ATTENDANCE_AUDITS_COLLECTION, plan.auditId), audit);
          }),
        );
      } catch (error) {
        if (error instanceof Refused) return { kind: 'refused', reason: error.reason };
        if (error instanceof Conflict) {
          // A retried transaction that finds its own committed write reports a conflict; that is success.
          if (mine(error.current)) return { kind: 'recorded', record: error.current };
          return { kind: 'conflict', current: error.current };
        }
        if (permissionDenied(error)) throw error;
        const after = await readBack();
        if (after === 'failed') return { kind: 'unconfirmed' };
        if (mine(after)) return { kind: 'recorded', record: after };
        if (attendanceVersionOf(after) !== expectedVersion) return { kind: 'conflict', current: after };
        throw error;
      }

      const after = await readBack();
      if (after !== 'failed' && mine(after)) return { kind: 'recorded', record: after };
      return {
        kind: 'recorded',
        record: {
          id: memberUid,
          opportunityId,
          uid: memberUid,
          status: target,
          version: nextVersion,
          recordedByUid: actorUid,
          recordedAt: null,
          lastAuditId: auditId,
          createdAt: null,
          updatedAt: null,
        },
      };
    },
  };
}
