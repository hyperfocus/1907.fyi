import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { organizationPersistenceAvailable, permissionsFor, siteRoles } from '../src/lib/access';
import { standingCommitteeIds } from '../src/lib/organization/types';
import {
  applyReviewStamps,
  assignmentEndedMutableFields,
  assignmentIdentityFields,
  assignmentProblems,
  assignmentPublicationFields,
  assignmentSelectionAllowed,
  assignmentTransitionAllowed,
  assignmentUpdateProblems,
  assignmentVerificationFields,
  changedFields,
  defaultSeatLimit,
  evidenceProblems,
  evidenceSupports,
  groupProblems,
  groupPublicationFields,
  groupSelectionAllowed,
  groupVerificationFields,
  lodgeVerificationFields,
  lossPreventionSelectionMet,
  positionProblems,
  positionRetirementProblems,
  recognitionTransitionAllowed,
  seatLimitAllowed,
  trusteeModelChangeAllowed,
  trusteeRequirementMet,
  vacancyTransitionAllowed,
  vacancyVerificationFields,
  verificationCarried,
} from '../src/lib/organization/operations/lifecycle';
import {
  administratorOnlyActions,
  grantCapabilityProblems,
  organizationActionAllowed,
} from '../src/lib/organization/operations/permissions';
import {
  DEFAULT_GRANT_DAYS,
  MAX_GRANT_DAYS,
  assignmentEndReasons,
  auditReasonCodes,
  evidenceTargetTypes,
  grantCapabilities,
  groupPositionId,
  officePositionId,
  recognitionStates,
  seatIdFor,
  type OrganizationAssignmentRecord,
  type OrganizationEvidenceRecord,
  type OrganizationGroupRecord,
  type OrganizationPositionRecord,
} from '../src/lib/organization/operations/types';

const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

