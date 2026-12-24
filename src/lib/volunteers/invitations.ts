import { looksLikeElectionContent } from '../notifications/election-filter';
import type { FieldError } from '../ui/errors';
import {
  skillLevels,
  type AvailabilityOption,
  type CommitmentOption,
  type SkillLevel,
} from './skills';
import { opportunityRoles, type RoleCountsSource, type VolunteerOpportunityRecord, type VolunteerRoleView } from './types';

/**
 * Milestone 3B: private volunteer invitations. An invitation names one recipient, one opportunity
 * (one date of a recurring schedule is its own opportunity) and optionally a suggested role. It never
 * registers, reserves a place, assigns a role, records attendance or hours, or appoints anyone.
 */

export const invitationStatuses = ['pending', 'declined', 'registered', 'withdrawn'] as const;
export type InvitationStatus = (typeof invitationStatuses)[number];

/** What members and organizers see: a pending invitation whose opportunity is no longer open lapses. */
export type InvitationDisplayStatus = InvitationStatus | 'unavailable';

export const invitationStatusLabels: Record<InvitationDisplayStatus, string> = {
  pending: 'Pending',
  declined: 'Declined',
  registered: 'Accepted',
  withdrawn: 'Withdrawn by organizer',
  unavailable: 'No longer available',
};

/**
 * An invitation records the member's answer, not their current sign-up: someone who accepted may
 * cancel later, and current sign-ups are counted from registrations.
 */
export const invitationOutcomeNote =
  'Answers show how each member replied to the invitation. A member who accepted may cancel later; current sign-ups are the Confirmed numbers.';
export const myInvitationOutcomeNote =
  'These show how you answered each invitation, not whether you are signed up now. For your current sign-ups, see';

export const VOLUNTEER_INVITATIONS_COLLECTION = 'volunteerInvitations';
export const VOLUNTEER_FINDER_SCOPES_COLLECTION = 'volunteerFinderScopes';
/** Shown to organizers when changing the sponsor of a date that has invitations. */
export const sponsorChangeInvitationsNote =
  'If anyone was invited to this date on behalf of its current sponsor, changing the sponsor ends those invitations: they stay private to the members who received them and show as no longer available, the earlier group loses access to them, and the new group does not see them. Sign-ups are not affected.';

/** Recipients per send, search page size and invitation note length; the rules enforce the last two. */
export const INVITATION_LIMITS = {
  recipients: 10,
  searchPage: 25,
  message: 300,
  listPage: 100,
} as const;

export const INVITATION_ATTEMPT_PATTERN = /^i[a-z0-9]{15}$/;

export interface VolunteerInvitationRecord {
  opportunityId: string;
  recipientUid: string;
  /** The display name the recipient shared for search when invited. */
  recipientName: string;
  /** The skills profile the recipient had when invited. */
  profileId: string;
  groupId: string;
  roleId: string | null;
  message: string | null;
  invitedByUid: string;
  /** Present only on invitations sent by a website administrator under expanded consent. */
  administratorSender?: true;
  status: InvitationStatus;
  version: number;
  attemptId: string;
  createdAt: unknown;
  updatedAt: unknown;
  respondedAt: unknown | null;
}

export type VolunteerInvitationDoc = VolunteerInvitationRecord & { id: string };

export function invitationIdFor(opportunityId: string, recipientUid: string): string {
  return `${opportunityId}__${recipientUid}`;
}

type OpportunityState = Pick<VolunteerOpportunityRecord, 'status' | 'registrationClosesAt'>;

function closesAtMs(value: unknown): number {
  const stamp = value as { toMillis?: () => number } | null;
  if (stamp && typeof stamp.toMillis === 'function') return stamp.toMillis();
  if (value instanceof Date) return value.getTime();
  return Number.NaN;
}

/** Whether new invitations, and responses to pending ones, still make sense for this opportunity. */
export function opportunityStillInvitable(opportunity: OpportunityState | null, nowMs: number): boolean {
  if (!opportunity || opportunity.status !== 'open') return false;
  const closes = closesAtMs(opportunity.registrationClosesAt);
  return Number.isFinite(closes) && closes > nowMs;
}

/**
 * The status to show. A pending invitation lapses (No longer available) once its opportunity is
 * filled, cancelled, completed, closed for registration or unreadable, or is now sponsored by a
 * group other than the one that sent it; it is never stored that way, so reopening the opportunity
 * makes it pending again. Responses stay as recorded.
 */
export function invitationDisplayStatus(
  invitation: Pick<VolunteerInvitationRecord, 'status'> & { groupId?: string },
  opportunity: (OpportunityState & { groupId?: string | null }) | null,
  nowMs: number,
): InvitationDisplayStatus {
  if (invitation.status !== 'pending') return invitation.status;
  if (!invitationSponsorCurrent(invitation, opportunity)) return 'unavailable';
  return opportunityStillInvitable(opportunity, nowMs) ? 'pending' : 'unavailable';
}

/** Whether the group that sent the invitation still sponsors the opportunity. */
export function invitationSponsorCurrent(
  invitation: { groupId?: string },
  opportunity: { groupId?: string | null } | null,
): boolean {
  return invitation.groupId === undefined || (opportunity?.groupId ?? null) === invitation.groupId;
}

