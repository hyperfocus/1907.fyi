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
  type WriteBatch,
} from 'firebase/firestore';
import type {
  CalendarEventDoc,
  CalendarEventPrivateRecord,
  CalendarEventRecord,
  EventPublicationStatus,
} from './types';

/**
 * Shared calendar persistence for the website and the MCP service. Every mutation is one batch:
 * the public event, the manager-only private record and a new audit entry. firestore.rules require
 * all three together, so neither caller can write an event without its audit.
 */
export const CALENDAR_EVENTS = 'calendarEvents';
export const CALENDAR_PRIVATE = 'calendarEventPrivate';
export const CALENDAR_AUDITS = 'calendarEventAudits';

/** Writes made through the MCP service. Rules require `via` to match the signed-in channel. */
export interface McpMutationChannel {
  via: 'mcp';
  /** The audit id the caller last saw; rules refuse the write if a newer change landed since. */
  previousAuditId: string | null;
}

export interface CalendarMutation {
  eventId: string;
  payload: Record<string, unknown>;
  /** The member the change is attributed to. */
  actorUid: string;
  action: string;
  summary: string;
  beforeStatus?: EventPublicationStatus | null;
  afterStatus: EventPublicationStatus;
  existingPrivate?: CalendarEventPrivateRecord | null;
  /** Creates default to the event id; updates default to a random id. */
  auditId?: string;
  channel?: McpMutationChannel;
  /** Further writes that must commit in the same batch. */
  extend?: (batch: WriteBatch) => void;
}

export function newAuditId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `audit_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function commitCalendarMutation(db: Firestore, input: CalendarMutation): Promise<string> {
  const auditId = input.auditId ?? (input.existingPrivate ? newAuditId() : input.eventId);
  const now = serverTimestamp();
  const batch = writeBatch(db);
  batch.set(doc(db, CALENDAR_AUDITS, auditId), {
    eventId: input.eventId,
    action: input.action,
    at: now,
    byUid: input.actorUid,
    summary: input.summary,
    beforeStatus: input.beforeStatus ?? null,
    afterStatus: input.afterStatus,
    ...(input.channel ? { via: input.channel.via, previousAuditId: input.channel.previousAuditId } : {}),
  });
  batch.set(doc(db, CALENDAR_PRIVATE, input.eventId), {
    eventId: input.eventId,
    createdByUid: input.existingPrivate?.createdByUid ?? input.actorUid,
    updatedByUid: input.actorUid,
    lastAuditId: auditId,
    createdAt: input.existingPrivate?.createdAt ?? now,
    updatedAt: now,
  });
  batch.set(doc(db, CALENDAR_EVENTS, input.eventId), input.payload, { merge: false });
  input.extend?.(batch);
  await batch.commit();
  return auditId;
}

function asDoc(id: string, data: CalendarEventRecord): CalendarEventDoc {
  return { id, ...data };
}

export async function readCalendarEvent(db: Firestore, id: string): Promise<CalendarEventDoc | null> {
  const snap = await getDoc(doc(db, CALENDAR_EVENTS, id));
  return snap.exists() ? asDoc(snap.id, snap.data() as CalendarEventRecord) : null;
}

export async function readCalendarEventPrivate(db: Firestore, id: string): Promise<CalendarEventPrivateRecord | null> {
  const snap = await getDoc(doc(db, CALENDAR_PRIVATE, id));
  return snap.exists() ? (snap.data() as CalendarEventPrivateRecord) : null;
}

/** All events visible to the caller, optionally limited to some statuses. */
export async function listCalendarEvents(db: Firestore, statuses?: EventPublicationStatus[]): Promise<CalendarEventDoc[]> {
  const ref = collection(db, CALENDAR_EVENTS);
  const snap = await getDocs(statuses ? query(ref, where('status', 'in', statuses)) : ref);
  return snap.docs.map((row) => asDoc(row.id, row.data() as CalendarEventRecord));
}
