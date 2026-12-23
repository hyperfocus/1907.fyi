import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { occurrencesFor, type Schedulable } from '../calendar';
import type {
  CalendarEventDoc,
  CalendarEventPrivateRecord,
  CalendarEventRecord,
  EventPublicationStatus,
} from '../events/types';
import { parseCalendarEventInput, toFirestorePayload } from '../events/validate';
import { assertCalendarMutationsAllowed } from './calendar-env';
import { getFirestoreDb } from './client';

const EVENTS = 'calendarEvents';
const PRIVATE = 'calendarEventPrivate';
const AUDITS = 'calendarEventAudits';

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function asDoc(id: string, data: CalendarEventRecord): CalendarEventDoc {
  return { id, ...data };
}

function newAuditId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `audit_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function eventDetailHref(eventId: string, occurrenceDate?: string): string {
  const params = new URLSearchParams({ id: eventId });
  if (occurrenceDate) params.set('date', occurrenceDate);
  return `/calendar/event/?${params.toString()}`;
}

export function eventToSchedulable(event: CalendarEventDoc): Schedulable {
  return {
    id: event.id,
    title: event.title,
    description: event.description,
    category: event.category,
    startDate: event.startDate,
    startTime: event.timeKnown && event.startTime ? event.startTime : undefined,
    endTime: event.timeKnown && event.endTime ? event.endTime : undefined,
    location: event.location ?? undefined,
    href: eventDetailHref(event.id),
    demonstration: false,
    repeats: event.repeats,
    repeatUntil: event.repeatUntil ?? undefined,
    weekday: event.weekday ?? undefined,
    ordinalWeek: event.ordinalWeek ?? undefined,
    exceptionDates: event.exceptionDates ?? [],
    official: event.origin === 'lodge-official' || event.category === 'official',
    origin: event.origin,
    sourceTitle: event.sourceType ?? undefined,
    sourceUrl: event.sourceUrl ?? undefined,
    status: event.status === 'cancelled' ? 'cancelled' : event.status,
    cancellationNotice: event.cancellationNotice ?? undefined,
  };
}

export function publicOccurrencesFromEvents(events: CalendarEventDoc[]) {
  return events
    .filter((event) => event.status === 'published' || event.status === 'cancelled')
    .flatMap((event) => {
      const base = eventToSchedulable(event);
      return occurrencesFor(base).map((occurrence) => ({
        ...occurrence,
        href: eventDetailHref(event.id, occurrence.occurrenceDate),
      }));
    });
}

async function commitEventMutation(input: {
  eventId: string;
  payload: Record<string, unknown>;
  uid: string;
  action: string;
  summary: string;
  beforeStatus?: EventPublicationStatus | null;
  afterStatus: EventPublicationStatus;
  existingPrivate?: CalendarEventPrivateRecord | null;
}): Promise<void> {
  assertCalendarMutationsAllowed();
  // Creates use deterministic audit id == eventId. Updates append a new audit id.
  // One batch: rules use getAfter/existsAfter to require the audit (+ private) atomically.
  const auditId = input.existingPrivate ? newAuditId() : input.eventId;
  const eventRef = doc(db(), EVENTS, input.eventId);
  const privateRef = doc(db(), PRIVATE, input.eventId);
  const auditRef = doc(db(), AUDITS, auditId);
  const now = serverTimestamp();

  const batch = writeBatch(db());
  batch.set(auditRef, {
    eventId: input.eventId,
    action: input.action,
    at: now,
    byUid: input.uid,
    summary: input.summary,
    beforeStatus: input.beforeStatus ?? null,
    afterStatus: input.afterStatus,
  });
  batch.set(privateRef, {
    eventId: input.eventId,
    createdByUid: input.existingPrivate?.createdByUid ?? input.uid,
    updatedByUid: input.uid,
    lastAuditId: auditId,
    createdAt: input.existingPrivate?.createdAt ?? now,
    updatedAt: now,
  } satisfies Omit<CalendarEventPrivateRecord, 'createdAt' | 'updatedAt'> & {
    createdAt: unknown;
    updatedAt: unknown;
  });
  batch.set(eventRef, input.payload, { merge: false });
  await batch.commit();
}

export async function listPublicCalendarEvents(): Promise<CalendarEventDoc[]> {
  const snap = await getDocs(
    query(collection(db(), EVENTS), where('status', 'in', ['published', 'cancelled'])),
  );
  return snap.docs.map((row) => asDoc(row.id, row.data() as CalendarEventRecord));
}

/** Published and cancelled events related to one committee or group. Drafts and archived never load. */
export async function listGroupCalendarEvents(groupId: string): Promise<CalendarEventDoc[]> {
  const snap = await getDocs(
    query(
      collection(db(), EVENTS),
      where('groupId', '==', groupId),
      where('status', 'in', ['published', 'cancelled']),
    ),
  );
  return snap.docs.map((row) => asDoc(row.id, row.data() as CalendarEventRecord));
}

export async function listManagedCalendarEvents(): Promise<CalendarEventDoc[]> {
  const snap = await getDocs(collection(db(), EVENTS));
  return snap.docs
    .map((row) => asDoc(row.id, row.data() as CalendarEventRecord))
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
}

export async function getCalendarEvent(id: string): Promise<CalendarEventDoc | null> {
  const snap = await getDoc(doc(db(), EVENTS, id));
  if (!snap.exists()) return null;
  return asDoc(snap.id, snap.data() as CalendarEventRecord);
}

async function getPrivate(id: string): Promise<CalendarEventPrivateRecord | null> {
  const snap = await getDoc(doc(db(), PRIVATE, id));
  if (!snap.exists()) return null;
  return snap.data() as CalendarEventPrivateRecord;
}

export async function createCalendarEvent(raw: unknown, uid: string): Promise<CalendarEventDoc> {
  const input = parseCalendarEventInput(raw);
  const ref = doc(collection(db(), EVENTS));
  const payload = toFirestorePayload(input, {
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await commitEventMutation({
    eventId: ref.id,
    payload: { ...payload },
    uid,
    action: 'create',
    summary: `Created “${payload.title}” as ${payload.status}.`,
    afterStatus: payload.status,
  });
  return asDoc(ref.id, payload as CalendarEventRecord);
}

export async function updateCalendarEvent(id: string, raw: unknown, uid: string): Promise<CalendarEventDoc> {
  const existing = await getCalendarEvent(id);
  if (!existing) throw new Error('Event not found');
  const privateMeta = await getPrivate(id);
  const input = parseCalendarEventInput(raw);
  const payload = toFirestorePayload(input, {
    createdAt: existing.createdAt,
    updatedAt: serverTimestamp(),
  });
  await commitEventMutation({
    eventId: id,
    payload: { ...payload },
    uid,
    action: 'update',
    summary: `Updated “${payload.title}” (${existing.status} → ${payload.status}).`,
    beforeStatus: existing.status,
    afterStatus: payload.status,
    existingPrivate: privateMeta,
  });
  return asDoc(id, payload as CalendarEventRecord);
}

export async function setCalendarEventStatus(
  id: string,
  status: EventPublicationStatus,
  uid: string,
  extras: { cancellationNotice?: string | null } = {},
): Promise<CalendarEventDoc> {
  const existing = await getCalendarEvent(id);
  if (!existing) throw new Error('Event not found');
  const privateMeta = await getPrivate(id);
  const cancellationNotice =
    status === 'cancelled'
      ? (extras.cancellationNotice ?? existing.cancellationNotice ?? 'This event has been cancelled.')
      : (existing.cancellationNotice ?? null);

  const input = parseCalendarEventInput({
    title: existing.title,
    description: existing.description,
    category: existing.category,
    origin: existing.origin,
    startDate: existing.startDate,
    endDate: existing.endDate ?? null,
    timeKnown: existing.timeKnown,
    startTime: existing.startTime ?? null,
    endTime: existing.endTime ?? null,
    location: existing.location ?? null,
    timezone: existing.timezone,
    repeats: existing.repeats,
    repeatUntil: existing.repeatUntil ?? null,
    weekday: existing.weekday ?? null,
    ordinalWeek: existing.ordinalWeek ?? null,
    exceptionDates: existing.exceptionDates ?? [],
    status,
    cancellationNotice,
    demonstration: false,
    sourceUrl: existing.sourceUrl ?? null,
    sourceType: existing.sourceType ?? null,
    verificationStatus: existing.verificationStatus,
    verifiedDate: existing.verifiedDate ?? null,
    groupId: existing.groupId ?? null,
  });
  const payload = toFirestorePayload(input, {
    createdAt: existing.createdAt,
    updatedAt: serverTimestamp(),
  });
  await commitEventMutation({
    eventId: id,
    payload: { ...payload },
    uid,
    action: status,
    summary: `Set status of “${existing.title}” to ${status}.`,
    beforeStatus: existing.status,
    afterStatus: status,
    existingPrivate: privateMeta,
  });
  return asDoc(id, payload as CalendarEventRecord);
}

export async function listEventAudits(eventId: string) {
  const snap = await getDocs(query(collection(db(), AUDITS), where('eventId', '==', eventId)));
  return snap.docs
    .map((row) => ({ id: row.id, ...(row.data() as object) }))
    .sort((a, b) => String((b as { at?: unknown }).at ?? '').localeCompare(String((a as { at?: unknown }).at ?? '')));
}
