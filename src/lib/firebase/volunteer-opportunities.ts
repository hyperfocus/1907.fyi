import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  startAfter,
  Timestamp,
  where,
  writeBatch,
  type DocumentData,
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { occurrencesFor, type Schedulable } from '../calendar';
import { organizerContactLabelForVisibility } from '../volunteers/contact';
import { isOpportunityOver, registrationClosesAtDate, todayEastern } from '../volunteers/schedule';
import type {
  OpportunityStatus,
  VolunteerAuditRecord,
  VolunteerOpportunityDoc,
  VolunteerOpportunityPrivateRecord,
  VolunteerOpportunityRecord,
  VolunteerRegistrationDoc,
  VolunteerRegistrationRecord,
} from '../volunteers/types';
import {
  canTransitionOpportunity,
  deriveCapacityStatus,
  parseVolunteerOpportunityInput,
  toOpportunityFirestorePayload,
  type VolunteerOpportunityInput,
} from '../volunteers/validate';
import { resolveAfterCommit } from './volunteer-commit';
import { assertOperationalMutationsAllowed } from './write-env';
import { getFirestoreDb } from './client';

const OPPORTUNITIES = 'volunteerOpportunities';
const PRIVATE = 'volunteerOpportunityPrivate';
const AUDITS = 'volunteerAudits';

/** Per-request page sizes (Spark-friendly). Callers may fetch additional pages. */
export const VOLUNTEER_QUERY_LIMITS = {
  publicOpportunities: 100,
  managedOpportunities: 100,
  myRegistrations: 50,
  opportunityRegistrations: 200,
  opportunityAudits: 40,
  maxPages: 20,
} as const;

