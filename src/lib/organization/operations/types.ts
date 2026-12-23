import { standingCommitteeIds, type StandingCommitteeId, type TrusteeModel } from '../types';

/**
 * Operational organization records (Phase B4). These live in Firestore, never in git, and every
 * collection is private to administrators and explicitly granted group reviewers. Standing committee
 * definitions stay in `src/content/committees/`; a Firestore group document for a standing committee
 * holds only local operational configuration keyed to the same id.
 *
 * Website permissions describe who may operate this website. They never establish lodge authority,
 * and Google sign-in never establishes Moose membership.
 */

export const ORGANIZATION_COLLECTIONS = {
  settings: 'organizationSettings',
  groups: 'organizationGroups',
  positions: 'organizationPositions',
  assignments: 'organizationAssignments',
  seats: 'organizationSeats',
  vacancies: 'organizationVacancies',
  evidence: 'organizationEvidence',
  grants: 'organizationGrants',
  audits: 'organizationAudits',
  publicGroups: 'organizationPublicGroups',
  interests: 'organizationInterests',
  leaders: 'organizationLeaders',
  publicLeaders: 'organizationPublicLeaders',
} as const;

/** `organizationSettings/control` is written only with the Admin SDK. Absent means disabled. */
export const ORGANIZATION_CONTROL_DOC = 'control';
/** `organizationSettings/lodge` holds the Trustee configuration. Absent means unknown. */
export const ORGANIZATION_LODGE_DOC = 'lodge';

export const DEPENDENT_TRUSTEE_GROUP: StandingCommitteeId = 'loss-prevention';

// ---------------------------------------------------------------------------------------------
// Shared fields

export const verificationStatuses = ['unverified', 'needs-review', 'verified'] as const;
export type VerificationStatus = (typeof verificationStatuses)[number];

export const publicationStatuses = ['private', 'approved', 'withdrawn'] as const;
export type PublicationStatus = (typeof publicationStatuses)[number];

export const MAX_LOCAL_SUMMARY = 500;
export const MAX_HOLDER_NAME = 120;
export const MAX_EVIDENCE_LOCATOR = 200;
export const MAX_GROUP_NAME = 80;
export const MAX_GRANT_DAYS = 400;
/** Grants need explicit renewal. This is the default term when an administrator issues or renews one. */
export const DEFAULT_GRANT_DAYS = 365;

/**
 * Verification is stamped with the record version it applies to. The stamp carries forward only
 * while no material field changes, and only an administrator can stamp.
 */
export interface ReviewStamps {
  verificationStatus: VerificationStatus;
  verifiedDate: string | null;
  verifiedVersion: number | null;
  /** One evidence record whose target is this record. */
  evidenceId: string | null;
}

/** Publication approval is stamped the same way and lapses with any material content change. */
export interface PublicationStamps {
  publication: PublicationStatus;
  approvedVersion: number | null;
}

// ---------------------------------------------------------------------------------------------
// Lodge settings

export const trusteeConfigurations = ['unknown', 'three-trustees', 'one-trustee'] as const;
export type TrusteeConfiguration = (typeof trusteeConfigurations)[number];

export const dependentActions = ['activate', 'release'] as const;
export type DependentAction = (typeof dependentActions)[number];

export interface LodgeSettingsRecord extends ReviewStamps {
  trusteeModel: TrusteeConfiguration;
  reviewBy: string | null;
  /** Current assignments that depend on the Trustee structure. A model change needs zero. */
  activeDependentAssignments: number;
  lastDependentAssignmentId: string | null;
  lastDependentAction: DependentAction | null;
  version: number;
  lastAuditId: string;
  createdAt: unknown;
  updatedAt: unknown;
}

// ---------------------------------------------------------------------------------------------
// Groups

export const groupClassifications = [
  'standing-committee',
  'local-committee',
  'special-committee',
  'member-initiative',
] as const;
export type GroupClassification = (typeof groupClassifications)[number];

export const localGroupClassifications = ['local-committee', 'special-committee', 'member-initiative'] as const;
/** Classifications that act for the lodge and therefore need recognition before operating. */
export const lodgeCommitteeClassifications = ['local-committee', 'special-committee'] as const;

