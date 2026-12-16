import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import { occurrencesFor, type Schedulable } from '../calendar';
import type { CalendarEventDoc, CalendarEventRecord, EventPublicationStatus } from '../events/types';
import { parseCalendarEventInput, toFirestorePayload } from '../events/validate';
import { getFirestoreDb } from './client';

const EVENTS = 'calendarEvents';
const AUDITS = 'calendarEventAudits';

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function asDoc(id: string, data: CalendarEventRecord): CalendarEventDoc {
  return { id, ...data };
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
    href: `/calendar/event/?id=${encodeURIComponent(event.id)}`,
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
    .flatMap((event) => occurrencesFor(eventToSchedulable(event)));
}

async function writeAudit(input: {
  eventId: string;
  action: string;
  byUid: string;
  summary: string;
  beforeStatus?: EventPublicationStatus | null;
  afterStatus?: EventPublicationStatus | null;
}) {
  await addDoc(collection(db(), AUDITS), {
    eventId: input.eventId,
    action: input.action,
    at: serverTimestamp(),
    byUid: input.byUid,
    summary: input.summary,
    beforeStatus: input.beforeStatus ?? null,
    afterStatus: input.afterStatus ?? null,
  });
}

export async function listPublicCalendarEvents(): Promise<CalendarEventDoc[]> {
  const snap = await getDocs(
    query(collection(db(), EVENTS), where('status', 'in', ['published', 'cancelled'])),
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

export async function createCalendarEvent(raw: unknown, uid: string): Promise<CalendarEventDoc> {
  const input = parseCalendarEventInput(raw);
  const ref = doc(collection(db(), EVENTS));
  const payload = toFirestorePayload(input, {
    createdByUid: uid,
    updatedByUid: uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await setDoc(ref, payload);
  await writeAudit({
    eventId: ref.id,
    action: 'create',
    byUid: uid,
    summary: `Created “${payload.title}” as ${payload.status}.`,
    afterStatus: payload.status,
  });
  return asDoc(ref.id, payload as CalendarEventRecord);
}

export async function updateCalendarEvent(id: string, raw: unknown, uid: string): Promise<CalendarEventDoc> {
  const existing = await getCalendarEvent(id);
  if (!existing) throw new Error('Event not found');
  const input = parseCalendarEventInput(raw);
  const payload = toFirestorePayload(input, {
    createdByUid: existing.createdByUid,
    updatedByUid: uid,
    createdAt: existing.createdAt,
    updatedAt: serverTimestamp(),
  });
  await updateDoc(doc(db(), EVENTS, id), { ...payload });
  await writeAudit({
    eventId: id,
    action: 'update',
    byUid: uid,
    summary: `Updated “${payload.title}” (${existing.status} → ${payload.status}).`,
    beforeStatus: existing.status,
    afterStatus: payload.status,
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
  const patch: Record<string, unknown> = {
    status,
    updatedAt: serverTimestamp(),
    updatedByUid: uid,
  };
  if (status === 'cancelled') {
    patch.cancellationNotice = extras.cancellationNotice ?? existing.cancellationNotice ?? 'Cancelled.';
  }
  await updateDoc(doc(db(), EVENTS, id), patch);
  await writeAudit({
    eventId: id,
    action: status,
    byUid: uid,
    summary: `Set status of “${existing.title}” to ${status}.`,
    beforeStatus: existing.status,
    afterStatus: status,
  });
  return { ...existing, status, cancellationNotice: (patch.cancellationNotice as string) ?? existing.cancellationNotice };
}

export async function listEventAudits(eventId: string) {
  const snap = await getDocs(query(collection(db(), AUDITS), where('eventId', '==', eventId)));
  return snap.docs.map((row) => ({ id: row.id, ...(row.data() as object) }));
}
