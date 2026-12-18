import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { organizationPersistenceAvailable, permissionsFor, siteRoles } from '../src/lib/access';
import { standingCommitteeIds } from '../src/lib/organization/types';
import {
  assignmentProblems,
  assignmentTransitionAllowed,
  assignmentUpdateProblems,
  changedFields,
  groupProblems,
  positionProblems,
  recognitionTransitionAllowed,
  trusteeModelChangeAllowed,
  trusteeRequirementMet,
  vacancyTransitionAllowed,
} from '../src/lib/organization/operations/lifecycle';
import { organizationActionAllowed } from '../src/lib/organization/operations/permissions';
import {
  assignmentEndReasons,
  auditReasonCodes,
  grantCapabilities,
  groupPositionId,
  officePositionId,
  recognitionStates,
  seatIdFor,
  type OrganizationAssignmentRecord,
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
    reviewBy: null,
    evidenceIds: [],
    publication: 'private',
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
    reviewBy: null,
    evidenceIds: [],
    publication: 'private',
    supersedesId: null,
    version: 1,
    lastAuditId: 'oa_000001',
    createdAt: null,
    updatedAt: null,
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
    expect(groupProblems(group({ publication: 'approved' }), 'activities')).not.toEqual([]);
    expect(groupProblems(group({ verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceIds: [] }), 'activities')).not.toEqual([]);
    expect(
      groupProblems(group({ groupId: 'loss-prevention', recruitment: { status: 'open', modes: ['chair'], opensOn: null, closesOn: null } }), 'loss-prevention'),
    ).not.toEqual([]);
    expect(groupProblems(group({ localSummary: 'Email chair@example.com' }), 'activities')).not.toEqual([]);
  });

  it('follows the General Laws for office selection and Trustee seats', () => {
    const president = position({
      positionId: officePositionId('president'),
      scope: 'board',
      roleKey: 'president',
      groupId: null,
      selectionMethod: 'elected',
    });
    expect(positionProblems(president, 'office--president')).toEqual([]);
    expect(positionProblems({ ...president, selectionMethod: 'appointed-by-president' }, 'office--president')).not.toEqual([]);
    const trustee = position({
      positionId: 'office--trustee-1',
      scope: 'board',
      roleKey: 'trustee-1',
      groupId: null,
      selectionMethod: 'elected',
      trusteeModel: 'three-trustees',
      trusteeDependent: true,
    });
    expect(positionProblems(trustee, 'office--trustee-1')).toEqual([]);
    expect(positionProblems({ ...trustee, trusteeModel: 'one-trustee' }, 'office--trustee-1')).not.toEqual([]);
    const lpChair = position({
      positionId: groupPositionId('loss-prevention', 'chair'),
      groupId: 'loss-prevention',
      trusteeDependent: true,
      selectionMethod: 'by-virtue-of-office',
    });
    expect(positionProblems(lpChair, 'loss-prevention--chair')).toEqual([]);
    expect(positionProblems({ ...lpChair, selectionMethod: 'appointed-by-president' }, 'loss-prevention--chair')).not.toEqual([]);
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

  it('validates assignments against seat capacity, privacy and verification', () => {
    const seat = position();
    expect(assignmentProblems(assignment(), seat)).toEqual([]);
    expect(assignmentProblems(assignment({ holderName: 'name@example.com' }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ personRef: 'member-12345' }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ status: 'current' }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ publication: 'approved' }), seat)).not.toEqual([]);
    expect(assignmentProblems(assignment({ status: 'voided', endReason: 'not-confirmed', publication: 'approved' }), seat)).not.toEqual([]);
    const member = position({ positionId: 'activities--member', roleKey: 'member', capacity: 'multiple' });
    expect(seatIdFor(member.positionId, 'multiple', 'p_AAAAAAAAAA')).toBe('activities--member__p_AAAAAAAAAA');
    expect(assignmentProblems(assignment({ positionId: 'activities--member', seatId: 'activities--member' }), member)).not.toEqual([]);
  });

  it('keeps an ended term historical', () => {
    const ended = assignment({
      status: 'ended',
      verificationStatus: 'verified',
      verifiedDate: '2026-11-06',
      evidenceIds: ['ev_000001'],
      effectiveTo: '2027-04-30',
      endReason: 'term-completed',
      publication: 'approved',
    });
    expect(assignmentUpdateProblems(ended, { ...ended, publication: 'withdrawn' })).toEqual([]);
    expect(assignmentUpdateProblems(ended, { ...ended, holderName: 'Rewritten' })).not.toEqual([]);
    expect(assignmentUpdateProblems(ended, { ...ended, status: 'current', effectiveTo: null, endReason: null })).not.toEqual([]);
    expect(assignmentUpdateProblems({ ...ended, publication: 'withdrawn' }, { ...ended, publication: 'approved' })).not.toEqual([]);
  });

  it('records field names only, independent of map key order', () => {
    const before = { recruitment: { status: 'open', modes: ['serve'] }, localSummary: 'A' };
    const after = { recruitment: { modes: ['serve'], status: 'open' }, localSummary: 'B' };
    expect(changedFields(before, after)).toEqual(['localSummary']);
    expect(changedFields(null, after)).toEqual([]);
  });
});