export const recognitionStates = [
  'established-by-general-laws',
  'not-sought',
  'proposed',
  'under-review',
  'recognized',
  'declined',
  'deferred',
  'ended',
] as const;
export type RecognitionState = (typeof recognitionStates)[number];

export const operatingStatuses = ['active', 'paused', 'inactive', 'archived'] as const;
export type OperatingStatus = (typeof operatingStatuses)[number];

export const recruitmentStatuses = ['not-configured', 'closed', 'open', 'paused'] as const;
export type RecruitmentStatus = (typeof recruitmentStatuses)[number];

export const recruitmentModes = ['serve', 'chair', 'help-occasionally'] as const;
export type RecruitmentMode = (typeof recruitmentModes)[number];

export interface RecruitmentConfig {
  status: RecruitmentStatus;
  modes: RecruitmentMode[];
  opensOn: string | null;
  closesOn: string | null;
}

export interface OrganizationGroupRecord extends ReviewStamps, PublicationStamps {
  groupId: string;
  classification: GroupClassification;
  /** Local groups only. Standing committee names come from git. */
  name: string | null;
  localSummary: string | null;
  recognition: RecognitionState;
  operatingStatus: OperatingStatus;
  recruitment: RecruitmentConfig;
  reviewBy: string | null;
  version: number;
  lastAuditId: string;
  createdAt: unknown;
  updatedAt: unknown;
}

// ---------------------------------------------------------------------------------------------
// Positions

export const positionScopes = ['board', 'appointed-office', 'group'] as const;
export type PositionScope = (typeof positionScopes)[number];

export const boardRoleKeys = [
  'president',
  'vice-president',
  'chaplain',
  'administrator',
  'treasurer',
  'trustee-1',
  'trustee-2',
  'trustee-3',
  'trustee',
  'junior-past-president',
] as const;
export const appointedRoleKeys = ['sergeant-at-arms', 'inner-guard', 'outer-guard'] as const;
export const groupRoleKeys = ['chair', 'member', 'coordinator'] as const;
export type BoardRoleKey = (typeof boardRoleKeys)[number];
export type AppointedRoleKey = (typeof appointedRoleKeys)[number];
export type GroupRoleKey = (typeof groupRoleKeys)[number];
export type PositionRoleKey = BoardRoleKey | AppointedRoleKey | GroupRoleKey;

/** Seats that exist only under one Trustee structure (General Laws §33.1). */
export const trusteeSeatModels: Partial<Record<BoardRoleKey, TrusteeModel>> = {
  'trustee-1': 'three-trustees',
  'trustee-2': 'three-trustees',
  'trustee-3': 'three-trustees',
  trustee: 'one-trustee',
};

export const positionCapacities = ['single', 'multiple'] as const;
export type PositionCapacity = (typeof positionCapacities)[number];

export const selectionMethods = [
  'elected',
  'nominated-and-elected',
  'appointed-by-president',
  'by-virtue-of-office',
  'condition-of-service',
  'member-led',
  'other-documented',
] as const;
export type SelectionMethod = (typeof selectionMethods)[number];

/** Office selection follows the cited General Laws sections in roles.yaml. */
export const officeSelectionMethods: Record<BoardRoleKey | AppointedRoleKey, SelectionMethod> = {
  president: 'elected',
  'vice-president': 'elected',
  chaplain: 'elected',
  administrator: 'nominated-and-elected',
  treasurer: 'elected',
  'trustee-1': 'elected',
  'trustee-2': 'elected',
  'trustee-3': 'elected',
  trustee: 'elected',
  'junior-past-president': 'condition-of-service',
  'sergeant-at-arms': 'appointed-by-president',
  'inner-guard': 'appointed-by-president',
  'outer-guard': 'appointed-by-president',
};

export const termRules = [
  'one-year',
  'three-year-staggered',
  'presidents-pleasure',
  'board-determined',
  'until-final-report',
  'member-led',
  'not-specified',
] as const;
export type TermRule = (typeof termRules)[number];

export const positionStatuses = ['active', 'retired'] as const;
export type PositionStatus = (typeof positionStatuses)[number];