export type VolunteerPage<T> = {
  items: T[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
};

export type VolunteerCommitResult<T> = {
  value: T;
  refreshError?: string;
};

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function asDoc(id: string, data: VolunteerOpportunityRecord): VolunteerOpportunityDoc {
  return { id, ...data };
}

function newAuditId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `audit_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function closesAtTimestamp(opportunity: Parameters<typeof registrationClosesAtDate>[0]): Timestamp {
  return Timestamp.fromDate(registrationClosesAtDate(opportunity));
}

async function collectPages<T>(
  fetchPage: (cursor: QueryDocumentSnapshot<DocumentData> | null) => Promise<VolunteerPage<T>>,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  for (let page = 0; page < VOLUNTEER_QUERY_LIMITS.maxPages; page += 1) {
    const result = await fetchPage(cursor);
    items.push(...result.items);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return items;
}

export function opportunityDetailHref(opportunityId: string): string {
  return `/volunteer/opportunity/?id=${encodeURIComponent(opportunityId)}`;
}

export function opportunityToSchedulable(opportunity: VolunteerOpportunityDoc): Schedulable {
  return {
    id: opportunity.id,
    title: opportunity.title,
    description: opportunity.description,
    category: 'volunteer',
    startDate: opportunity.startDate,
    startTime: opportunity.timeKnown && opportunity.startTime ? opportunity.startTime : undefined,
    endTime: opportunity.timeKnown && opportunity.endTime ? opportunity.endTime : undefined,
    location: opportunity.location ?? undefined,
    href: opportunityDetailHref(opportunity.id),
    demonstration: false,
    repeats: 'none',
    official: opportunity.origin === 'lodge-official',
    origin: opportunity.origin,
    sourceTitle: opportunity.sourceType ?? undefined,
    sourceUrl: opportunity.sourceUrl ?? undefined,
    status: opportunity.status,
    cancellationNotice: opportunity.cancellationNotice ?? undefined,
    volunteersRequested: opportunity.volunteersRequested,
    confirmedCount: opportunity.confirmedCount,
  };
}

export function publicOccurrencesFromOpportunities(opportunities: VolunteerOpportunityDoc[]) {
  return opportunities
    .filter((item) => item.status === 'open' || item.status === 'filled' || item.status === 'cancelled')
    .flatMap((item) => {
      const base = opportunityToSchedulable(item);
      return occurrencesFor(base).map((occurrence) => ({
        ...occurrence,
        href: opportunityDetailHref(item.id),
      }));
    });
}

async function commitOpportunityMutation(input: {
  opportunityId: string;
  payload: Record<string, unknown>;
  uid: string;
  action: string;
  summary: string;
  beforeStatus?: OpportunityStatus | null;
  afterStatus: OpportunityStatus;
  existingPrivate?: VolunteerOpportunityPrivateRecord | null;
  organizerContactLabel?: string | null;
}): Promise<void> {
  assertOperationalMutationsAllowed('Volunteer');
  const auditId = input.existingPrivate ? newAuditId() : input.opportunityId;
  const opportunityRef = doc(db(), OPPORTUNITIES, input.opportunityId);
  const privateRef = doc(db(), PRIVATE, input.opportunityId);
  const auditRef = doc(db(), AUDITS, auditId);
  const now = serverTimestamp();

  const batch = writeBatch(db());
  batch.set(auditRef, {
    opportunityId: input.opportunityId,
    action: input.action,
    at: now,
    byUid: input.uid,
    summary: input.summary,
    beforeStatus: input.beforeStatus ?? null,
    afterStatus: input.afterStatus,
    registrationUid: null,
    registrationStatus: null,
  } satisfies Omit<VolunteerAuditRecord, 'at'> & { at: unknown });
  batch.set(privateRef, {
    opportunityId: input.opportunityId,
    createdByUid: input.existingPrivate?.createdByUid ?? input.uid,
    updatedByUid: input.uid,
    lastAuditId: auditId,
    organizerContactLabel:
      input.organizerContactLabel !== undefined
        ? input.organizerContactLabel
        : (input.existingPrivate?.organizerContactLabel ?? null),
    createdAt: input.existingPrivate?.createdAt ?? now,
    updatedAt: now,
  } satisfies Omit<VolunteerOpportunityPrivateRecord, 'createdAt' | 'updatedAt'> & {
    createdAt: unknown;
    updatedAt: unknown;
  });
  batch.set(opportunityRef, input.payload, { merge: false });
  await batch.commit();
}

function organizerContactFromInput(input: VolunteerOpportunityInput): string | null {
  return organizerContactLabelForVisibility(input.contactVisibility, input.contactLabel);
}

function publicStatusConstraints(extra: QueryConstraint[] = []) {
  return [
    where('status', 'in', ['open', 'filled', 'cancelled', 'completed']),
    ...extra,
  ];
}

/** Upcoming / still-open public opportunities (registrationClosesAt >= now), cursor-paginated. */
export async function listUpcomingPublicVolunteerOpportunitiesPage(
  pageSize = VOLUNTEER_QUERY_LIMITS.publicOpportunities,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerOpportunityDoc>> {
  const constraints: QueryConstraint[] = [
    ...publicStatusConstraints([
      where('registrationClosesAt', '>=', Timestamp.now()),
      orderBy('registrationClosesAt', 'asc'),
      orderBy('startDate', 'asc'),
    ]),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), OPPORTUNITIES), ...constraints));
  return {
    items: snap.docs.map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord)),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/** Past public opportunities (registrationClosesAt < now), newest first. */
export async function listPastPublicVolunteerOpportunitiesPage(
  pageSize = VOLUNTEER_QUERY_LIMITS.publicOpportunities,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerOpportunityDoc>> {
  const constraints: QueryConstraint[] = [
    ...publicStatusConstraints([
      where('registrationClosesAt', '<', Timestamp.now()),
      orderBy('registrationClosesAt', 'desc'),
      orderBy('startDate', 'desc'),
    ]),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), OPPORTUNITIES), ...constraints));
  return {
    items: snap.docs.map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord)),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/**
 * Public board feed: all upcoming pages, plus past pages when includePast is true.
 * Upcoming is queried independently so historical rows cannot conceal open opportunities.
 */
export async function listPublicVolunteerOpportunities(
  options: { includePast?: boolean } = {},
): Promise<VolunteerOpportunityDoc[]> {
  const upcoming = await collectPages((cursor) => listUpcomingPublicVolunteerOpportunitiesPage(undefined, cursor));
  if (!options.includePast) return upcoming;
  const past = await collectPages((cursor) => listPastPublicVolunteerOpportunitiesPage(undefined, cursor));
  return [...upcoming, ...past];
}

export async function listManagedVolunteerOpportunitiesPage(
  pageSize = VOLUNTEER_QUERY_LIMITS.managedOpportunities,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerOpportunityDoc>> {
  const constraints: QueryConstraint[] = [orderBy('updatedAt', 'desc'), limit(pageSize)];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), OPPORTUNITIES), ...constraints));
  return {
    items: snap.docs.map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord)),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/** Admin/dashboard: walk pages so records beyond the first page remain reachable. */
export async function listManagedVolunteerOpportunities(): Promise<VolunteerOpportunityDoc[]> {
  return collectPages((cursor) => listManagedVolunteerOpportunitiesPage(undefined, cursor));
}

export async function getVolunteerOpportunity(id: string): Promise<VolunteerOpportunityDoc | null> {
  const snap = await getDoc(doc(db(), OPPORTUNITIES, id));
  if (!snap.exists()) return null;
  return asDoc(snap.id, snap.data() as VolunteerOpportunityRecord);
}

export async function getVolunteerOpportunityPrivate(
  id: string,
): Promise<VolunteerOpportunityPrivateRecord | null> {
  const snap = await getDoc(doc(db(), PRIVATE, id));
  if (!snap.exists()) return null;
  return snap.data() as VolunteerOpportunityPrivateRecord;
}

export async function createVolunteerOpportunity(raw: unknown, uid: string): Promise<VolunteerOpportunityDoc> {
  const input = parseVolunteerOpportunityInput(raw);
  if (input.status !== 'draft' && input.status !== 'open') {
    throw new Error('New opportunities must start as draft or open.');
  }
  const ref = doc(collection(db(), OPPORTUNITIES));
  const payload = toOpportunityFirestorePayload(
    input,
    { createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
    0,
    {
      hasRegistrationHistory: false,
      registrationClosesAt: closesAtTimestamp({
        startDate: input.startDate,
        endDate: input.endDate ?? null,
        timeKnown: input.timeKnown,
        endTime: input.timeKnown ? (input.endTime ?? null) : null,
        timezone: input.timezone,
      }),
    },
  );
  await commitOpportunityMutation({
    opportunityId: ref.id,
    payload: { ...payload },
    uid,
    action: 'create',
    summary: `Created “${payload.title}” as ${payload.status}.`,
    afterStatus: payload.status,
    organizerContactLabel: organizerContactFromInput(input),
  });
  return asDoc(ref.id, payload as VolunteerOpportunityRecord);
}

export async function updateVolunteerOpportunity(
  id: string,
  raw: unknown,
  uid: string,
): Promise<VolunteerOpportunityDoc> {
  const existing = await getVolunteerOpportunity(id);
  if (!existing) throw new Error('Opportunity not found');
  const privateMeta = await getVolunteerOpportunityPrivate(id);
  const input = parseVolunteerOpportunityInput(raw);

  if (input.volunteersRequested < existing.confirmedCount) {
    throw new Error(
      `Cannot reduce requested volunteers below the ${existing.confirmedCount} confirmed registration(s).`,
    );
  }

  if (
    !canTransitionOpportunity(existing.status, input.status, {
      confirmedCount: existing.confirmedCount,
      volunteersRequested: input.volunteersRequested,
    })
  ) {
    throw new Error(`Cannot change status from ${existing.status} to ${input.status}.`);
  }

  const payload = toOpportunityFirestorePayload(
    input,
    { createdAt: existing.createdAt, updatedAt: serverTimestamp() },
    existing.confirmedCount,
    {
      hasRegistrationHistory: existing.hasRegistrationHistory === true,
      registrationClosesAt: closesAtTimestamp({
        startDate: input.startDate,
        endDate: input.endDate ?? null,
        timeKnown: input.timeKnown,
        endTime: input.timeKnown ? (input.endTime ?? null) : null,
        timezone: input.timezone,
      }),
    },
  );

  await commitOpportunityMutation({
    opportunityId: id,
    payload: { ...payload },
    uid,
    action: 'update',
    summary: `Updated “${payload.title}” (${existing.status} → ${payload.status}).`,
    beforeStatus: existing.status,
    afterStatus: payload.status,
    existingPrivate: privateMeta,
    organizerContactLabel: organizerContactFromInput(input),
  });
  return asDoc(id, payload as VolunteerOpportunityRecord);
}

export async function setVolunteerOpportunityStatus(
  id: string,
  status: OpportunityStatus,
  uid: string,
  extras: { cancellationNotice?: string | null } = {},
): Promise<VolunteerOpportunityDoc> {
  const existing = await getVolunteerOpportunity(id);
  if (!existing) throw new Error('Opportunity not found');
  const privateMeta = await getVolunteerOpportunityPrivate(id);

  if (
    !canTransitionOpportunity(existing.status, status, {
      confirmedCount: existing.confirmedCount,
      volunteersRequested: existing.volunteersRequested,
    })
  ) {
    throw new Error(`Cannot change status from ${existing.status} to ${status}.`);
  }

  const nextStatus = deriveCapacityStatus(status, existing.confirmedCount, existing.volunteersRequested);
  const payload: VolunteerOpportunityRecord = {
    ...existing,
    status: nextStatus,
    cancellationNotice:
      nextStatus === 'cancelled'
        ? (extras.cancellationNotice?.trim() || existing.cancellationNotice || null)
        : null,
    hasRegistrationHistory: existing.hasRegistrationHistory === true,
    registrationClosesAt: existing.registrationClosesAt ?? closesAtTimestamp(existing),
    updatedAt: serverTimestamp(),
  };

  if (nextStatus === 'cancelled' && (!payload.cancellationNotice || payload.cancellationNotice.length < 8)) {
    throw new Error('Cancellation notice is required (at least 8 characters).');
  }

  const { id: _id, ...record } = { ...payload, id: existing.id };
  void _id;

  await commitOpportunityMutation({
    opportunityId: id,
    payload: record,
    uid,
    action: nextStatus === 'cancelled' ? 'cancel' : nextStatus === 'archived' ? 'archive' : 'status',
    summary: `Set “${existing.title}” to ${nextStatus}.`,
    beforeStatus: existing.status,
    afterStatus: nextStatus,
    existingPrivate: privateMeta,
  });
  return asDoc(id, record as VolunteerOpportunityRecord);
}

export async function listOpportunityAuditsPage(
  opportunityId: string,
  pageSize = VOLUNTEER_QUERY_LIMITS.opportunityAudits,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerAuditRecord>> {
  const constraints: QueryConstraint[] = [
    where('opportunityId', '==', opportunityId),
    orderBy('at', 'desc'),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), AUDITS), ...constraints));
  return {
    items: snap.docs.map((row) => row.data() as VolunteerAuditRecord),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

export async function listOpportunityAudits(opportunityId: string): Promise<VolunteerAuditRecord[]> {
  return collectPages((cursor) => listOpportunityAuditsPage(opportunityId, undefined, cursor));
}

export async function listOpportunityRegistrationsPage(
  opportunityId: string,
  pageSize = VOLUNTEER_QUERY_LIMITS.opportunityRegistrations,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerRegistrationDoc>> {
  const constraints: QueryConstraint[] = [orderBy('uid', 'asc'), limit(pageSize)];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(
    query(collection(db(), OPPORTUNITIES, opportunityId, 'registrations'), ...constraints),
  );
  return {
    items: snap.docs.map((row) => ({ id: row.id, ...(row.data() as VolunteerRegistrationRecord) })),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

export async function listOpportunityRegistrations(
  opportunityId: string,
): Promise<VolunteerRegistrationDoc[]> {
  return collectPages((cursor) => listOpportunityRegistrationsPage(opportunityId, undefined, cursor));
}

export async function getMyRegistration(
  opportunityId: string,
  uid: string,
): Promise<VolunteerRegistrationDoc | null> {
  const snap = await getDoc(doc(db(), OPPORTUNITIES, opportunityId, 'registrations', uid));
  if (!snap.exists()) return null;
  return { id: snap.id, ...(snap.data() as VolunteerRegistrationRecord) };
}

export async function listMyRegistrationsPage(
  uid: string,
  pageSize = VOLUNTEER_QUERY_LIMITS.myRegistrations,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<VolunteerPage<VolunteerRegistrationDoc>> {
  const constraints: QueryConstraint[] = [
    where('uid', '==', uid),
    orderBy('updatedAt', 'desc'),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collectionGroup(db(), 'registrations'), ...constraints));
  return {
    items: snap.docs.map((row) => ({ id: row.id, ...(row.data() as VolunteerRegistrationRecord) })),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

export async function listMyRegistrations(uid: string): Promise<
  Array<{ registration: VolunteerRegistrationDoc; opportunity: VolunteerOpportunityDoc | null }>
> {
  const registrations = await collectPages((cursor) => listMyRegistrationsPage(uid, undefined, cursor));
  const results: Array<{ registration: VolunteerRegistrationDoc; opportunity: VolunteerOpportunityDoc | null }> =
    [];
  for (const registration of registrations) {
    const opportunity = await getVolunteerOpportunity(registration.opportunityId);
    results.push({ registration, opportunity });
  }
  return results.sort((a, b) =>
    String(a.opportunity?.startDate ?? '').localeCompare(String(b.opportunity?.startDate ?? '')),
  );
}

/**
 * Atomic signup: creates/reactivates registrations/{uid} and bumps confirmedCount.
 * A failed post-commit refresh never turns a committed write into a thrown failure.
 */
export async function registerForOpportunity(
  opportunityId: string,
  uid: string,
  displayName: string,
): Promise<VolunteerCommitResult<VolunteerRegistrationDoc>> {
  assertOperationalMutationsAllowed('Volunteer');
  const safeName = displayName.trim().slice(0, 120) || 'Member';
  const opportunityRef = doc(db(), OPPORTUNITIES, opportunityId);
  const registrationRef = doc(db(), OPPORTUNITIES, opportunityId, 'registrations', uid);
  const auditId = newAuditId();
  const auditRef = doc(db(), AUDITS, auditId);
  let preservedCreatedAt: unknown = serverTimestamp();

  await runTransaction(db(), async (tx) => {
    const opportunitySnap = await tx.get(opportunityRef);
    if (!opportunitySnap.exists()) throw new Error('Opportunity not found');
    const opportunity = opportunitySnap.data() as VolunteerOpportunityRecord;
    if (opportunity.status !== 'open') {
      throw new Error(opportunity.status === 'filled' ? 'Opportunity filled' : 'This opportunity is not open for registration.');
    }
    if (isOpportunityOver(opportunity)) {
      throw new Error('This opportunity has already ended.');
    }

    const registrationSnap = await tx.get(registrationRef);
    if (registrationSnap.exists()) {
      const existing = registrationSnap.data() as VolunteerRegistrationRecord;
      if (existing.status === 'confirmed') {
        throw new Error("You're already signed up for this opportunity.");
      }
      preservedCreatedAt = existing.createdAt;
    }

    if (opportunity.confirmedCount >= opportunity.volunteersRequested) {
      throw new Error('Opportunity filled');
    }

    const nextCount = opportunity.confirmedCount + 1;
    const nextStatus = deriveCapacityStatus('open', nextCount, opportunity.volunteersRequested);
    const now = serverTimestamp();

    tx.set(registrationRef, {
      opportunityId,
      uid,
      status: 'confirmed',
      displayName: safeName,
      lastAuditId: auditId,
      createdAt: preservedCreatedAt,
      updatedAt: now,
    } satisfies Omit<VolunteerRegistrationRecord, 'createdAt' | 'updatedAt'> & {
      createdAt: unknown;
      updatedAt: unknown;
    });

    tx.update(opportunityRef, {
      confirmedCount: nextCount,
      status: nextStatus,
      hasRegistrationHistory: true,
      updatedAt: now,
    });

    tx.set(auditRef, {
      opportunityId,
      action: 'register',
      at: now,
      byUid: uid,
      summary: `Registration confirmed (${nextCount}/${opportunity.volunteersRequested}).`,
      beforeStatus: opportunity.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'confirmed',
    });
  });

  const committed: VolunteerRegistrationDoc = {
    id: uid,
    opportunityId,
    uid,
    status: 'confirmed',
    displayName: safeName,
    lastAuditId: auditId,
    createdAt: preservedCreatedAt,
    updatedAt: null,
  };

  return resolveAfterCommit(committed, () => getMyRegistration(opportunityId, uid));
}

export async function cancelOpportunityRegistration(
  opportunityId: string,
  uid: string,
): Promise<VolunteerCommitResult<VolunteerRegistrationDoc>> {
  assertOperationalMutationsAllowed('Volunteer');
  const opportunityRef = doc(db(), OPPORTUNITIES, opportunityId);
  const registrationRef = doc(db(), OPPORTUNITIES, opportunityId, 'registrations', uid);
  const auditId = newAuditId();
  const auditRef = doc(db(), AUDITS, auditId);
  let committed: VolunteerRegistrationDoc | null = null;

  await runTransaction(db(), async (tx) => {
    const opportunitySnap = await tx.get(opportunityRef);
    if (!opportunitySnap.exists()) throw new Error('Opportunity not found');
    const opportunity = opportunitySnap.data() as VolunteerOpportunityRecord;

    const registrationSnap = await tx.get(registrationRef);
    if (!registrationSnap.exists()) throw new Error('You are not registered for this opportunity.');
    const registration = registrationSnap.data() as VolunteerRegistrationRecord;
    if (registration.status !== 'confirmed') {
      throw new Error('Your registration is already cancelled.');
    }

    if (opportunity.status === 'completed' || opportunity.status === 'archived') {
      throw new Error('This opportunity can no longer be changed.');
    }

    const nextCount = Math.max(0, opportunity.confirmedCount - 1);
    let nextStatus: OpportunityStatus = opportunity.status;
    if (opportunity.status === 'open' || opportunity.status === 'filled') {
      nextStatus = deriveCapacityStatus('open', nextCount, opportunity.volunteersRequested);
    }
    const now = serverTimestamp();

    tx.update(registrationRef, {
      status: 'cancelled',
      lastAuditId: auditId,
      updatedAt: now,
    });

    tx.update(opportunityRef, {
      confirmedCount: nextCount,
      status: nextStatus,
      updatedAt: now,
    });

    tx.set(auditRef, {
      opportunityId,
      action: 'cancel-registration',
      at: now,
      byUid: uid,
      summary: `Registration cancelled (${nextCount}/${opportunity.volunteersRequested}).`,
      beforeStatus: opportunity.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'cancelled',
    });

    committed = {
      id: uid,
      opportunityId,
      uid,
      status: 'cancelled',
      displayName: registration.displayName,
      lastAuditId: auditId,
      createdAt: registration.createdAt,
      updatedAt: null,
    };
  });

  if (!committed) throw new Error('Cancellation did not commit.');
  return resolveAfterCommit(committed, () => getMyRegistration(opportunityId, uid));
}

/** @deprecated Prefer listUpcoming / listPast page helpers; kept for calendar merge defaults. */
export function publicBoardToday(): string {
  return todayEastern();
}
