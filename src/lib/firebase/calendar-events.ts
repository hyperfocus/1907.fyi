import {
  collection,
  doc,
  getDocs,
  query,
  serverTimestamp,
  where,
  type Firestore,
} from 'firebase/firestore';
import {
  CALENDAR_AUDITS,
  CALENDAR_EVENTS,
  commitCalendarMutation,
  listCalendarEvents,
  readCalendarEvent,
  readCalendarEventPrivate,
} from '../events/calendar-store';
import type {
  CalendarEventDoc,
  CalendarEventPrivateRecord,
  CalendarEventRecord,
  EventPublicationStatus,
} from '../events/types';
import { parseCalendarEventInput, toFirestorePayload, verificationAuditNote } from '../events/validate';
import { assertCalendarMutationsAllowed } from './calendar-env';
import { getFirestoreDb } from './client';

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function asDoc(id: string, data: CalendarEventRecord): CalendarEventDoc {
  return { id, ...data };
}

export { eventDetailHref, eventToSchedulable, publicOccurrencesFromEvents } from '../events/occurrences';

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
  const { uid, ...rest } = input;
  await commitCalendarMutation(db(), { ...rest, actorUid: uid });
}

export async function listPublicCalendarEvents(): Promise<CalendarEventDoc[]> {
  return listCalendarEvents(db(), ['published', 'cancelled']);
}

/** Published and cancelled events related to one committee or group. Drafts and archived never load. */
export async function listGroupCalendarEvents(groupId: string): Promise<CalendarEventDoc[]> {
  const snap = await getDocs(
    query(
      collection(db(), CALENDAR_EVENTS),
      where('groupId', '==', groupId),
      where('status', 'in', ['published', 'cancelled']),
    ),
  );
  return snap.docs.map((row) => asDoc(row.id, row.data() as CalendarEventRecord));
}

export async function listManagedCalendarEvents(): Promise<CalendarEventDoc[]> {
  return (await listCalendarEvents(db()))
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
}

export async function getCalendarEvent(id: string): Promise<CalendarEventDoc | null> {
  return readCalendarEvent(db(), id);
}

async function getPrivate(id: string): Promise<CalendarEventPrivateRecord | null> {
  return readCalendarEventPrivate(db(), id);
}

export async function createCalendarEvent(raw: unknown, uid: string): Promise<CalendarEventDoc> {
  const input = parseCalendarEventInput(raw);
  const ref = doc(collection(db(), CALENDAR_EVENTS));
  const payload = toFirestorePayload(input, {
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await commitEventMutation({
    eventId: ref.id,
    payload: { ...payload },
    uid,
    action: 'create',
    summary: `Created “${payload.title}” as ${payload.status}.${verificationAuditNote(null, payload)}`,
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
    summary: `Updated “${payload.title}” (${existing.status} → ${payload.status}).${verificationAuditNote(existing, payload)}`,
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
    sourceMedium: existing.sourceMedium ?? null,
    sourceAttribution: existing.sourceAttribution ?? null,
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
  const snap = await getDocs(query(collection(db(), CALENDAR_AUDITS), where('eventId', '==', eventId)));
  return snap.docs
    .map((row) => ({ id: row.id, ...(row.data() as object) }))
    .sort((a, b) => String((b as { at?: unknown }).at ?? '').localeCompare(String((a as { at?: unknown }).at ?? '')));
}
