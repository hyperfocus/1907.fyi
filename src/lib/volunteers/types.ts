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

/** Internal lodge work, or community service outside the lodge. Absent on older records. */
export const serviceScopes = ['lodge', 'community'] as const;
export type ServiceScope = (typeof serviceScopes)[number];

/**
 * The single role of an opportunity without named roles, and of every record saved before roles
 * existed. Registrations without a `roleId` belong to it.
 */
export const GENERAL_ROLE_ID = 'general';
export const GENERAL_ROLE_NAME = 'General volunteer';
export const MAX_VOLUNTEER_ROLES = 6;
export const VOLUNTEER_ROLE_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MAX_VOLUNTEER_ROLE_ID_LENGTH = 40;

/** Lowercase words joined by hyphens, as firestore.rules requires; never an object key such as `__proto__`. */
export function isVolunteerRoleId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_VOLUNTEER_ROLE_ID_LENGTH && VOLUNTEER_ROLE_ID_PATTERN.test(value);
}

/**
 * One role (or task) on an opportunity, keyed by a stable id in `roles`. Organizers edit it; its
 * confirmed count lives in `roleConfirmed`, which only member sign-up and cancellation change.
 */
export interface VolunteerRoleRecord {
  name: string;
  description?: string | null;
  capacity: number;
  /** Display position, 0-based. */
  order: number;
}

/** Optional plain-language details shown before sign-up. Never personal contact details. */
export const volunteerDetailKeys = ['tasks', 'physical', 'age', 'supplies', 'dress', 'instructions'] as const;
export type VolunteerDetailKey = (typeof volunteerDetailKeys)[number];
export type VolunteerOpportunityDetails = Partial<Record<VolunteerDetailKey, string | null>>;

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
   * Optional sponsoring group: a standing committee id, or a local group id that had a current
   * public display when it was chosen. Never a private record.
   */
  groupId?: string | null;
  serviceScope?: ServiceScope | null;
  details?: VolunteerOpportunityDetails | null;
  /**
   * Roles by stable id; capacities sum to `volunteersRequested`. Absent on records saved before
   * roles existed, which have one general role.
   */
  roles?: Record<string, VolunteerRoleRecord>;
  /**
   * Confirmed volunteers per role id, listing only roles with at least one; the counts add up to
   * `confirmedCount`. Written only by member sign-up and cancellation, so an organizer's save can
   * never change or drop a commitment. Present whenever `roles` is.
   */
  roleConfirmed?: Record<string, number>;
  /**
   * Recurring schedule this date belongs to (`isSeriesId`). The document id is
   * `${seriesId}-${startDate}`. Set at creation and never changed; it groups dates for display and
   * grants no access. Absent on one-time opportunities.
   */
  seriesId?: string;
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
  /**
   * A restricted Facebook group source. Kept off the public opportunity until an organizer confirms
   * it may be released. MCP may record it; only an organizer confirmation on the website sets
   * `sourceReleaseConfirmed`.
   */
  restrictedSourceUrl?: string | null;
  restrictedSourceNote?: string | null;
  /** Organizer-visible description of a public or member-reported source that is not a link. */
  sourceNote?: string | null;
  sourceReleaseConfirmed?: boolean;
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
  /**
   * Only on the create audit of a date in a recurring schedule (whose id is the date's id): every
   * date the organizer approved, so an interrupted save can be finished. Audits never change.
   */
  seriesDates?: string[];
  /**
   * Only alongside `seriesDates`: the details every date of the schedule is created from
   * (`SeriesTemplate`), so finishing an interrupted save never copies a date edited since.
   */
  seriesTemplate?: Record<string, unknown>;
  /** Present only on writes made through the MCP connector. */
  via?: 'mcp';
  previousAuditId?: string | null;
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
  /** The role signed up for. Absent or null means the general role (records from before roles). */
  roleId?: string | null;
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

export interface VolunteerRoleView {
  id: string;
  name: string;
  description: string | null;
  capacity: number;
  confirmed: number;
  remaining: number;
  full: boolean;
}

export type RoleCountsSource = Pick<
  VolunteerOpportunityRecord,
  'roles' | 'roleConfirmed' | 'volunteersRequested' | 'confirmedCount'
>;