function group(overrides: Partial<OrganizationGroupRecord> = {}): OrganizationGroupRecord {
  return {
    groupId: 'activities',
    classification: 'standing-committee',
    name: null,
    localSummary: null,
    recognition: 'established-by-general-laws',
    operatingStatus: 'active',
    recruitment: { status: 'not-configured', modes: [], opensOn: null, closesOn: null },
    verificationStatus: 'unverified',
    verifiedDate: null,
    verifiedVersion: null,
    reviewBy: null,
    evidenceId: null,
    publication: 'private',
    approvedVersion: null,
    version: 1,
    lastAuditId: 'oa_000001',
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

function position(overrides: Partial<OrganizationPositionRecord> = {}): OrganizationPositionRecord {
  return {
    positionId: 'activities--chair',
    scope: 'group',
    roleKey: 'chair',
    groupId: 'activities',
    capacity: 'single',
    maxHolders: 1,
    currentHolders: 0,
    openVacancies: 0,
    lastSeatChangeId: null,
    lastSeatChange: null,
    trusteeModel: null,
    trusteeDependent: false,
    selectionMethod: 'appointed-by-president',
    termRule: 'one-year',
    status: 'active',
    reviewBy: null,
    version: 1,
    lastAuditId: 'oa_000001',
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

function assignment(overrides: Partial<OrganizationAssignmentRecord> = {}): OrganizationAssignmentRecord {
  return {
    positionId: 'activities--chair',
    groupId: 'activities',
    seatId: 'activities--chair',
    personRef: 'p_AAAAAAAAAA',
    holderName: 'Synthetic Holder',
    accountUid: null,
    trusteeDependent: false,
    selectionMethod: 'appointed-by-president',
    decisionDate: '2026-11-05',
    effectiveFrom: '2026-11-05',
    effectiveTo: null,
    expectedEndDate: null,
    status: 'proposed',
    endReason: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    verifiedVersion: null,
    reviewBy: null,
    evidenceId: null,
    publication: 'private',
    approvedVersion: null,
    supersedesId: null,
    version: 1,
    lastAuditId: 'oa_000001',
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

function evidence(overrides: Partial<OrganizationEvidenceRecord> = {}): OrganizationEvidenceRecord {
  return {
    groupId: 'activities',
    targetType: 'assignment',
    targetId: 'as_0000000001',
    kind: 'lodge-minutes-reference',
    locator: 'Board minutes binder, November 2026',
    observedDate: '2026-11-05',
    reviewBy: null,
    supersedesEvidenceId: null,
    version: 1,
    lastAuditId: 'oa_000001',
    createdAt: null,
    ...overrides,
  };
}

/** The quoted strings inside the first `[...]` after `marker` in firestore.rules. */
function rulesList(marker: string): string[] {
  const start = rules.indexOf(marker);
  expect(start, marker).toBeGreaterThan(-1);
  const open = rules.indexOf('[', start);
  const close = rules.indexOf(']', open);
  return [...rules.slice(open, close).matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '');
}

describe('organization operations: lifecycle', () => {
  it('moves recognition only through review, and never back from an ending', () => {
    expect(recognitionTransitionAllowed('proposed', 'under-review')).toBe(true);
    expect(recognitionTransitionAllowed('under-review', 'recognized')).toBe(true);
    expect(recognitionTransitionAllowed('proposed', 'recognized')).toBe(false);
    expect(recognitionTransitionAllowed('not-sought', 'recognized')).toBe(false);
    expect(recognitionTransitionAllowed('recognized', 'proposed')).toBe(false);
    expect(recognitionTransitionAllowed('ended', 'recognized')).toBe(false);
    expect(recognitionTransitionAllowed('established-by-general-laws', 'ended')).toBe(false);
  });

  it('keeps ended and voided assignments and closed vacancies terminal', () => {
    expect(assignmentTransitionAllowed('proposed', 'current')).toBe(true);
    expect(assignmentTransitionAllowed('current', 'ended')).toBe(true);
    expect(assignmentTransitionAllowed('ended', 'current')).toBe(false);
    expect(assignmentTransitionAllowed('voided', 'proposed')).toBe(false);
    expect(assignmentTransitionAllowed('proposed', 'ended')).toBe(false);
    expect(vacancyTransitionAllowed('recorded', 'open')).toBe(true);
    expect(vacancyTransitionAllowed('closed', 'open')).toBe(false);
    expect(vacancyTransitionAllowed('withdrawn', 'recorded')).toBe(false);
  });

  it('keeps standing committees fixed to the reviewed definitions', () => {
    expect(groupProblems(group(), 'activities')).toEqual([]);
    expect(groupProblems(group({ groupId: 'fellowship' }), 'fellowship')).not.toEqual([]);
    expect(groupProblems(group({ name: 'Activities Committee' }), 'activities')).not.toEqual([]);
    expect(groupProblems(group({ operatingStatus: 'archived' }), 'activities')).not.toEqual([]);
    expect(groupProblems(group({ recognition: 'proposed' }), 'activities')).not.toEqual([]);
  });

  it('requires recognition before a local committee operates, but not for a member initiative', () => {
    const local = group({ groupId: 'local-technology', classification: 'local-committee', name: 'Technology', recognition: 'proposed' });
    expect(groupProblems({ ...local, operatingStatus: 'inactive' }, 'local-technology')).toEqual([]);
    expect(groupProblems({ ...local, operatingStatus: 'active' }, 'local-technology')).not.toEqual([]);
    const initiative = { ...local, classification: 'member-initiative' as const, recognition: 'not-sought' as const, operatingStatus: 'active' as const };
    expect(groupProblems(initiative, 'local-technology')).toEqual([]);
    expect(groupProblems({ ...initiative, recognition: 'declined' }, 'local-technology')).toEqual([]);
    expect(groupProblems({ ...local, groupId: 'technology' }, 'technology')).not.toEqual([]);
  });

  it('keeps recruitment, verification and publication separate but consistent', () => {
    expect(groupProblems(group({ recruitment: { status: 'open', modes: ['serve'], opensOn: null, closesOn: null } }), 'activities')).toEqual([]);
    expect(groupProblems(group({ publication: 'approved', approvedVersion: 1 }), 'activities')).not.toEqual([]);
    expect(groupProblems(group({ verificationStatus: 'verified', verifiedDate: '2026-12-01', verifiedVersion: 1 }), 'activities')).not.toEqual([]);
    expect(
      groupProblems(group({ groupId: 'loss-prevention', recruitment: { status: 'open', modes: ['chair'], opensOn: null, closesOn: null } }), 'loss-prevention'),
    ).not.toEqual([]);
    expect(groupProblems(group({ localSummary: 'Email chair@example.com' }), 'activities')).not.toEqual([]);
  });

  it('follows the General Laws for office selection and Trustee seats', () => {
    const president = position({ positionId: officePositionId('president'), scope: 'board', roleKey: 'president', groupId: null, selectionMethod: 'elected' });
    expect(positionProblems(president, 'office--president')).toEqual([]);
    expect(positionProblems({ ...president, selectionMethod: 'appointed-by-president' }, 'office--president')).not.toEqual([]);
    const trustee = position({
      positionId: 'office--trustee-1', scope: 'board', roleKey: 'trustee-1', groupId: null,
      selectionMethod: 'elected', trusteeModel: 'three-trustees', trusteeDependent: true,
    });
    expect(positionProblems(trustee, 'office--trustee-1')).toEqual([]);
    expect(positionProblems({ ...trustee, trusteeModel: 'one-trustee' }, 'office--trustee-1')).not.toEqual([]);
    const lpChair = position({
      positionId: groupPositionId('loss-prevention', 'chair'), groupId: 'loss-prevention', trusteeDependent: true, selectionMethod: 'by-virtue-of-office',
    });
    const standing = { classification: 'standing-committee' as const };
    expect(positionProblems(lpChair, 'loss-prevention--chair', standing)).toEqual([]);
    expect(positionProblems({ ...lpChair, selectionMethod: 'appointed-by-president' }, 'loss-prevention--chair', standing)).not.toEqual([]);
  });

  it('enforces structural selection methods for group roles', () => {
    expect(groupSelectionAllowed('activities', 'chair', 'standing-committee', 'appointed-by-president')).toBe(true);
    expect(groupSelectionAllowed('activities', 'chair', 'standing-committee', 'other-documented')).toBe(false);
    expect(groupSelectionAllowed('loss-prevention', 'chair', 'standing-committee', 'by-virtue-of-office')).toBe(true);
    expect(groupSelectionAllowed('loss-prevention', 'chair', 'standing-committee', 'appointed-by-president')).toBe(false);
    expect(groupSelectionAllowed('financial-review', 'member', 'standing-committee', 'appointed-by-president')).toBe(true);
    expect(groupSelectionAllowed('financial-review', 'member', 'standing-committee', 'other-documented')).toBe(false);
    expect(groupSelectionAllowed('application-review', 'member', 'standing-committee', 'appointed-by-president')).toBe(true);
    expect(groupSelectionAllowed('application-review', 'member', 'standing-committee', 'other-documented')).toBe(false);
    expect(groupSelectionAllowed('application-review', 'member', 'standing-committee', 'by-virtue-of-office')).toBe(false);
    expect(groupSelectionAllowed('local-helpers', 'coordinator', 'member-initiative', 'member-led')).toBe(true);
    expect(groupSelectionAllowed('local-helpers', 'coordinator', 'member-initiative', 'appointed-by-president')).toBe(false);
    expect(groupSelectionAllowed('local-technology', 'chair', 'local-committee', 'member-led')).toBe(false);
  });

  it('lets a documented selection replace a position’s method only where the General Laws prescribe none', () => {
    const chair = position();
    const member = position({ positionId: 'activities--member', roleKey: 'member', capacity: 'multiple', maxHolders: null });
    const frMember = position({ positionId: 'financial-review--member', groupId: 'financial-review', roleKey: 'member', capacity: 'multiple' });
    const office = position({ positionId: 'office--sergeant-at-arms', scope: 'appointed-office', roleKey: 'sergeant-at-arms', groupId: null });
    const initiative = position({ positionId: 'local-helpers--coordinator', groupId: 'local-helpers', roleKey: 'coordinator', selectionMethod: 'member-led' });
    const localChair = position({ positionId: 'local-technology--chair', groupId: 'local-technology' });
    expect(assignmentSelectionAllowed(chair, 'appointed-by-president')).toBe(true);
    expect(assignmentSelectionAllowed(chair, 'other-documented')).toBe(false);
    expect(assignmentSelectionAllowed(chair, 'elected')).toBe(false);
    expect(assignmentSelectionAllowed(frMember, 'other-documented')).toBe(false);
    const arMember = position({ positionId: 'application-review--member', groupId: 'application-review', roleKey: 'member', capacity: 'multiple', maxHolders: null });
    expect(assignmentSelectionAllowed(arMember, 'appointed-by-president')).toBe(true);
    expect(assignmentSelectionAllowed(arMember, 'other-documented')).toBe(false);
    expect(assignmentSelectionAllowed(arMember, 'by-virtue-of-office')).toBe(false);
    expect(assignmentSelectionAllowed(office, 'other-documented')).toBe(false);
    expect(assignmentSelectionAllowed(member, 'other-documented')).toBe(true);
    expect(assignmentSelectionAllowed(initiative, 'other-documented')).toBe(true);
    expect(assignmentSelectionAllowed(localChair, 'other-documented')).toBe(true);
  });

  it('requires the President’s appointment for Loss Prevention members under one Trustee only (§40.3)', () => {
    const lpMember = position({ positionId: 'loss-prevention--member', groupId: 'loss-prevention', roleKey: 'member', capacity: 'multiple', maxHolders: 2, trusteeDependent: true });
    expect(assignmentSelectionAllowed(lpMember, 'other-documented')).toBe(true);
    expect(assignmentSelectionAllowed(lpMember, 'appointed-by-president')).toBe(true);
    expect(assignmentSelectionAllowed(lpMember, 'elected')).toBe(false);
    const documented = { positionId: 'loss-prevention--member', selectionMethod: 'other-documented' as const };
    const appointed = { positionId: 'loss-prevention--member', selectionMethod: 'appointed-by-president' as const };
    expect(lossPreventionSelectionMet(documented, { trusteeModel: 'one-trustee' })).toBe(false);
    expect(lossPreventionSelectionMet(appointed, { trusteeModel: 'one-trustee' })).toBe(true);
    expect(lossPreventionSelectionMet(documented, { trusteeModel: 'three-trustees' })).toBe(true);
    expect(lossPreventionSelectionMet({ positionId: 'activities--member', selectionMethod: 'other-documented' }, { trusteeModel: 'one-trustee' })).toBe(true);
  });

  it('fixes the General Laws seat limits and blocks retirement while seats are in use', () => {
    expect(seatLimitAllowed('activities--chair', 'single', 1)).toBe(true);
    expect(seatLimitAllowed('activities--chair', 'single', 2)).toBe(false);
    expect(seatLimitAllowed('financial-review--member', 'multiple', 1)).toBe(true);
    expect(seatLimitAllowed('financial-review--member', 'multiple', 2)).toBe(false);
    expect(seatLimitAllowed('loss-prevention--member', 'multiple', 2)).toBe(true);
    expect(seatLimitAllowed('loss-prevention--member', 'multiple', null)).toBe(false);
    expect(seatLimitAllowed('activities--member', 'multiple', null)).toBe(true);
    expect(seatLimitAllowed('activities--member', 'multiple', 100)).toBe(false);
    expect(defaultSeatLimit('loss-prevention--member', 'multiple')).toBe(2);
    expect(defaultSeatLimit('activities--member', 'multiple')).toBeNull();
    expect(positionRetirementProblems({ currentHolders: 0, openVacancies: 0 })).toEqual([]);
    expect(positionRetirementProblems({ currentHolders: 2, openVacancies: 0 })).not.toEqual([]);
    expect(positionRetirementProblems({ currentHolders: 0, openVacancies: 1 })).not.toEqual([]);
    expect(positionProblems(position({ capacity: 'multiple', roleKey: 'member', positionId: 'activities--member', maxHolders: 1, currentHolders: 2 }), 'activities--member')).not.toEqual([]);
  });

  it('treats an unknown or mismatched Trustee structure as blocking', () => {
    const dependent = { trusteeDependent: true, trusteeModel: 'three-trustees' as const };
    expect(trusteeRequirementMet(dependent, null)).toBe(false);
    expect(trusteeRequirementMet(dependent, { trusteeModel: 'unknown', verificationStatus: 'verified' })).toBe(false);
    expect(trusteeRequirementMet(dependent, { trusteeModel: 'three-trustees', verificationStatus: 'needs-review' })).toBe(false);
    expect(trusteeRequirementMet(dependent, { trusteeModel: 'one-trustee', verificationStatus: 'verified' })).toBe(false);
    expect(trusteeRequirementMet(dependent, { trusteeModel: 'three-trustees', verificationStatus: 'verified' })).toBe(true);
    expect(trusteeRequirementMet({ trusteeDependent: true, trusteeModel: null }, { trusteeModel: 'one-trustee', verificationStatus: 'verified' })).toBe(true);
    expect(trusteeRequirementMet({ trusteeDependent: false, trusteeModel: null }, null)).toBe(true);
    expect(trusteeModelChangeAllowed({ trusteeModel: 'three-trustees', activeDependentAssignments: 1 }, 'one-trustee')).toBe(false);
    expect(trusteeModelChangeAllowed({ trusteeModel: 'three-trustees', activeDependentAssignments: 0 }, 'one-trustee')).toBe(true);
  });

  it('validates assignments against seat capacity, selection method, privacy and verification', () => {
    const seat = position();
    expect(assignmentProblems(assignment(), seat)).toEqual([]);
    expect(assignmentProblems(assignment({ holderName: 'name@example.com' }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ personRef: 'member-12345' }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ status: 'current' }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ publication: 'approved', approvedVersion: 1 }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ status: 'voided', endReason: 'not-confirmed', publication: 'approved' }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ selectionMethod: 'elected' }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ selectionMethod: 'other-documented' }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ accountUid: 'some-uid' as never }), seat)).not.toEqual([]);
    const member = position({ positionId: 'activities--member', roleKey: 'member', capacity: 'multiple', maxHolders: null });
    expect(seatIdFor(member.positionId, 'multiple', 'p_AAAAAAAAAA')).toBe('activities--member__p_AAAAAAAAAA');
    expect(assignmentProblems(assignment({ positionId: 'activities--member', seatId: 'activities--member' }), member)).not.toEqual([]);
  });

  it('keeps an ended term historical', () => {
    const ended = assignment({
      status: 'ended', verificationStatus: 'verified', verifiedDate: '2026-11-06', verifiedVersion: 2, evidenceId: 'ev_000001',
      effectiveTo: '2027-04-30', endReason: 'term-completed', publication: 'approved', approvedVersion: 3,
    });
    expect(assignmentUpdateProblems(ended, { ...ended, publication: 'withdrawn', approvedVersion: null })).toEqual([]);
    expect(assignmentUpdateProblems(ended, { ...ended, holderName: 'Rewritten' })).not.toEqual([]);
    expect(assignmentUpdateProblems(ended, { ...ended, status: 'current', effectiveTo: null, endReason: null })).not.toEqual([]);
  });

  it('records field names only, independent of map key order', () => {
    const before = { recruitment: { status: 'open', modes: ['serve'] }, localSummary: 'A' };
    const after = { recruitment: { modes: ['serve'], status: 'open' }, localSummary: 'B' };
    expect(changedFields(before, after)).toEqual(['localSummary']);
    expect(changedFields(null, after)).toEqual([]);
  });
});

