import type { ContactVisibility, VolunteerKind } from '../schemas';
import type { EventOrigin, EventSourceType, EventVerificationStatus } from '../events/types';

/** Fixed scheduling zone for volunteer opportunities. */
export const VOLUNTEER_TIMEZONE = 'America/New_York' as const;

/** Operational opportunity lifecycle (Firestore). Markdown demos keep the shorter schema statuses. */
export const opportunityStatuses = [
  'draft',
  'open',
  'filled',
  'cancelled',
  'completed',
  'archived',
] as const;
export type OpportunityStatus = (typeof opportunityStatuses)[number];

/** Statuses anonymous visitors may read. */
export const publicOpportunityStatuses = ['open', 'filled', 'cancelled', 'completed'] as const;

export const registrationStatuses = ['confirmed', 'cancelled'] as const;
export type RegistrationStatus = (typeof registrationStatuses)[number];

/**
 * Public opportunity document. Never includes administrative UIDs, emails, or roster names.
 * Timestamps are operational metadata, not personal account fields.
 */
export interface VolunteerOpportunityRecord {
  title: string;
  description: string;
  kind: VolunteerKind;
  origin: EventOrigin;
  startDate: string;
  endDate?: string | null;
  timeKnown: boolean;
  startTime?: string | null;
  endTime?: string | null;
  location?: string | null;
  timezone: typeof VOLUNTEER_TIMEZONE;
  skills?: string | null;
  volunteersRequested: number;
  confirmedCount: number;
  status: OpportunityStatus;
  cancellationNotice?: string | null;
  contactVisibility: ContactVisibility;
  /**
   * Public-safe contact label only. Never store phone numbers or email addresses.
   * Must be null unless contactVisibility is `public`.
   */
  contactLabel?: string | null;
  demonstration: false;
  sourceUrl?: string | null;
  sourceType?: EventSourceType | null;
  verificationStatus: EventVerificationStatus;
  verifiedDate?: string | null;
  /** Optional link to a calendar event; not a duplicated calendar record. */
  relatedCalendarEventId?: string | null;
  /**
   * UTC instant when registration closes, derived from America/New_York wall time
   * (end time when known, otherwise end of the last date). Compared to request.time in rules.
   */
  registrationClosesAt: unknown;
  /** True once any registration has been written; never reset to false. */
  hasRegistrationHistory: boolean;
  createdAt: unknown;
  updatedAt: unknown;
}

/** Manager-only companion. Holds UIDs, audit pointer, and organizer-only contact. */
export interface VolunteerOpportunityPrivateRecord {
  opportunityId: string;
  createdByUid: string;
  updatedByUid: string;
  lastAuditId: string;
  /** Organizer-only contact label; never mirrored onto the public opportunity document. */
  organizerContactLabel?: string | null;
  createdAt: unknown;
  updatedAt: unknown;
}

export interface VolunteerAuditRecord {
  opportunityId: string;
  action: string;
  at: unknown;
  byUid: string;
  /** Public-safe summary; never store email or display names. */
  summary: string;
  beforeStatus?: OpportunityStatus | null;
  afterStatus?: OpportunityStatus | null;
  registrationUid?: string | null;
  registrationStatus?: RegistrationStatus | null;
}

/**
 * Private registration under volunteerOpportunities/{id}/registrations/{uid}.
 * Deterministic id == auth uid. displayName is a roster snapshot for organizers only.
 */
export interface VolunteerRegistrationRecord {
  opportunityId: string;
  uid: string;
  status: RegistrationStatus;
  displayName: string;
  /** Audit document created in the same transaction as this registration write. */
  lastAuditId: string;
  createdAt: unknown;
  updatedAt: unknown;
}

export type VolunteerOpportunityDoc = VolunteerOpportunityRecord & { id: string };
export type VolunteerRegistrationDoc = VolunteerRegistrationRecord & { id: string };

export function remainingCapacity(opportunity: Pick<VolunteerOpportunityRecord, 'volunteersRequested' | 'confirmedCount'>): number {
  return Math.max(0, opportunity.volunteersRequested - opportunity.confirmedCount);
}

export function isPublicOpportunityStatus(status: OpportunityStatus): boolean {
  return (publicOpportunityStatuses as readonly string[]).includes(status);
}

export function isRegistrableStatus(status: OpportunityStatus): boolean {
  return status === 'open' || status === 'filled';
}
