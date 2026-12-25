import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
  type Firestore,
  type WriteBatch,
} from 'firebase/firestore';
import { registrationClosesAtDate } from './schedule';
import type {
  OpportunityStatus,
  VolunteerOpportunityDoc,
  VolunteerOpportunityPrivateRecord,
  VolunteerOpportunityRecord,
} from './types';

/**
 * Volunteer persistence the MCP service shares with the website rules. Every mutation is one batch:
 * the opportunity, its manager-only private record, the audit entry and, for MCP, the idempotency
 * record. firestore.rules require those writes together.
 */
export const VOLUNTEER_OPPORTUNITIES = 'volunteerOpportunities';
export const VOLUNTEER_PRIVATE = 'volunteerOpportunityPrivate';
export const VOLUNTEER_AUDITS = 'volunteerAudits';

export interface McpVolunteerChannel {
  via: 'mcp';
  previousAuditId: string | null;
}

export interface VolunteerStoreMutation {
  opportunityId: string;
  payload: Record<string, unknown>;
  actorUid: string;
  action: string;
  summary: string;
  beforeStatus?: OpportunityStatus | null;
  afterStatus: OpportunityStatus;
  existingPrivate?: VolunteerOpportunityPrivateRecord | null;
  organizerContactLabel?: string | null;
  restrictedSourceUrl?: string | null;
  restrictedSourceNote?: string | null;
  sourceNote?: string | null;
  sourceReleaseConfirmed?: boolean;
  auditId?: string;
  channel?: McpVolunteerChannel;
  extend?: (batch: WriteBatch) => void;
}

export function newVolunteerAuditId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `audit_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function closesAtFor(payload: {
  startDate: string;
  endDate?: string | null;
  timeKnown: boolean;
  endTime?: string | null;
}): Timestamp {
  return Timestamp.fromDate(
    registrationClosesAtDate({
      startDate: payload.startDate,
      endDate: payload.endDate ?? null,
      timeKnown: payload.timeKnown,
      endTime: payload.timeKnown ? (payload.endTime ?? null) : null,
      timezone: 'America/New_York',
    }),
  );
}

export async function commitVolunteerMutation(db: Firestore, input: VolunteerStoreMutation): Promise<string> {
  const auditId = input.auditId ?? (input.existingPrivate ? newVolunteerAuditId() : input.opportunityId);
  const now = serverTimestamp();
  const batch = writeBatch(db);
  batch.set(doc(db, VOLUNTEER_AUDITS, auditId), {
    opportunityId: input.opportunityId,
    action: input.action,
    at: now,
    byUid: input.actorUid,
    summary: input.summary,
    beforeStatus: input.beforeStatus ?? null,
    afterStatus: input.afterStatus,
    registrationUid: null,
    registrationStatus: null,
    ...(input.channel ? { via: input.channel.via, previousAuditId: input.channel.previousAuditId } : {}),
  });
  batch.set(doc(db, VOLUNTEER_PRIVATE, input.opportunityId), {
    opportunityId: input.opportunityId,
    createdByUid: input.existingPrivate?.createdByUid ?? input.actorUid,
    updatedByUid: input.actorUid,
    lastAuditId: auditId,
    organizerContactLabel:
      input.organizerContactLabel !== undefined
        ? input.organizerContactLabel
        : (input.existingPrivate?.organizerContactLabel ?? null),
    restrictedSourceUrl:
      input.restrictedSourceUrl !== undefined
        ? input.restrictedSourceUrl
        : (input.existingPrivate?.restrictedSourceUrl ?? null),
    restrictedSourceNote:
      input.restrictedSourceNote !== undefined
        ? input.restrictedSourceNote
        : (input.existingPrivate?.restrictedSourceNote ?? null),
    sourceNote: input.sourceNote !== undefined ? input.sourceNote : (input.existingPrivate?.sourceNote ?? null),
    sourceReleaseConfirmed:
      input.sourceReleaseConfirmed ?? input.existingPrivate?.sourceReleaseConfirmed ?? false,
    createdAt: input.existingPrivate?.createdAt ?? now,
    updatedAt: now,
  });
  batch.set(doc(db, VOLUNTEER_OPPORTUNITIES, input.opportunityId), input.payload, { merge: false });
  input.extend?.(batch);
  await batch.commit();
  return auditId;
}

function asDoc(id: string, data: VolunteerOpportunityRecord): VolunteerOpportunityDoc {
  return { id, ...data };
}

export async function readVolunteerOpportunity(db: Firestore, id: string): Promise<VolunteerOpportunityDoc | null> {
  const snap = await getDoc(doc(db, VOLUNTEER_OPPORTUNITIES, id));
  return snap.exists() ? asDoc(snap.id, snap.data() as VolunteerOpportunityRecord) : null;
}

export async function readVolunteerOpportunityPrivate(
  db: Firestore,
  id: string,
): Promise<VolunteerOpportunityPrivateRecord | null> {
  const snap = await getDoc(doc(db, VOLUNTEER_PRIVATE, id));
  return snap.exists() ? (snap.data() as VolunteerOpportunityPrivateRecord) : null;
}

export async function listVolunteerOpportunities(
  db: Firestore,
  statuses?: OpportunityStatus[],
): Promise<VolunteerOpportunityDoc[]> {
  const ref = collection(db, VOLUNTEER_OPPORTUNITIES);
  const snap = await getDocs(statuses ? query(ref, where('status', 'in', statuses)) : ref);
  return snap.docs.map((row) => asDoc(row.id, row.data() as VolunteerOpportunityRecord));
}
