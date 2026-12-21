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
  INTEREST_CONTACT_NAME_MAX,
  ORGANIZATION_COLLECTIONS as C,
  interestIdFor,
  interestModes,
  isGroupId,
  type InterestContact,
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
 *
 * Milestone 1B: a member may also share a contact snapshot (name and sign-in email) with the group's
 * website coordinators. Sharing is off unless the member turns it on, and withdrawal turns it off.
 */

export const INTEREST_QUERY_LIMIT = 100;

export type InterestWithId = OrganizationInterestRecord & { id: string };

export type SubmitOutcome = 'submitted' | 'resubmitted' | 'already-submitted';
export type WithdrawOutcome = 'withdrawn' | 'already-withdrawn';
export type SharingOutcome = 'shared' | 'unshared' | 'unchanged';

function interestRef(db: Firestore, uid: string, groupId: string) {
  return doc(db, C.interests, interestIdFor(uid, groupId));
}

function checkInput(uid: string, groupId: string): void {
  if (!uid) throw new OrganizationValidationError(['Sign in before expressing interest.']);
  if (!isGroupId(groupId)) throw new OrganizationValidationError(['That group is not listed on this site.']);
}

/** The three sharing fields for a record: the snapshot when shared, nulls when not. */
export function sharingFields(contact: InterestContact | null): Pick<
  OrganizationInterestRecord,
  'coordinatorSharing' | 'contactName' | 'contactEmail'
> {
  if (!contact) return { coordinatorSharing: false, contactName: null, contactEmail: null };
  const name = contact.name.trim().slice(0, INTEREST_CONTACT_NAME_MAX);
  const email = contact.email.trim();
  if (!name || !email) {
    throw new OrganizationValidationError(['Your account needs a name and an email before they can be shared.']);
  }
  return { coordinatorSharing: true, contactName: name, contactEmail: email };
}

export async function submitInterest(
  db: Firestore,
  uid: string,
  groupId: string,
  mode: InterestMode,
  options: {
    contact?: InterestContact | null;
    /**
     * The record revision the member reviewed (0 when there was none). Consent to share applies only
     * to that revision; if the record changed meanwhile, nothing is written and the member decides again.
     */
    reviewedVersion?: number;
    now?: () => Date;
  } = {},
): Promise<{ outcome: SubmitOutcome; record: OrganizationInterestRecord }> {
  checkInput(uid, groupId);
  if (!(interestModes as readonly string[]).includes(mode)) {
    throw new OrganizationValidationError(['Choose how you would like to help.']);
  }
  const sharing = sharingFields(options.contact ?? null);
  const now = options.now ?? (() => new Date());
  return runTransaction(db, async (tx) => {
    const ref = interestRef(db, uid, groupId);
    const existing = await tx.get(ref);
    const current = existing.exists() ? (existing.data() as OrganizationInterestRecord) : null;
    if (current?.status === 'submitted') return { outcome: 'already-submitted' as const, record: current };
    if (sharing.coordinatorSharing && options.reviewedVersion !== undefined && (current?.version ?? 0) !== options.reviewedVersion) {
      throw new InterestRevisionConflictError();
    }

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
      const next = {
        ...current,
        ...sharing,
        mode,
        status: 'submitted' as const,
        version: current.version + 1,
        updatedAt: at,
        submittedAt: at,
        withdrawnAt: null,
      };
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
      ...sharing,
    };
    tx.set(ref, record);
    return { outcome: 'submitted' as const, record };
  });
}

/**
 * Withdrawal does not depend on recruitment: a member may withdraw after it closes. It also stops
 * sharing and clears the contact snapshot, so the request leaves every coordinator's queue.
 */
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
    const next = {
      ...current,
      ...sharingFields(null),
      status: 'withdrawn' as const,
      version: current.version + 1,
      updatedAt: at,
      withdrawnAt: at,
    };
    tx.set(ref, next);
    return { outcome: 'withdrawn' as const, record: next };
  });
}