describe('organization operations: evidence and review stamps', () => {
  const fields = { verification: groupVerificationFields, publication: groupPublicationFields };
  const approved = group({
    version: 3, verificationStatus: 'verified', verifiedDate: '2026-12-01', verifiedVersion: 2, evidenceId: 'ev_000001',
    publication: 'approved', approvedVersion: 3,
  });

  it('accepts evidence only for the same record and group, observed by the verified date', () => {
    const target = { targetType: 'assignment' as const, targetId: 'as_0000000001', groupId: 'activities', verifiedDate: '2026-11-06' };
    expect(evidenceSupports(evidence(), target)).toBe(true);
    expect(evidenceSupports(evidence({ targetId: 'as_0000000002' }), target)).toBe(false);
    expect(evidenceSupports(evidence({ groupId: 'membership' }), target)).toBe(false);
    expect(evidenceSupports(evidence({ targetType: 'group' }), target)).toBe(false);
    expect(evidenceSupports(evidence({ observedDate: '2026-11-07' }), target)).toBe(false);
    expect(evidenceProblems(evidence())).toEqual([]);
    expect(evidenceProblems(evidence({ targetType: 'settings', targetId: 'lodge', groupId: 'activities' }))).not.toEqual([]);
    expect(evidenceProblems(evidence({ targetType: 'group', targetId: 'membership' }))).not.toEqual([]);
    expect([...evidenceTargetTypes].sort()).toEqual(['assignment', 'group', 'settings', 'vacancy']);
  });

  it('lowers a verified record and withdraws approval when material content changes without a fresh review', () => {
    const next = applyReviewStamps<OrganizationGroupRecord>(approved, { ...approved, evidenceId: 'ev_000002' }, fields);
    expect(next).toMatchObject({ verificationStatus: 'needs-review', verifiedDate: null, verifiedVersion: null, publication: 'withdrawn', approvedVersion: null });
  });

  it('withdraws approval for published-only changes while verification carries', () => {
    const next = applyReviewStamps<OrganizationGroupRecord>(approved, { ...approved, recruitment: { status: 'open', modes: ['serve'], opensOn: null, closesOn: null } }, fields);
    expect(next).toMatchObject({ verificationStatus: 'verified', verifiedVersion: 2, publication: 'withdrawn', approvedVersion: null });
  });

  it('carries stamps through immaterial changes and stamps the new version on explicit review', () => {
    expect(applyReviewStamps<OrganizationGroupRecord>(approved, { ...approved, reviewBy: '2027-06-01' }, fields)).toMatchObject({ verifiedVersion: 2, approvedVersion: 3 });
    const reviewed = applyReviewStamps<OrganizationGroupRecord>(approved, { ...approved, localSummary: 'New text' }, fields, { verify: true, approve: true });
    expect(reviewed).toMatchObject({ verificationStatus: 'verified', verifiedVersion: 4, publication: 'approved', approvedVersion: 4 });
  });

  it('recognises a carried or fresh stamp the way the rules do', () => {
    const after: OrganizationGroupRecord = { ...approved, version: 4 };
    const changed: OrganizationGroupRecord = { ...after, localSummary: 'Changed' };
    expect(verificationCarried(approved, after, groupVerificationFields)).toBe(true);
    expect(verificationCarried(approved, changed, groupVerificationFields)).toBe(false);
    expect(verificationCarried(approved, { ...changed, verifiedVersion: 4 }, groupVerificationFields)).toBe(true);
  });
});