function isRoleRecord(role: unknown): role is VolunteerRoleRecord {
  if (typeof role !== 'object' || role === null) return false;
  const { name, description, capacity } = role as Record<string, unknown>;
  return (
    typeof name === 'string' &&
    name.trim().length > 0 &&
    (description === undefined || description === null || typeof description === 'string') &&
    Number.isInteger(capacity) &&
    (capacity as number) >= 1
  );
}

function confirmedFor(counts: Record<string, number>, id: string): number {
  if (!Object.prototype.hasOwnProperty.call(counts, id)) return 0;
  const value = counts[id];
  return Number.isInteger(value) && value > 0 ? value : 0;
}

/**
 * Roles in display order. A record without roles has one general role covering its whole capacity.
 * Entries with an invalid id or malformed fields are left out, and counts are read only from the
 * record's own keys, so stored data can never reach inherited object properties.
 */
export function opportunityRoles(opportunity: RoleCountsSource): VolunteerRoleView[] {
  const view = (
    id: string,
    role: Pick<VolunteerRoleRecord, 'name' | 'description' | 'capacity'>,
    confirmed: number,
  ): VolunteerRoleView => {
    const remaining = Math.max(0, role.capacity - confirmed);
    return {
      id,
      name: role.name,
      description: role.description ?? null,
      capacity: role.capacity,
      confirmed,
      remaining,
      full: remaining === 0,
    };
  };
  const entries =
    opportunity.roles && typeof opportunity.roles === 'object'
      ? Object.entries(opportunity.roles).filter(
          (entry): entry is [string, VolunteerRoleRecord] => isVolunteerRoleId(entry[0]) && isRoleRecord(entry[1]),
        )
      : [];
  if (entries.length === 0) {
    return [
      view(GENERAL_ROLE_ID, { name: GENERAL_ROLE_NAME, capacity: opportunity.volunteersRequested }, opportunity.confirmedCount),
    ];
  }
  const confirmed =
    opportunity.roleConfirmed && typeof opportunity.roleConfirmed === 'object' ? opportunity.roleConfirmed : {};
  const position = (role: VolunteerRoleRecord) => (Number.isInteger(role.order) ? role.order : Number.MAX_SAFE_INTEGER);
  return entries
    .sort(([a, left], [b, right]) => position(left) - position(right) || a.localeCompare(b))
    .map(([id, role]) => view(id, role, confirmedFor(confirmed, id)));
}

/**
 * True when members should see role names: several roles, or a single role the organizer named.
 * A single role still called “General volunteer” (every record saved before roles, and the editor’s
 * default) keeps the plain experience without role labels.
 */
export function hasNamedRoles(opportunity: RoleCountsSource): boolean {
  const roles = opportunityRoles(opportunity);
  if (roles.length > 1) return true;
  const only = roles[0];
  return Boolean(only && only.name.trim().toLowerCase() !== GENERAL_ROLE_NAME.toLowerCase());
}

/** The role a registration counts against. */
export function registrationRoleId(registration: Pick<VolunteerRegistrationRecord, 'roleId'>): string {
  return registration.roleId || GENERAL_ROLE_ID;
}

export function roleNameFor(
  opportunity: RoleCountsSource,
  roleId: string,
): string | null {
  return opportunityRoles(opportunity).find((role) => role.id === roleId)?.name ?? null;
}

export interface StaffingSummary {
  needed: number;
  confirmed: number;
  remaining: number;
  roles: VolunteerRoleView[];
  fullyStaffed: VolunteerRoleView[];
  understaffed: VolunteerRoleView[];
}

/** Totals and per-role availability for organizers. Counts only, never identities. */
export function staffingSummary(opportunity: RoleCountsSource): StaffingSummary {
  const roles = opportunityRoles(opportunity);
  return {
    needed: opportunity.volunteersRequested,
    confirmed: opportunity.confirmedCount,
    remaining: Math.max(0, opportunity.volunteersRequested - opportunity.confirmedCount),
    roles,
    fullyStaffed: roles.filter((role) => role.full),
    understaffed: roles.filter((role) => !role.full),
  };
}

export function isPublicOpportunityStatus(status: OpportunityStatus): boolean {
  return (publicOpportunityStatuses as readonly string[]).includes(status);
}

export function isRegistrableStatus(status: OpportunityStatus): boolean {
  return status === 'open' || status === 'filled';
}