/** The request changed after the member looked at it; they must review it again and decide afresh. */
export class InterestRevisionConflictError extends OrganizationValidationError {
  constructor() {
    super(['This request changed in another tab or window. Review it again and choose whether to share it.']);
    this.name = 'InterestRevisionConflictError';
  }
}

/**
 * Turn coordinator sharing on (with a fresh snapshot) or off for a submitted request. Turning it off is
 * allowed even while organization operations are switched off.
 *
 * `reviewedVersion` is the revision the member was shown. A decision applies only to that revision: if
 * the request was withdrawn, resubmitted or changed since (for example in another tab), nothing is
 * written and `InterestRevisionConflictError` asks for a new decision. A decision that matches the
 * current state is `unchanged` whatever the revision, so repeats stay idempotent.
 */
export async function setInterestSharing(
  db: Firestore,
  uid: string,
  groupId: string,
  contact: InterestContact | null,
  reviewedVersion: number,
): Promise<{ outcome: SharingOutcome; record: OrganizationInterestRecord }> {
  checkInput(uid, groupId);
  if (!Number.isInteger(reviewedVersion) || reviewedVersion < 1) {
    throw new OrganizationValidationError(['Reload your requests before changing how they are shared.']);
  }
  const sharing = sharingFields(contact);
  return runTransaction(db, async (tx) => {
    const ref = interestRef(db, uid, groupId);
    const existing = await tx.get(ref);
    if (!existing.exists()) throw new OrganizationValidationError(['There is no request for this group.']);
    const current = existing.data() as OrganizationInterestRecord;
    if (current.status !== 'submitted') {
      if (current.version !== reviewedVersion) throw new InterestRevisionConflictError();
      throw new OrganizationValidationError(['Express interest again before sharing it with coordinators.']);
    }
    const unchanged =
      (current.coordinatorSharing === true) === sharing.coordinatorSharing &&
      (current.contactName ?? null) === sharing.contactName &&
      (current.contactEmail ?? null) === sharing.contactEmail &&
      'coordinatorSharing' in current;
    if (unchanged) return { outcome: 'unchanged' as const, record: current };
    if (current.version !== reviewedVersion) throw new InterestRevisionConflictError();
    const next = { ...current, ...sharing, version: current.version + 1, updatedAt: serverTimestamp() };
    tx.set(ref, next);
    return { outcome: sharing.coordinatorSharing ? ('shared' as const) : ('unshared' as const), record: next };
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

async function interestPage(
  db: Firestore,
  filters: QueryConstraint[],
  cursor: InterestCursor | null,
  pageSize: number,
): Promise<InterestPage> {
  const constraints: QueryConstraint[] = [...filters, orderBy('submittedAt', 'desc')];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocsFromServer(query(collection(db, C.interests), ...constraints, limit(pageSize)));
  return {
    items: snap.docs.map((row) => ({ id: row.id, ...(row.data() as OrganizationInterestRecord) })),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/**
 * One page of a group's requests, newest first, from the server. Administrators only: rules refuse this
 * query for anyone else, including grant holders.
 */
export function listGroupInterests(
  db: Firestore,
  groupId: string,
  cursor: InterestCursor | null = null,
  pageSize = INTEREST_QUERY_LIMIT,
): Promise<InterestPage> {
  return interestPage(db, [where('groupId', '==', groupId)], cursor, pageSize);
}

/**
 * A website coordinator's queue for one group: active requests whose members chose to share them,
 * newest first, from the server. Rules refuse any other shape of query, and refuse it entirely without
 * an active `review-interest` grant for the group while operations are on.
 */
export function listCoordinatorInterests(
  db: Firestore,
  groupId: string,
  cursor: InterestCursor | null = null,
  pageSize = INTEREST_QUERY_LIMIT,
): Promise<InterestPage> {
  return interestPage(
    db,
    [where('groupId', '==', groupId), where('status', '==', 'submitted'), where('coordinatorSharing', '==', true)],
    cursor,
    pageSize,
  );
}