export const seatChanges = ['activate', 'release', 'open-vacancy', 'close-vacancy'] as const;
export type SeatChange = (typeof seatChanges)[number];

/**
 * Seat limits the General Laws fix: Financial Review has two President's appointees, one of whom
 * chairs (§35.7), and Loss Prevention has two members besides the Trustees under either structure
 * (§40.3). The Chaplain and the Trustees serve by virtue of office and hold no group seat here.
 */
export const fixedSeatLimits: Readonly<Record<string, number>> = {
  'financial-review--member': 1,
  'loss-prevention--member': 2,
};

export interface OrganizationPositionRecord {
  positionId: string;
  scope: PositionScope;
  roleKey: PositionRoleKey;
  groupId: string | null;
  capacity: PositionCapacity;
  /** Most concurrent current holders. Single seats are 1; null means no fixed limit is recorded. */
  maxHolders: number | null;
  /** Moved only together with an assignment activation or release. */
  currentHolders: number;
  /** Moved only together with a vacancy opening or closing. Single seats only. */
  openVacancies: number;
  lastSeatChangeId: string | null;
  lastSeatChange: SeatChange | null;
  trusteeModel: TrusteeModel | null;
  trusteeDependent: boolean;
  selectionMethod: SelectionMethod;
  termRule: TermRule;
  status: PositionStatus;
  reviewBy: string | null;
  version: number;
  lastAuditId: string;
  createdAt: unknown;
  updatedAt: unknown;
}

// ---------------------------------------------------------------------------------------------
// Assignments, seats and vacancies

export const assignmentStatuses = ['proposed', 'current', 'ended', 'voided'] as const;
export type AssignmentStatus = (typeof assignmentStatuses)[number];

export const assignmentEndReasons = [
  'term-completed',
  'resigned',
  'removed',
  'superseded',
  'position-retired',
  'other-documented',
  'entered-in-error',
  'not-confirmed',
] as const;
/** Reasons that void a record instead of ending a real term. */
export const voidReasons = ['entered-in-error', 'not-confirmed'] as const;
export type AssignmentEndReason = (typeof assignmentEndReasons)[number];

export interface OrganizationAssignmentRecord extends ReviewStamps, PublicationStamps {
  positionId: string;
  groupId: string | null;
  seatId: string;
  /**
   * Persistent, opaque, private reference reused for the same person across terms. Never an email,
   * name or membership number.
   */
  personRef: string;
  holderName: string;
  /** Reserved for B6 verified account linking and member self-view. Always null in B4. */
  accountUid: null;
  trusteeDependent: boolean;
  selectionMethod: SelectionMethod;
  decisionDate: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  expectedEndDate: string | null;
  status: AssignmentStatus;
  endReason: AssignmentEndReason | null;
  reviewBy: string | null;
  supersedesId: string | null;
  version: number;
  lastAuditId: string;
  createdAt: unknown;
  updatedAt: unknown;
}

/** Transaction lock: one current holder per single seat, one current record per person per multi seat. */
export interface OrganizationSeatRecord {
  positionId: string;
  personRef: string | null;
  currentAssignmentId: string | null;
  openVacancyId: string | null;
  updatedAt: unknown;
}

export const vacancyStatuses = ['recorded', 'open', 'closed', 'withdrawn'] as const;
export type VacancyStatus = (typeof vacancyStatuses)[number];

export const vacancyClosedReasons = ['filled', 'position-retired', 'no-longer-required', 'other-documented'] as const;
export type VacancyClosedReason = (typeof vacancyClosedReasons)[number];

export interface OrganizationVacancyRecord extends ReviewStamps {
  positionId: string;
  groupId: string | null;
  seatId: string;
  status: VacancyStatus;
  observedDate: string;
  closedReason: VacancyClosedReason | null;
  reviewBy: string | null;
  version: number;
  lastAuditId: string;
  createdAt: unknown;
  updatedAt: unknown;
}

// ---------------------------------------------------------------------------------------------
// Evidence, grants and audits

export const evidenceKinds = [
  'general-laws',
  'lodge-bylaws',
  'lodge-minutes-reference',
  'lodge-notice',
  'officer-confirmation',
  'moose-international-notice',
  'other',
] as const;
export type EvidenceKind = (typeof evidenceKinds)[number];

