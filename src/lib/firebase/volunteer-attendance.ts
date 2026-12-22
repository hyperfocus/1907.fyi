import type { Firestore } from 'firebase/firestore';
import type { AttendanceRosterEntry, AttendanceStatus, VolunteerAttendanceDoc } from '../volunteers/attendance';
import { getFirestoreDb } from './client';
import { volunteerAttendanceStore, type RecordAttendanceOutcome } from './volunteer-attendance-store';
import { assertOperationalMutationsAllowed } from './write-env';

export { armVolunteerAttendanceFaultForTests, type RecordAttendanceOutcome } from './volunteer-attendance-store';

/** The browser's attendance store, on the site's Firestore. Writes are refused on preview domains. */
function store() {
  const db: Firestore | null = getFirestoreDb();
  if (!db) throw new Error('Firestore is not configured in this build.');
  return volunteerAttendanceStore(db);
}

export function listRosterFromServer(
  opportunityId: string,
  attendance: ReadonlyMap<string, VolunteerAttendanceDoc>,
): Promise<AttendanceRosterEntry[]> {
  return store().roster(opportunityId, attendance);
}

export function listAttendanceFromServer(opportunityId: string): Promise<Map<string, VolunteerAttendanceDoc>> {
  return store().list(opportunityId);
}

export function getMyAttendance(opportunityId: string, uid: string): Promise<VolunteerAttendanceDoc | null> {
  return store().get(opportunityId, uid);
}

export function recordAttendance(input: {
  opportunityId: string;
  memberUid: string;
  actorUid: string;
  target: AttendanceStatus;
  expectedVersion: number;
}): Promise<RecordAttendanceOutcome> {
  assertOperationalMutationsAllowed('Volunteer attendance');
  return store().record(input);
}