describe('organization operations: permissions', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  type Action = Parameters<typeof organizationActionAllowed>[0]['action'];
  const grant = {
    uid: 'u1',
    groupId: 'activities',
    status: 'active' as 'active' | 'revoked',
    expiresAt: new Date(now + 86_400_000),
    capabilities: ['read-group-config', 'manage-group-config'] as (typeof grantCapabilities)[number][],
  };
  const allowed = (action: Action, groupId: string | null, g = grant, operationsEnabled = true) =>
    organizationActionAllowed({ role: 'member', action, groupId, grant: g, nowMs: now, operationsEnabled });

  it('preserves existing site roles and adds no organization access to them', () => {
    expect(siteRoles).toEqual(['administrator', 'event-publisher', 'volunteer-organizer', 'member']);
    for (const role of ['member', 'volunteer-organizer', 'event-publisher'] as const) {
      expect(organizationActionAllowed({ role, action: 'read-group-config', groupId: 'activities', nowMs: now, operationsEnabled: true })).toBe(false);
      expect(permissionsFor(role).manageSite).toBe(false);
    }
    expect(organizationActionAllowed({ role: 'administrator', action: 'verify-record', groupId: null, nowMs: now, operationsEnabled: true })).toBe(true);
  });

  it('gives each capability exactly its own action, in one group, until expiry', () => {
    expect(allowed('read-group-config', 'activities')).toBe(true);
    expect(allowed('configure-group', 'activities')).toBe(true);
    expect(allowed('read-assignments', 'activities')).toBe(false);
    expect(allowed('read-evidence', 'activities')).toBe(false);
    expect(allowed('propose-assignment', 'activities')).toBe(false);
    expect(allowed('read-group-config', 'membership')).toBe(false);
    expect(allowed('read-group-config', null)).toBe(false);
    expect(allowed('read-group-config', 'activities', { ...grant, expiresAt: new Date(now - 1) })).toBe(false);
    expect(allowed('read-group-config', 'activities', { ...grant, status: 'revoked' })).toBe(false);
  });

  it('keeps audits, vacancies and lodge decisions with administrators even for a full grant', () => {
    const full = { ...grant, capabilities: [...grantCapabilities] };
    for (const action of administratorOnlyActions) expect(allowed(action, 'activities', full)).toBe(false);
    expect(administratorOnlyActions).toContain('read-audits');
    expect(administratorOnlyActions).toContain('read-vacancies');
  });

  it('stops every write and every delegated read when operations are off; administrators keep reads', () => {
    const full = { ...grant, capabilities: [...grantCapabilities] };
    expect(allowed('read-group-config', 'activities', full, false)).toBe(false);
    expect(allowed('configure-group', 'activities', full, false)).toBe(false);
    const admin = (action: Action) =>
      organizationActionAllowed({ role: 'administrator', action, groupId: 'activities', nowMs: now, operationsEnabled: false });
    expect(admin('read-assignments')).toBe(true);
    expect(admin('read-audits')).toBe(true);
    expect(admin('configure-group')).toBe(false);
    expect(admin('activate-assignment')).toBe(false);
  });

  it('requires each write capability to carry its read capability', () => {
    expect(grantCapabilityProblems(['read-group-config', 'manage-group-config'])).toEqual([]);
    expect(grantCapabilityProblems(['manage-group-config'])).not.toEqual([]);
    expect(grantCapabilityProblems(['propose-assignments'])).not.toEqual([]);
    expect(grantCapabilityProblems(['record-evidence'])).not.toEqual([]);
    expect(grantCapabilityProblems([])).not.toEqual([]);
    expect(grantCapabilityProblems(['read-audits'])).not.toEqual([]);
    expect(grantCapabilityProblems(['read-evidence', 'read-evidence'])).not.toEqual([]);
    expect(DEFAULT_GRANT_DAYS).toBe(365);
    expect(MAX_GRANT_DAYS).toBe(400);
  });

  it('is off by default in builds', () => {
    expect(organizationPersistenceAvailable()).toBe(false);
  });
});

