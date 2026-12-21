import {
  collection,
  doc,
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
} from 'firebase/firestore';
import {
  interestAvailability,
  interestAvailabilityMessages,
} from '../organization/operations/interest';
import {
  ORGANIZATION_COLLECTIONS as C,
  interestIdFor,
  interestModes,
  isGroupId,
  type InterestMode,
  type OrganizationInterestRecord,
  type OrganizationPublicGroupRecord,
} from '../organization/operations/types';
import { OrganizationValidationError, isPermissionDenied } from './organization';

/**
 * Milestone 1A: one interest record per account and group at `{uid}__{groupId}`. Every write runs in a
 * transaction that reads the record first, so a repeated, retried or concurrent submission finds the
 * existing record instead of creating another. Rules enforce ownership, the release control and the
 * group's public recruitment; the checks here only explain a refusal before it is sent.
 */

export const INTEREST_QUERY_LIMIT = 100;

export type InterestWithId = OrganizationInterestRecord & { id: string };

export type SubmitOutcome = 'submitted' | 'resubmitted' | 'already-submitted';
export type WithdrawOutcome = 'withdrawn' | 'already-withdrawn';

function interestRef(db: Firestore, uid: string, groupId: string) {
  return doc(db, C.interests, interestIdFor(uid, groupId));
}

function checkInput(uid: string, groupId: string): void {
  if (!uid) throw new OrganizationValidationError(['Sign in before expressing interest.']);
  if (!isGroupId(groupId)) throw new OrganizationValidationError(['That group is not listed on this site.']);
}

export async function submitInterest(
  db: Firestore,
  uid: string,
  groupId: string,
  mode: InterestMode,
  now: () => Date = () => new Date(),
): Promise<{ outcome: SubmitOutcome; record: OrganizationInterestRecord }> {
  checkInput(uid, groupId);
  if (!(interestModes as readonly string[]).includes(mode)) {
    throw new OrganizationValidationError(['Choose how you would like to help.']);
  }
  return runTransaction(db, async (tx) => {
    const ref = interestRef(db, uid, groupId);
    const existing = await tx.get(ref);
    const current = existing.exists() ? (existing.data() as OrganizationInterestRecord) : null;
    if (current?.status === 'submitted') return { outcome: 'already-submitted' as const, record: current };

    // Rules refuse reads of a missing or expired display; both mean the group is not listed.
    let display: OrganizationPublicGroupRecord | null = null;
    try {
      const snap = await tx.get(doc(db, C.publicGroups, groupId));
      display = snap.exists() ? (snap.data() as OrganizationPublicGroupRecord) : null;
    } catch (error) {
      if (!isPermissionDenied(error)) throw error;
    }
    const availability = interestAvailability(display, now());
    if (availability.state !== 'open') {
      throw new OrganizationValidationError([interestAvailabilityMessages[availability.state]]);
    }
    if (!availability.modes.includes(mode)) {
      throw new OrganizationValidationError(['That way of helping is not open for this group.']);
    }

    const at = serverTimestamp();
    if (current) {
      const next = { ...current, mode, status: 'submitted' as const, version: current.version + 1, updatedAt: at, submittedAt: at, withdrawnAt: null };
      tx.set(ref, next);
      return { outcome: 'resubmitted' as const, record: next };
    }
    const record: OrganizationInterestRecord = {
      uid,
      groupId,
      mode,
      status: 'submitted',
      version: 1,
      createdAt: at,
      updatedAt: at,
      submittedAt: at,
      withdrawnAt: null,
    };
    tx.set(ref, record);
    return { outcome: 'submitted' as const, record };
  });
}

/** Withdrawal does not depend on recruitment: a member may withdraw after it closes. */
export async function withdrawInterest(
  db: Firestore,
  uid: string,
  groupId: string,
): Promise<{ outcome: WithdrawOutcome; record: OrganizationInterestRecord }> {
  checkInput(uid, groupId);
  return runTransaction(db, async (tx) => {
    const ref = interestRef(db, uid, groupId);
    const existing = await tx.get(ref);
    if (!existing.exists()) throw new OrganizationValidationError(['There is no interest to withdraw for this group.']);
    const current = existing.data() as OrganizationInterestRecord;
    if (current.status === 'withdrawn') return { outcome: 'already-withdrawn' as const, record: current };
    const at = serverTimestamp();
    const next = { ...current, status: 'withdrawn' as const, version: current.version + 1, updatedAt: at, withdrawnAt: at };
    tx.set(ref, next);
    return { outcome: 'withdrawn' as const, record: next };
  });
}

/** The signed-in account's own record for one group, from the server. */
export async function getMyInterest(db: Firestore, uid: string, groupId: string): Promise<InterestWithId | null> {
  checkInput(uid, groupId);
  const snap = await getDocFromServer(interestRef(db, uid, groupId));
  return snap.exists() ? { id: snap.id, ...(snap.data() as OrganizationInterestRecord) } : null;
}

export async function listMyInterests(db: Firestore, uid: string): Promise<InterestWithId[]> {
  const snap = await getDocsFromServer(
    query(collection(db, C.interests), where('uid', '==', uid), orderBy('updatedAt', 'desc'), limit(INTEREST_QUERY_LIMIT)),
  );
  return snap.docs.map((row) => ({ id: row.id, ...(row.data() as OrganizationInterestRecord) }));
}

export type InterestCursor = QueryDocumentSnapshot<DocumentData>;

export interface InterestPage {
  items: InterestWithId[];
  /** Set when the page was full; pass it back to read the next page. */
  nextCursor: InterestCursor | null;
}

/**
 * One page of a group's requests, newest first, from the server. Administrators only: rules refuse this
 * query for anyone else, including grant holders.
 */
export async function listGroupInterests(
  db: Firestore,
  groupId: string,
  cursor: InterestCursor | null = null,
  pageSize = INTEREST_QUERY_LIMIT,
): Promise<InterestPage> {
  const constraints: QueryConstraint[] = [where('groupId', '==', groupId), orderBy('submittedAt', 'desc')];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocsFromServer(query(collection(db, C.interests), ...constraints, limit(pageSize)));
  return {
    items: snap.docs.map((row) => ({ id: row.id, ...(row.data() as OrganizationInterestRecord) })),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}