export const evidenceTargetTypes = ['settings', 'group', 'assignment', 'vacancy'] as const;
export type EvidenceTargetType = (typeof evidenceTargetTypes)[number];

/**
 * A pointer to where one record's facts can be checked. Never the contents of minutes or scanned
 * sheets. It names the record it supports, so a verified record can cite only its own evidence.
 */
export interface OrganizationEvidenceRecord {
  groupId: string | null;
  targetType: EvidenceTargetType;
  /** `lodge` for settings, the group id for groups, otherwise the assignment or vacancy id. */
  targetId: string;
  kind: EvidenceKind;
  locator: string;
  observedDate: string;
  reviewBy: string | null;
  supersedesEvidenceId: string | null;
  version: number;
  lastAuditId: string;
  createdAt: unknown;
}

export const grantCapabilities = [
  'read-group-config',
  'manage-group-config',
  'read-assignments',
  'propose-assignments',
  'read-evidence',
  'record-evidence',
  'review-interest',
  'find-volunteers',
  'record-attendance',
] as const;
export type GrantCapability = (typeof grantCapabilities)[number];

/**
 * Milestone 1B: a website coordinator reviews the group's active expressions of interest that members
 * chose to share with coordinators. It is a read on its own, needs no other capability, and confers
 * no access to group configuration, evidence, audits or account profiles.
 */
export const COORDINATOR_REVIEW_CAPABILITY = 'review-interest' as const satisfies GrantCapability;

/**
 * Milestone 3B: search the skills members chose to share with organizers, for a published, open
 * opportunity sponsored by the group, and send private invitations to it. It needs no other
 * capability, implies none, and reads no skills profile, contact choice or account record.
 */
export const FIND_VOLUNTEERS_CAPABILITY = 'find-volunteers' as const satisfies GrantCapability;

/**
 * Milestone 4B: see the private roster of a started date the group sponsors and record whether each
 * registered member attended. It needs no other capability, implies none, and never reaches hours,
 * skills profiles, contact choices or account records.
 */
export const RECORD_ATTENDANCE_CAPABILITY = 'record-attendance' as const satisfies GrantCapability;

/** Each write capability needs its read capability, so a grant lists everything it allows. */
export const capabilityPrerequisites: Partial<Record<GrantCapability, GrantCapability>> = {
  'manage-group-config': 'read-group-config',
  'propose-assignments': 'read-assignments',
  'record-evidence': 'read-evidence',
};

export const grantStatuses = ['active', 'revoked'] as const;
export type GrantStatus = (typeof grantStatuses)[number];

/**
 * A scoped website permission for one group. Each capability allows one kind of read or write and
 * implies nothing else. Audits, vacancies, seats and lodge settings stay with administrators. A
 * grant supplements the site role without changing it and confers no lodge authority.
 */
export interface OrganizationGrantRecord {
  uid: string;
  groupId: string;
  capabilities: GrantCapability[];
  status: GrantStatus;
  expiresAt: unknown;
  revokedAt: unknown | null;
  version: number;
  lastAuditId: string;
  createdAt: unknown;
  updatedAt: unknown;
}

export const auditTargetTypes = ['settings', 'group', 'position', 'assignment', 'vacancy', 'evidence', 'grant', 'leader'] as const;
export type AuditTargetType = (typeof auditTargetTypes)[number];

export const auditTargetCollections: Record<AuditTargetType, string> = {
  settings: ORGANIZATION_COLLECTIONS.settings,
  group: ORGANIZATION_COLLECTIONS.groups,
  position: ORGANIZATION_COLLECTIONS.positions,
  assignment: ORGANIZATION_COLLECTIONS.assignments,
  vacancy: ORGANIZATION_COLLECTIONS.vacancies,
  evidence: ORGANIZATION_COLLECTIONS.evidence,
  grant: ORGANIZATION_COLLECTIONS.grants,
  leader: ORGANIZATION_COLLECTIONS.leaders,
};

