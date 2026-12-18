import type { TrusteeModel } from '../types';
import {
  DEPENDENT_TRUSTEE_GROUP,
  ISO_DATE_PATTERN,
  MAX_EVIDENCE_LOCATOR,
  MAX_EVIDENCE_REFS,
  MAX_GROUP_NAME,
  MAX_HOLDER_NAME,
  MAX_LOCAL_SUMMARY,
  PERSON_REF_PATTERN,
  RECORD_ID_PATTERN,
  appointedRoleKeys,
  boardRoleKeys,
  groupPositionId,
  groupRoleKeys,
  isLocalGroupId,
  isStandingGroupId,
  lodgeCommitteeClassifications,
  officePositionId,
  officeSelectionMethods,
  seatIdFor,
  trusteeSeatModels,
  voidReasons,
  type AppointedRoleKey,
  type AssignmentStatus,
  type BoardRoleKey,
  type GroupClassification,
  type GroupRoleKey,
  type LodgeSettingsRecord,
  type OperatingStatus,
  type OrganizationAssignmentRecord,
  type OrganizationEvidenceRecord,
  type OrganizationGroupRecord,
  type OrganizationPositionRecord,
  type OrganizationVacancyRecord,
  type PositionCapacity,
  type PositionScope,
  type RecognitionState,
  type TrusteeConfiguration,
  type VacancyStatus,
} from './types';

/**
 * Pure lifecycle and validation rules for operational organization records. `firestore.rules`
 * enforces the same constraints; these helpers let the adapter fail early with a clear message and
 * let unit tests pin the contract. Nothing here infers an appointment, vacancy, membership or
 * recognition: every state change is an explicit, audited action.
 */

// ---------------------------------------------------------------------------------------------
// Transitions

const recognitionTransitions: Record<RecognitionState, readonly RecognitionState[]> = {
  'established-by-general-laws': [],
  'not-sought': ['proposed'],
  proposed: ['under-review', 'not-sought'],
  'under-review': ['recognized', 'declined', 'deferred'],
  deferred: ['under-review', 'not-sought'],
  declined: ['proposed', 'not-sought'],
  recognized: ['ended'],
  ended: [],
};

export function recognitionTransitionAllowed(from: RecognitionState, to: RecognitionState): boolean {
  return from === to || recognitionTransitions[from].includes(to);
}

export function operatingTransitionAllowed(from: OperatingStatus, to: OperatingStatus): boolean {
  return from === to || from !== 'archived';
}

const assignmentTransitions: Record<AssignmentStatus, readonly AssignmentStatus[]> = {
  proposed: ['proposed', 'current', 'voided'],
  current: ['current', 'ended', 'voided'],
  ended: ['ended'],
  voided: [],
};

export function assignmentTransitionAllowed(from: AssignmentStatus, to: AssignmentStatus): boolean {
  return assignmentTransitions[from].includes(to);
}

const vacancyTransitions: Record<VacancyStatus, readonly VacancyStatus[]> = {
  recorded: ['recorded', 'open', 'withdrawn'],
  open: ['open', 'closed', 'withdrawn'],
  closed: [],
  withdrawn: [],
};

export function vacancyTransitionAllowed(from: VacancyStatus, to: VacancyStatus): boolean {
  return vacancyTransitions[from].includes(to);
}

export function isLodgeCommitteeClassification(classification: GroupClassification): boolean {
  return (lodgeCommitteeClassifications as readonly string[]).includes(classification);
}

// ---------------------------------------------------------------------------------------------
// Field helpers

export function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATE_PATTERN.test(value);
}

function optionalIsoDate(value: unknown): boolean {
  return value === null || isIsoDate(value);
}

/** Personal contact details never belong in operational organization text. */
export function containsContactDetails(value: string): boolean {
  return /@/.test(value) || /\d{3}.*\d{4}/.test(value);
}

function plainText(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && value.trim().length >= min && value.length <= max && !/[<>]/.test(value);
}

function evidenceRefs(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_EVIDENCE_REFS &&
    value.every((id) => typeof id === 'string' && RECORD_ID_PATTERN.test(id))
  );
}