describe('organization operations: rules parity', () => {
  it('uses the same standing committee ids as the reviewed profiles', () => {
    expect(rulesList('function standingCommitteeId(id)').sort()).toEqual([...standingCommitteeIds].sort());
  });

  it('uses the same recognition states, end reasons, reason codes and capabilities', () => {
    expect(rulesList('data.recognition in [').sort()).toEqual([...recognitionStates].sort());
    expect(rulesList('data.endReason in [').sort()).toEqual([...assignmentEndReasons].sort());
    expect(rulesList('data.reasonCode in [').sort()).toEqual([...auditReasonCodes].sort());
    expect(rulesList('caps.hasOnly(').sort()).toEqual([...grantCapabilities].sort());
    expect(rulesList("data.targetType in ['settings'").sort()).toEqual([...evidenceTargetTypes].sort());
    expect(rules).toContain("duration.value(400, 'd')");
  });

  it('uses the same material fields for verification and publication stamps', () => {
    expect(rulesList('function lodgeVerificationFields()')).toEqual([...lodgeVerificationFields]);
    expect(rulesList('function groupVerificationFields()')).toEqual([...groupVerificationFields]);
    expect(rulesList('function groupPublicationFields()')).toEqual([...groupPublicationFields]);
    expect(rulesList('function assignmentVerificationFields()')).toEqual([...assignmentVerificationFields]);
    expect(rulesList('function assignmentPublicationFields()')).toEqual([...assignmentPublicationFields]);
    expect(rulesList('function vacancyVerificationFields()')).toEqual([...vacancyVerificationFields]);
  });

  it('uses the same identity and ended-term fields', () => {
    expect(rulesList('function assignmentIdentityFields()')).toEqual([...assignmentIdentityFields]);
    const ended = rulesList("from == 'ended' && to == 'ended' && changed.hasOnly(")
      .filter((field) => !['version', 'lastAuditId', 'updatedAt'].includes(field));
    expect(ended.sort()).toEqual([...assignmentEndedMutableFields].sort());
  });

  it('denies every organization path by default and refuses deletes', () => {
    for (const path of [
      'organizationSettings', 'organizationGroups', 'organizationPositions', 'organizationAssignments', 'organizationSeats',
      'organizationVacancies', 'organizationEvidence', 'organizationGrants', 'organizationAudits',
    ]) {
      const block = rules.slice(rules.indexOf(`match /${path}/`));
      const end = block.search(/\r?\n {4}\}\r?\n/);
      expect(block.slice(0, end), path).toMatch(/allow (update, )?delete: if false;/);
      expect(block.slice(0, end), path).not.toMatch(/allow (read|get|list)[^;]*: if true/);
    }
    expect(rules).toContain('exists(orgControlPath()) && get(orgControlPath()).data.enabled == true');
    expect(rules).toMatch(/allow get, list: if isAdministrator\(\);\s+allow create: if orgOperationsEnabled\(\)\s+&& \(isAdministrator\(\) \|\| orgGrantUsable/);
  });
});