/** The suggested role as it stands now: offered with places, full, or no longer offered. */
export function suggestedRoleState(
  opportunity: RoleCountsSource,
  roleId: string | null,
): { kind: 'none' } | { kind: 'open' | 'full'; role: VolunteerRoleView } | { kind: 'removed' } {
  if (!roleId) return { kind: 'none' };
  const role = opportunityRoles(opportunity).find((entry) => entry.id === roleId);
  if (!role) return { kind: 'removed' };
  return { kind: role.full ? 'full' : 'open', role };
}

export interface InvitationStaffing {
  label: string;
  needed: number;
  confirmed: number;
  pending: number;
  remaining: number;
}

/**
 * Staffing for organizers, kept apart from invitations: remaining places come from confirmed
 * registrations only. Pending invitations never count toward capacity.
 */
export function invitationStaffing(
  opportunity: RoleCountsSource,
  invitations: ReadonlyArray<Pick<VolunteerInvitationRecord, 'status' | 'roleId'>>,
): InvitationStaffing[] {
  const pendingFor = (roleId: string | null) =>
    invitations.filter((invitation) => invitation.status === 'pending' && (roleId === null || invitation.roleId === roleId)).length;
  const roles = opportunityRoles(opportunity);
  const rows: InvitationStaffing[] = [];
  if (roles.length > 1) {
    for (const role of roles) {
      rows.push({ label: role.name, needed: role.capacity, confirmed: role.confirmed, pending: pendingFor(role.id), remaining: role.remaining });
    }
  }
  rows.push({
    label: roles.length > 1 ? 'All roles' : (roles[0]?.name ?? 'Volunteers'),
    needed: opportunity.volunteersRequested,
    confirmed: opportunity.confirmedCount,
    pending: pendingFor(null),
    remaining: Math.max(0, opportunity.volunteersRequested - opportunity.confirmedCount),
  });
  return rows;
}

/** A short, optional note. Volunteer business only: election material is refused (permanent policy). */
export function validateInvitationMessage(raw: string): { ok: true; value: string | null } | { ok: false; errors: FieldError[] } {
  const value = raw.trim();
  if (!value) return { ok: true, value: null };
  if (value.length > INVITATION_LIMITS.message) {
    return { ok: false, errors: [{ field: 'invitationMessage', message: `Use at most ${INVITATION_LIMITS.message} characters.` }] };
  }
  if (looksLikeElectionContent(value)) {
    return {
      ok: false,
      errors: [{ field: 'invitationMessage', message: 'Invitations are for volunteer work only and cannot mention elections, candidates or campaigns.' }],
    };
  }
  return { ok: true, value };
}

/** What an organizer sees for one member who chose to be found. */
export interface DiscoveryRow {
  uid: string;
  profileId: string;
  displayName: string;
  skills: Record<string, SkillLevel>;
  activities: string[];
  commitments: CommitmentOption[];
  availability: AvailabilityOption[];
}

export interface DiscoveryFilters {
  /** A skill id to search on; null lists everyone in scope. */
  skill: string | null;
  /** Lowest experience level for that skill; null accepts any, including not stated. */
  minLevel: SkillLevel | null;
  availability: AvailabilityOption[];
  commitments: CommitmentOption[];
  activities?: string[];
}

const levelRank = (level: SkillLevel): number => (level === 'unstated' ? -1 : skillLevels.indexOf(level));

/**
 * Narrows a page the organizer is already allowed to read. Availability and commitment filters
 * keep anyone who chose any of the checked options. No ranking or score: rows keep the query order.
 */
export function matchesDiscoveryFilters(row: DiscoveryRow, filters: DiscoveryFilters): boolean {
  if (filters.skill) {
    const level = row.skills[filters.skill];
    if (!level) return false;
    if (filters.minLevel && filters.minLevel !== 'unstated' && levelRank(level) < levelRank(filters.minLevel)) return false;
  }
  if (filters.availability.length) {
    const flexible = row.availability.includes('flexible');
    if (!flexible && !filters.availability.some((option) => row.availability.includes(option))) return false;
  }
  if (filters.commitments.length && !filters.commitments.some((option) => row.commitments.includes(option))) return false;
  if (filters.activities?.length && !filters.activities.some((option) => row.activities.includes(option))) return false;
  return true;
}

/** The plain-language preview an organizer confirms before sending. */
export function invitationPreviewText(input: {
  title: string;
  when: string;
  roleName: string | null;
  message: string | null;
  recipients: readonly string[];
}): string {
  const lines = [
    `Invite ${input.recipients.length} member${input.recipients.length === 1 ? '' : 's'} to “${input.title}”?`,
    '',
    `When: ${input.when}`,
    input.roleName ? `Suggested role: ${input.roleName}` : 'No suggested role',
    input.message ? `Your note: ${input.message}` : 'No note',
    '',
    `To: ${input.recipients.join(', ')}`,
    '',
    'Each member sees this privately in My 1907 and decides whether to sign up. An invitation does not sign anyone up or hold a place.',
  ];
  return lines.join('\n');
}