describe('organization operations: permissions', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const grant: {
    uid: string;
    groupId: string;
    status: 'active' | 'revoked';
    expiresAt: Date;
    capabilities: (typeof grantCapabilities)[number][];
  } = {
    uid: 'u1',
    groupId: 'activities',
    status: 'active',
    expiresAt: new Date(now + 86_400_000),
    capabilities: ['manage-group-config'],
  };

  it('preserves existing site roles and adds no organization access to them', () => {
    expect(siteRoles).toEqual(['administrator', 'event-publisher', 'volunteer-organizer', 'member']);
    for (const role of ['member', 'volunteer-organizer', 'event-publisher'] as const) {
      expect(organizationActionAllowed({ role, action: 'read-group', groupId: 'activities', nowMs: now })).toBe(false);
      expect(permissionsFor(role).manageSite).toBe(false);
    }
    expect(organizationActionAllowed({ role: 'administrator', action: 'verify-assignment', groupId: null, nowMs: now })).toBe(true);
  });

  it('scopes a grant to one group, its capabilities and its expiry', () => {
    const allowed = (action: Parameters<typeof organizationActionAllowed>[0]['action'], groupId: string | null, g = grant) =>
      organizationActionAllowed({ role: 'member', action, groupId, grant: g, nowMs: now });
    expect(allowed('read-group', 'activities')).toBe(true);
    expect(allowed('configure-group', 'activities')).toBe(true);
    expect(allowed('propose-assignment', 'activities')).toBe(false);
    expect(allowed('read-group', 'membership')).toBe(false);
    expect(allowed('read-group', null)).toBe(false);
    expect(allowed('read-group', 'activities', { ...grant, expiresAt: new Date(now - 1) })).toBe(false);
    expect(allowed('read-group', 'activities', { ...grant, status: 'revoked' })).toBe(false);
    for (const action of ['change-recognition', 'change-publication', 'verify-assignment', 'manage-grants', 'set-trustee-configuration'] as const) {
      expect(allowed(action, 'activities', { ...grant, capabilities: [...grantCapabilities] })).toBe(false);
    }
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
    expect(rulesList("data.recognition in [").sort()).toEqual([...recognitionStates].sort());
    expect(rulesList("data.endReason in [").sort()).toEqual([...assignmentEndReasons].sort());
    expect(rulesList("data.reasonCode in [").sort()).toEqual([...auditReasonCodes].sort());
    expect(rulesList("data.capabilities.hasOnly(").sort()).toEqual([...grantCapabilities].sort());
  });

  it('denies every organization path by default and refuses deletes', () => {
    for (const path of [
      'organizationSettings', 'organizationGroups', 'organizationPositions', 'organizationAssignments', 'organizationSeats',
      'organizationVacancies', 'organizationEvidence', 'organizationGrants', 'organizationAudits',
    ]) {
      const block = rules.slice(rules.indexOf(`match /${path}/`));
      const end = block.indexOf('\n    }\n');
      expect(block.slice(0, end), path).toMatch(/allow (update, )?delete: if false;/);
      expect(block.slice(0, end), path).not.toMatch(/allow (read|get|list)[^;]*: if true/);
    }
    expect(rules).toContain("exists(orgControlPath()) && get(orgControlPath()).data.enabled == true");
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
    expect(has('organizationAudits', ['groupId:ASCENDING', 'at:DESCENDING'])).toBe(true);
    expect(has('organizationAudits', ['targetType:ASCENDING', 'targetId:ASCENDING', 'at:DESCENDING'])).toBe(true);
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
