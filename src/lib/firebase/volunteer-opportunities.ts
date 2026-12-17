import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { occurrencesFor, type Schedulable } from '../calendar';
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
} from '../volunteers/validate';
import { assertOperationalMutationsAllowed } from './write-env';
import { getFirestoreDb } from './client';

const OPPORTUNITIES = 'volunteerOpportunities';
const PRIVATE = 'volunteerOpportunityPrivate';
const AUDITS = 'volunteerAudits';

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
  hasRegistrationHistory?: boolean;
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
    hasRegistrationHistory:
      input.hasRegistrationHistory ?? input.existingPrivate?.hasRegistrationHistory ?? false,
    createdAt: input.existingPrivate?.createdAt ?? now,
    updatedAt: now,
  } satisfies Omit<VolunteerOpportunityPrivateRecord, 'createdAt' | 'updatedAt'> & {
    createdAt: unknown;
    updatedAt: unknown;
  });
  batch.set(opportunityRef, input.payload, { merge: false });
  await batch.commit();
}

export async function listPublicVolunteerOpportunities(): Promise<VolunteerOpportunityDoc[]> {
  const snap = await getDocs(
    query(
      collection(db(), OPPORTUNITIES),
      where('status', 'in', ['open', 'filled', 'cancelled', 'completed']),
    ),
  );
  return snap.docs
    .map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord))
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title));
}

export async function listManagedVolunteerOpportunities(): Promise<VolunteerOpportunityDoc[]> {
  const snap = await getDocs(collection(db(), OPPORTUNITIES));
  return snap.docs
    .map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord))
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
}

export async function getVolunteerOpportunity(id: string): Promise<VolunteerOpportunityDoc | null> {
  const snap = await getDoc(doc(db(), OPPORTUNITIES, id));
  if (!snap.exists()) return null;
  return asDoc(snap.id, snap.data() as VolunteerOpportunityRecord);
}

async function getPrivate(id: string): Promise<VolunteerOpportunityPrivateRecord | null> {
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
  );
  if (!canTransitionOpportunity('draft', payload.status, { confirmedCount: 0, volunteersRequested: payload.volunteersRequested }) && payload.status !== 'draft') {
    // Creating directly as open is allowed from the draft transition table via open.
  }
  await commitOpportunityMutation({
    opportunityId: ref.id,
    payload: { ...payload },
    uid,
    action: 'create',
    summary: `Created “${payload.title}” as ${payload.status}.`,
    afterStatus: payload.status,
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
  const privateMeta = await getPrivate(id);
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
  const privateMeta = await getPrivate(id);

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

export async function listOpportunityAudits(opportunityId: string): Promise<VolunteerAuditRecord[]> {
  const snap = await getDocs(query(collection(db(), AUDITS), where('opportunityId', '==', opportunityId)));
  return snap.docs
    .map((row) => row.data() as VolunteerAuditRecord)
    .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
}

export async function listOpportunityRegistrations(
  opportunityId: string,
): Promise<VolunteerRegistrationDoc[]> {
  const snap = await getDocs(collection(db(), OPPORTUNITIES, opportunityId, 'registrations'));
  return snap.docs.map((row) => ({ id: row.id, ...(row.data() as VolunteerRegistrationRecord) }));
}

export async function getMyRegistration(
  opportunityId: string,
  uid: string,
): Promise<VolunteerRegistrationDoc | null> {
  const snap = await getDoc(doc(db(), OPPORTUNITIES, opportunityId, 'registrations', uid));
  if (!snap.exists()) return null;
  return { id: snap.id, ...(snap.data() as VolunteerRegistrationRecord) };
}

export async function listMyRegistrations(uid: string): Promise<
  Array<{ registration: VolunteerRegistrationDoc; opportunity: VolunteerOpportunityDoc | null }>
> {
  const snap = await getDocs(query(collectionGroup(db(), 'registrations'), where('uid', '==', uid)));
  const results: Array<{ registration: VolunteerRegistrationDoc; opportunity: VolunteerOpportunityDoc | null }> =
    [];
  for (const row of snap.docs) {
    const registration = { id: row.id, ...(row.data() as VolunteerRegistrationRecord) };
    const opportunity = await getVolunteerOpportunity(registration.opportunityId);
    results.push({ registration, opportunity });
  }
  return results.sort((a, b) =>
    String(a.opportunity?.startDate ?? '').localeCompare(String(b.opportunity?.startDate ?? '')),
  );
}

/**
 * Atomic signup: creates/reactivates registrations/{uid} and bumps confirmedCount.
 * Registration document id is always the authenticated uid.
 */
export async function registerForOpportunity(
  opportunityId: string,
  uid: string,
  displayName: string,
): Promise<VolunteerRegistrationDoc> {
  assertOperationalMutationsAllowed('Volunteer');
  const safeName = displayName.trim().slice(0, 120) || 'Member';
  const opportunityRef = doc(db(), OPPORTUNITIES, opportunityId);
  const registrationRef = doc(db(), OPPORTUNITIES, opportunityId, 'registrations', uid);
  const auditId = newAuditId();
  const auditRef = doc(db(), AUDITS, auditId);

  await runTransaction(db(), async (tx) => {
    const opportunitySnap = await tx.get(opportunityRef);
    if (!opportunitySnap.exists()) throw new Error('Opportunity not found');
    const opportunity = opportunitySnap.data() as VolunteerOpportunityRecord;
    if (opportunity.status !== 'open') {
      throw new Error(opportunity.status === 'filled' ? 'Opportunity filled' : 'This opportunity is not open for registration.');
    }
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const lastDate = opportunity.endDate || opportunity.startDate;
    if (lastDate < today) {
      throw new Error('This opportunity has already ended.');
    }

    const registrationSnap = await tx.get(registrationRef);
    if (registrationSnap.exists()) {
      const existing = registrationSnap.data() as VolunteerRegistrationRecord;
      if (existing.status === 'confirmed') {
        throw new Error("You're already signed up for this opportunity.");
      }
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
      createdAt: registrationSnap.exists()
        ? (registrationSnap.data() as VolunteerRegistrationRecord).createdAt
        : now,
      updatedAt: now,
    } satisfies Omit<VolunteerRegistrationRecord, 'createdAt' | 'updatedAt'> & {
      createdAt: unknown;
      updatedAt: unknown;
    });

    tx.update(opportunityRef, {
      confirmedCount: nextCount,
      status: nextStatus,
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

  const saved = await getMyRegistration(opportunityId, uid);
  if (!saved) throw new Error('Registration did not save.');
  return saved;
}

export async function cancelOpportunityRegistration(
  opportunityId: string,
  uid: string,
): Promise<VolunteerRegistrationDoc> {
  assertOperationalMutationsAllowed('Volunteer');
  const opportunityRef = doc(db(), OPPORTUNITIES, opportunityId);
  const registrationRef = doc(db(), OPPORTUNITIES, opportunityId, 'registrations', uid);
  const auditId = newAuditId();
  const auditRef = doc(db(), AUDITS, auditId);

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
  });

  const saved = await getMyRegistration(opportunityId, uid);
  if (!saved) throw new Error('Cancellation did not save.');
  return saved;
}