describe('organization operations: indexes', () => {
  const indexes = JSON.parse(readFileSync(resolve(process.cwd(), 'firestore.indexes.json'), 'utf8')) as {
    indexes: { collectionGroup: string; fields: { fieldPath: string; order?: string }[] }[];
    fieldOverrides: { collectionGroup: string; fieldPath: string; indexes: unknown[] }[];
  };
  const has = (collectionGroup: string, fields: string[]) =>
    indexes.indexes.some(
      (index) => index.collectionGroup === collectionGroup && index.fields.map((field) => `${field.fieldPath}:${field.order}`).join() === fields.join(),
    );

  it('covers the adapter queries', () => {
    expect(has('organizationAssignments', ['groupId:ASCENDING', 'status:ASCENDING', 'effectiveFrom:DESCENDING'])).toBe(true);
    expect(has('organizationAssignments', ['positionId:ASCENDING', 'effectiveFrom:DESCENDING'])).toBe(true);
    expect(has('organizationAssignments', ['personRef:ASCENDING', 'effectiveFrom:DESCENDING'])).toBe(true);
    expect(has('organizationEvidence', ['groupId:ASCENDING', 'targetType:ASCENDING', 'targetId:ASCENDING', 'observedDate:DESCENDING'])).toBe(true);
    expect(has('organizationAudits', ['groupId:ASCENDING', 'at:DESCENDING'])).toBe(true);
    expect(has('organizationAudits', ['targetType:ASCENDING', 'targetId:ASCENDING', 'at:DESCENDING'])).toBe(true);
    expect(has('organizationInterests', [
      'groupId:ASCENDING', 'status:ASCENDING', 'coordinatorSharing:ASCENDING', 'submittedAt:DESCENDING',
    ])).toBe(true);
    const coordinatorGrants = indexes.indexes.find(
      (index) => index.collectionGroup === 'organizationGrants' && index.fields.map((field) => field.fieldPath).join() === 'groupId,capabilities,uid',
    ) as { fields: { arrayConfig?: string }[] } | undefined;
    expect(coordinatorGrants?.fields[1]?.arrayConfig).toBe('CONTAINS');
  });

  it('exempts private free text from indexing', () => {
    for (const [collectionGroup, fieldPath] of [
      ['organizationAssignments', 'holderName'],
      ['organizationEvidence', 'locator'],
      ['organizationGroups', 'localSummary'],
    ]) {
      const override = indexes.fieldOverrides.find((item) => item.collectionGroup === collectionGroup && item.fieldPath === fieldPath);
      expect(override?.indexes, `${collectionGroup}.${fieldPath}`).toEqual([]);
    }
  });
});