export const auditReasonCodes = [
  'initial-record',
  'correction',
  'lodge-decision',
  'term-change',
  'verification',
  'publication-review',
  'recognition-change',
  'recruitment-change',
  'trustee-configuration',
  'access-change',
  'routine-review',
] as const;
export type AuditReasonCode = (typeof auditReasonCodes)[number];

/** Append-only. Field names only: no names, contacts, narrative or evidence contents. */
export interface OrganizationAuditRecord {
  action: 'create' | 'update';
  targetType: AuditTargetType;
  targetId: string;
  groupId: string | null;
  byUid: string;
  at: unknown;
  beforeVersion: number | null;
  afterVersion: number;
  beforeStatus: string | null;
  afterStatus: string | null;
  changedFields: string[];
  reasonCode: AuditReasonCode;
}

// ---------------------------------------------------------------------------------------------
// Public group display and private expressions of interest (milestone 1A)

/**
 * The only public view of a group record. Rules accept it only as an exact derivation of an
 * approved, verified group with a review date, and every group save keeps it in step or removes it.
 * It never carries evidence, audit, assignment, grant or account fields.
 */
export interface OrganizationPublicGroupRecord {
  groupId: string;
  classification: GroupClassification;
  name: string | null;
  localSummary: string | null;
  recognition: RecognitionState;
  operatingStatus: 'active' | 'paused';
  /** The group's recruitment, without the `chair` mode. Chair vacancies are not advertised. */
  recruitment: RecruitmentConfig;
  approvedVersion: number;
  /** The group's review date. The display and interest intake stop after it. */
  visibleUntil: string;
  updatedAt: unknown;
}

/** The ways a member may offer to help. `chair` is never offered here. */
export const interestModes = ['serve', 'help-occasionally'] as const;
export type InterestMode = (typeof interestModes)[number];

export const interestStatuses = ['submitted', 'withdrawn'] as const;
export type InterestStatus = (typeof interestStatuses)[number];

/**
 * One account's interest in one group, at `{uid}__{groupId}`. Owned by the account; readable by that
 * account and administrators. It is not an appointment, a membership record or a commitment.
 *
 * Milestone 1B: when the member opts in, `contactName` and `contactEmail` are a snapshot of the account's
 * name and sign-in email, and the group's website coordinators may read the record while it stays
 * submitted. Opting out or withdrawing clears the snapshot. Records written before 1B have none of the
 * three fields and are never visible to coordinators.
 */
export interface OrganizationInterestRecord {
  uid: string;
  groupId: string;
  mode: InterestMode;
  status: InterestStatus;
  version: number;
  createdAt: unknown;
  updatedAt: unknown;
  submittedAt: unknown;
  withdrawnAt: unknown | null;
  coordinatorSharing?: boolean;
  contactName?: string | null;
  contactEmail?: string | null;
}

/** The contact snapshot a member agrees to share with the group's website coordinators. */
export interface InterestContact {
  name: string;
  email: string;
}

export const INTEREST_CONTACT_NAME_MAX = 120;

// ---------------------------------------------------------------------------------------------
// Ids

export const LOCAL_GROUP_ID_PATTERN = /^local-[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const PERSON_REF_PATTERN = /^p_[A-Za-z0-9]{8,40}$/;
export const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{6,80}$/;
export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isStandingGroupId(value: string): value is StandingCommitteeId {
  return (standingCommitteeIds as readonly string[]).includes(value);
}

export function isLocalGroupId(value: string): boolean {
  return value.length <= 64 && LOCAL_GROUP_ID_PATTERN.test(value);
}

export function officePositionId(roleKey: BoardRoleKey | AppointedRoleKey): string {
  return `office--${roleKey}`;
}

export function groupPositionId(groupId: string, roleKey: GroupRoleKey): string {
  return `${groupId}--${roleKey}`;
}

export function seatIdFor(positionId: string, capacity: PositionCapacity, personRef: string): string {
  return capacity === 'single' ? positionId : `${positionId}__${personRef}`;
}

export function grantIdFor(uid: string, groupId: string): string {
  return `${uid}__${groupId}`;
}

export function interestIdFor(uid: string, groupId: string): string {
  return `${uid}__${groupId}`;
}

export function isGroupId(value: string): boolean {
  return isStandingGroupId(value) || isLocalGroupId(value);
}