function verificationProblems(record: {
  verificationStatus: string;
  verifiedDate: string | null;
  evidenceIds: string[];
}): string[] {
  if (record.verificationStatus !== 'verified') return [];
  const problems: string[] = [];
  if (!isIsoDate(record.verifiedDate)) problems.push('A verified record needs a verified date.');
  if (record.evidenceIds.length === 0) problems.push('A verified record needs at least one evidence reference.');
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Settings

export function trusteeConfigurationProblems(
  settings: Pick<LodgeSettingsRecord, 'trusteeModel' | 'verificationStatus' | 'verifiedDate' | 'evidenceIds' | 'reviewBy'>,
): string[] {
  const problems = [...verificationProblems(settings)];
  if (!evidenceRefs(settings.evidenceIds)) problems.push('Evidence references are invalid.');
  if (!optionalIsoDate(settings.reviewBy)) problems.push('Review date must be YYYY-MM-DD.');
  if (settings.trusteeModel !== 'unknown' && settings.verificationStatus !== 'verified') {
    problems.push('A Trustee structure can be recorded only after it is verified. Leave it unknown until then.');
  }
  return problems;
}

/** A recorded structure may change only when no current assignment depends on it. */
export function trusteeModelChangeAllowed(
  current: Pick<LodgeSettingsRecord, 'trusteeModel' | 'activeDependentAssignments'> | null,
  next: TrusteeConfiguration,
): boolean {
  if (!current || current.trusteeModel === next) return true;
  return current.activeDependentAssignments === 0;
}

/** Whether a position's dependency on the Trustee structure is satisfied by the lodge settings. */
export function trusteeRequirementMet(
  position: Pick<OrganizationPositionRecord, 'trusteeDependent' | 'trusteeModel'>,
  settings: Pick<LodgeSettingsRecord, 'trusteeModel' | 'verificationStatus'> | null,
): boolean {
  if (!position.trusteeDependent) return true;
  if (!settings || settings.verificationStatus !== 'verified' || settings.trusteeModel === 'unknown') return false;
  return position.trusteeModel === null || position.trusteeModel === settings.trusteeModel;
}

// ---------------------------------------------------------------------------------------------
// Groups

export function groupProblems(group: OrganizationGroupRecord, groupId: string): string[] {
  const problems: string[] = [];
  if (group.groupId !== groupId) problems.push('Group id must match the document id.');
  if (group.classification === 'standing-committee') {
    if (!isStandingGroupId(groupId)) problems.push('Only the eleven standing committee ids can be standing committees.');
    if (group.recognition !== 'established-by-general-laws') {
      problems.push('Standing committees are established by the General Laws; their recognition cannot change.');
    }
    if (group.name !== null) problems.push('Standing committee names come from the reviewed profiles, not Firestore.');
    if (group.operatingStatus !== 'active') problems.push('A standing committee cannot be paused or archived here.');
  } else {
    if (!isLocalGroupId(groupId)) problems.push('Local group ids start with “local-” and use lowercase words.');
    if (!plainText(group.name, 3, MAX_GROUP_NAME)) problems.push('Local groups need a short plain-text name.');
    if (group.recognition === 'established-by-general-laws') {
      problems.push('Only standing committees are established by the General Laws.');
    }
    if (isLodgeCommitteeClassification(group.classification)) {
      if (group.recognition === 'not-sought') problems.push('A lodge committee needs a recognition state.');
      if (group.operatingStatus === 'active' && group.recognition !== 'recognized') {
        problems.push('A local or special committee operates only after documented recognition.');
      }
      if (group.recognition === 'ended' && !['inactive', 'archived'].includes(group.operatingStatus)) {
        problems.push('An ended committee must be inactive or archived.');
      }
    }
  }
  if (group.localSummary !== null) {
    if (!plainText(group.localSummary, 1, MAX_LOCAL_SUMMARY)) problems.push('Keep the local summary to short plain text.');
    else if (containsContactDetails(group.localSummary)) problems.push('Do not put contact details in a local summary.');
  }
  if (group.recognition === 'recognized' && group.verificationStatus !== 'verified') {
    problems.push('Recognition needs verified evidence.');
  }
  if (group.publication === 'approved' && group.verificationStatus !== 'verified') {
    problems.push('Only verified records can be approved for publication.');
  }
  const recruitment = group.recruitment;
  if (recruitment.status === 'open') {
    if (group.operatingStatus !== 'active') problems.push('Recruitment can open only for an active group.');
    if (recruitment.modes.length === 0) problems.push('Choose at least one way to help before opening recruitment.');
  }
  if (groupId === DEPENDENT_TRUSTEE_GROUP && recruitment.modes.includes('chair')) {
    problems.push('A Trustee chairs Loss Prevention; it cannot recruit a general chair.');
  }
  if (!optionalIsoDate(recruitment.opensOn) || !optionalIsoDate(recruitment.closesOn)) {
    problems.push('Recruitment dates must be YYYY-MM-DD.');
  } else if (recruitment.opensOn && recruitment.closesOn && recruitment.closesOn < recruitment.opensOn) {
    problems.push('Recruitment cannot close before it opens.');
  }
  if (!evidenceRefs(group.evidenceIds)) problems.push('Evidence references are invalid.');
  if (!optionalIsoDate(group.reviewBy)) problems.push('Review date must be YYYY-MM-DD.');
  problems.push(...verificationProblems(group));
  return problems;
}

export function groupUpdateProblems(before: OrganizationGroupRecord, after: OrganizationGroupRecord): string[] {
  const problems = groupProblems(after, before.groupId);
  if (after.classification !== before.classification) {
    problems.push('Classification cannot change. Record a new group instead.');
  }
  if (!recognitionTransitionAllowed(before.recognition, after.recognition)) {
    problems.push(`Recognition cannot move from ${before.recognition} to ${after.recognition}.`);
  }
  if (!operatingTransitionAllowed(before.operatingStatus, after.operatingStatus)) {
    problems.push('An archived group stays archived.');
  }
  return problems;
}

/** Fields a scoped group coordinator may change. Everything else needs a website administrator. */
export const coordinatorGroupFields = ['localSummary', 'recruitment', 'reviewBy', 'evidenceIds'] as const;

// ---------------------------------------------------------------------------------------------
// Positions

export function positionScopeFor(roleKey: string): PositionScope | null {
  if ((boardRoleKeys as readonly string[]).includes(roleKey)) return 'board';
  if ((appointedRoleKeys as readonly string[]).includes(roleKey)) return 'appointed-office';
  if ((groupRoleKeys as readonly string[]).includes(roleKey)) return 'group';
  return null;
}

export function expectedCapacity(roleKey: string): PositionCapacity {
  return roleKey === 'member' || roleKey === 'coordinator' ? 'multiple' : 'single';
}

export function expectedPositionId(position: Pick<OrganizationPositionRecord, 'scope' | 'roleKey' | 'groupId'>): string {
  return position.scope === 'group'
    ? groupPositionId(position.groupId ?? '', position.roleKey as GroupRoleKey)
    : officePositionId(position.roleKey as BoardRoleKey | AppointedRoleKey);
}

export function expectedTrusteeModel(roleKey: string): TrusteeModel | null {
  return trusteeSeatModels[roleKey as BoardRoleKey] ?? null;
}

export function positionProblems(position: OrganizationPositionRecord, positionId: string): string[] {
  const problems: string[] = [];
  if (position.positionId !== positionId) problems.push('Position id must match the document id.');
  if (positionScopeFor(position.roleKey) !== position.scope) problems.push('Role does not belong to that scope.');
  if (position.scope === 'group' ? !position.groupId : position.groupId !== null) {
    problems.push('Group positions need a group; offices have none.');
  }
  if (expectedPositionId(position) !== positionId) problems.push(`Use the id ${expectedPositionId(position)}.`);
  if (position.capacity !== expectedCapacity(position.roleKey)) problems.push('Capacity does not match the role.');
  if (position.trusteeModel !== expectedTrusteeModel(position.roleKey)) {
    problems.push('Trustee seats are tied to the matching Trustee structure.');
  }
  const dependent = position.trusteeModel !== null || position.groupId === DEPENDENT_TRUSTEE_GROUP;
  if (position.trusteeDependent !== dependent) problems.push('Trustee dependency does not match the position.');
  if (position.scope !== 'group') {
    const expected = officeSelectionMethods[position.roleKey as BoardRoleKey | AppointedRoleKey];
    if (position.selectionMethod !== expected) problems.push(`This office is ${expected}.`);
  }
  if (position.groupId === DEPENDENT_TRUSTEE_GROUP && position.roleKey === 'chair') {
    if (position.selectionMethod !== 'by-virtue-of-office') {
      problems.push('A Trustee chairs Loss Prevention by virtue of office.');
    }
  }
  if (!optionalIsoDate(position.reviewBy)) problems.push('Review date must be YYYY-MM-DD.');
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Assignments

export function assignmentProblems(
  assignment: OrganizationAssignmentRecord,
  position: Pick<OrganizationPositionRecord, 'positionId' | 'groupId' | 'capacity' | 'trusteeDependent' | 'status'>,
): string[] {
  const problems: string[] = [];
  if (assignment.positionId !== position.positionId) problems.push('Assignment and position do not match.');
  if (assignment.groupId !== position.groupId) problems.push('Assignment group must match the position.');
  if (assignment.trusteeDependent !== position.trusteeDependent) problems.push('Trustee dependency must match the position.');
  if (!PERSON_REF_PATTERN.test(assignment.personRef)) problems.push('Person reference must be an opaque p_ id.');
  if (assignment.seatId !== seatIdFor(position.positionId, position.capacity, assignment.personRef)) {
    problems.push('Seat does not match the position capacity.');
  }
  if (!plainText(assignment.holderName, 1, MAX_HOLDER_NAME) || containsContactDetails(assignment.holderName)) {
    problems.push('Holder name must be a short name with no contact details.');
  }
  if (!isIsoDate(assignment.effectiveFrom)) problems.push('Effective date must be YYYY-MM-DD.');
  for (const key of ['decisionDate', 'effectiveTo', 'expectedEndDate', 'verifiedDate', 'reviewBy'] as const) {
    if (!optionalIsoDate(assignment[key])) problems.push(`${key} must be YYYY-MM-DD.`);
  }
  if (assignment.effectiveTo && assignment.effectiveTo < assignment.effectiveFrom) {
    problems.push('A term cannot end before it starts.');
  }
  if (!evidenceRefs(assignment.evidenceIds)) problems.push('Evidence references are invalid.');
  problems.push(...verificationProblems(assignment));
  if (assignment.status === 'proposed' || assignment.status === 'current') {
    if (assignment.effectiveTo !== null || assignment.endReason !== null) {
      problems.push('Only an ended or voided assignment has an end date or reason.');
    }
  }
  if (assignment.status === 'current' && assignment.verificationStatus !== 'verified') {
    problems.push('An assignment becomes current only after verification.');
  }
  const voidReason = (voidReasons as readonly string[]).includes(assignment.endReason ?? '');
  if (assignment.status === 'ended') {
    if (!assignment.effectiveTo) problems.push('An ended assignment needs an end date.');
    if (!assignment.endReason || voidReason) problems.push('Give a documented end reason.');
  }
  if (assignment.status === 'voided') {
    if (!voidReason) problems.push('A voided record was entered in error or never confirmed.');
    if (assignment.publication !== 'private') problems.push('A voided record stays private.');
  }
  if (assignment.publication === 'approved') {
    if (assignment.verificationStatus !== 'verified' || !['current', 'ended'].includes(assignment.status)) {
      problems.push('Only verified current or past assignments can be approved for publication.');
    }
  }
  if (assignment.status === 'proposed' && assignment.publication !== 'private') {
    problems.push('A proposed assignment stays private.');
  }
  return problems;
}

/** Fields that never change after a record is created. */
export const assignmentIdentityFields = [
  'positionId',
  'groupId',
  'seatId',
  'personRef',
  'trusteeDependent',
  'supersedesId',
] as const;

/** Fields that stay fixed once an assignment is current. Corrections void and supersede instead. */
export const assignmentCurrentFixedFields = [
  ...assignmentIdentityFields,
  'holderName',
  'selectionMethod',
  'decisionDate',
  'effectiveFrom',
] as const;

/** An ended assignment may only change how it is published or when it is next reviewed. */
export const assignmentEndedMutableFields = ['publication', 'reviewBy'] as const;

export function assignmentUpdateProblems(
  before: OrganizationAssignmentRecord,
  after: OrganizationAssignmentRecord,
): string[] {
  const problems: string[] = [];
  if (!assignmentTransitionAllowed(before.status, after.status)) {
    problems.push(`An assignment cannot move from ${before.status} to ${after.status}.`);
  }
  const fixed: readonly string[] = before.status === 'proposed' ? assignmentIdentityFields : assignmentCurrentFixedFields;
  for (const key of fixed) {
    if (!sameValue(before[key as keyof OrganizationAssignmentRecord], after[key as keyof OrganizationAssignmentRecord])) {
      problems.push(`${key} cannot change. Void the record and record a corrected one.`);
    }
  }
  if (before.status === 'ended') {
    const allowed: readonly string[] = assignmentEndedMutableFields;
    for (const key of Object.keys(after) as (keyof OrganizationAssignmentRecord)[]) {
      if (['version', 'lastAuditId', 'updatedAt', ...allowed].includes(key)) continue;
      if (!sameValue(before[key], after[key])) {
        problems.push('An ended assignment is a historical record. Only its publication can change.');
        break;
      }
    }
    if (after.publication === 'approved' && before.publication !== 'approved') {
      problems.push('A past assignment cannot be newly approved for publication.');
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Vacancies and evidence

export function vacancyProblems(vacancy: OrganizationVacancyRecord, position: Pick<OrganizationPositionRecord, 'positionId' | 'groupId' | 'capacity'>): string[] {
  const problems: string[] = [];
  if (vacancy.positionId !== position.positionId || vacancy.groupId !== position.groupId) {
    problems.push('Vacancy and position do not match.');
  }
  if (position.capacity !== 'single' || vacancy.seatId !== position.positionId) {
    problems.push('Vacancies are recorded only for single-holder positions.');
  }
  if (!isIsoDate(vacancy.observedDate)) problems.push('Observed date must be YYYY-MM-DD.');
  if (!optionalIsoDate(vacancy.reviewBy)) problems.push('Review date must be YYYY-MM-DD.');
  if (!evidenceRefs(vacancy.evidenceIds)) problems.push('Evidence references are invalid.');
  problems.push(...verificationProblems(vacancy));
  if (vacancy.status === 'open' && (vacancy.verificationStatus !== 'verified' || !vacancy.reviewBy)) {
    problems.push('A vacancy is open only when it is explicitly verified and has a review date.');
  }
  if ((vacancy.status === 'closed') !== (vacancy.closedReason !== null)) {
    problems.push('Only a closed vacancy has a closing reason.');
  }
  return problems;
}

export function evidenceProblems(evidence: OrganizationEvidenceRecord): string[] {
  const problems: string[] = [];
  if (!plainText(evidence.locator, 3, MAX_EVIDENCE_LOCATOR)) {
    problems.push('Describe where the evidence can be checked in a short plain-text locator.');
  } else if (containsContactDetails(evidence.locator)) {
    problems.push('Do not put contact details in an evidence locator.');
  }
  if (!isIsoDate(evidence.observedDate)) problems.push('Observed date must be YYYY-MM-DD.');
  if (!optionalIsoDate(evidence.reviewBy)) problems.push('Review date must be YYYY-MM-DD.');
  return problems;
}

/** Key-order-independent comparison, matching how Firestore compares maps. */
export function sameValue(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

function stableJson(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const toMillis = (value as { toMillis?: () => number }).toMillis;
  if (typeof toMillis === 'function') return `ts:${toMillis.call(value)}`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
}

/**
 * Changed top-level field names for an update audit. Values never enter the audit, and a create
 * audit records no field list.
 */
export function changedFields(before: Record<string, unknown> | null, after: Record<string, unknown>): string[] {
  if (before === null) return [];
  const ignored = new Set(['version', 'lastAuditId', 'updatedAt', 'createdAt']);
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => !ignored.has(key))
    .filter((key) => !sameValue(before[key], after[key]))
    .sort();
}
