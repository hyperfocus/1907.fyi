import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canAccessOrganizationAdminPath,
  coordinatorReviewGroupIds,
  coordinatorReviewLapsed,
  isOrganizationAdministratorOnlyPath,
  organizationAdminSurface,
  organizationGrantNav,
  planCoordinatorGrant,
  planCoordinatorRemoval,
} from '../src/lib/organization/operations/admin-access';
import {
  groupProfileHref,
  interestAvailability,
  interestGroupIdFromQuery,
  interestHref,
  interestNotices,
  interestSharingLabel,
  interestSharingNote,
  interestSharingStatus,
  interestVisibilityNote,
  lodgeDateBounds,
  publicGroupCurrent,
  publicGroupFor,
  publicGroupMatches,
  sharedWithCoordinators,
} from '../src/lib/organization/operations/interest';
import { grantCapabilityLabels } from '../src/lib/organization/operations/labels';
import { grantCapabilityProblems } from '../src/lib/organization/operations/permissions';
import {
  ORGANIZATION_COLLECTIONS,
  interestIdFor,
  type GrantCapability,
  type OrganizationGrantRecord,
  type OrganizationGroupRecord,
} from '../src/lib/organization/operations/types';

const NOW = new Date('2026-12-20T15:00:00Z');

function group(overrides: Partial<OrganizationGroupRecord> = {}): OrganizationGroupRecord {
  return {
    groupId: 'communications',
    classification: 'standing-committee',
    name: null,
    localSummary: 'Meets monthly.',
    recognition: 'established-by-general-laws',
    operatingStatus: 'active',
    recruitment: { status: 'open', modes: ['serve', 'chair', 'help-occasionally'], opensOn: '2026-12-01', closesOn: '2027-01-31' },
    verificationStatus: 'verified',
    verifiedDate: '2026-12-01',
    verifiedVersion: 2,
    evidenceId: 'ev_1234567890',
    reviewBy: '2027-06-01',
    publication: 'approved',
    approvedVersion: 3,
    version: 3,
    lastAuditId: 'oa_1234567890',
    createdAt: null,
    updatedAt: null,
    ...overrides,
  } as OrganizationGroupRecord;
}

describe('lodge date bounds', () => {
  it('reads today at both Eastern offsets', () => {
    expect(lodgeDateBounds(new Date('2026-12-20T15:00:00Z'))).toEqual({ earliest: '2026-12-20', latest: '2026-12-20' });
    expect(lodgeDateBounds(new Date('2026-12-21T04:30:00Z'))).toEqual({ earliest: '2026-12-20', latest: '2026-12-21' });
    expect(lodgeDateBounds(new Date('2026-12-21T03:30:00Z'))).toEqual({ earliest: '2026-12-20', latest: '2026-12-20' });
  });
});

describe('public group display', () => {
  it('copies only approved fields and drops chair recruitment', () => {
    const display = publicGroupFor(group());
    expect(display).toEqual({
      groupId: 'communications',
      classification: 'standing-committee',
      name: null,
      localSummary: 'Meets monthly.',
      recognition: 'established-by-general-laws',
      operatingStatus: 'active',
      recruitment: { status: 'open', modes: ['serve', 'help-occasionally'], opensOn: '2026-12-01', closesOn: '2027-01-31' },
      approvedVersion: 3,
      visibleUntil: '2027-06-01',
    });
    expect(JSON.stringify(display)).not.toMatch(/evidence|audit|verified/i);
  });

  it.each([
    ['private', { publication: 'private', approvedVersion: null }],
    ['withdrawn', { publication: 'withdrawn', approvedVersion: null }],
    ['unverified', { verificationStatus: 'needs-review' }],
    ['without a review date', { reviewBy: null }],
    ['inactive', { operatingStatus: 'inactive' }],
    ['archived', { operatingStatus: 'archived' }],
  ] as const)('is withheld when the group is %s', (_label, overrides) => {
    expect(publicGroupFor(group(overrides as Partial<OrganizationGroupRecord>))).toBeNull();
  });

  it('shows local and special committees only when recognized; member initiatives are labeled', () => {
    const local = { groupId: 'local-kitchen', classification: 'local-committee', name: 'Kitchen Committee' } as const;
    expect(publicGroupFor(group({ ...local, recognition: 'under-review' }))).toBeNull();
    expect(publicGroupFor(group({ ...local, recognition: 'recognized' }))?.name).toBe('Kitchen Committee');
    expect(publicGroupFor(group({ groupId: 'local-walk', classification: 'member-initiative', name: 'Walking Club', recognition: 'not-sought' }))).not.toBeNull();
  });

  it('matches only when the approval and review date match', () => {
    const wanted = publicGroupFor(group())!;
    expect(publicGroupMatches(null, null)).toBe(true);
    expect(publicGroupMatches({ ...wanted }, wanted)).toBe(true);
    expect(publicGroupMatches({ ...wanted, approvedVersion: 2 }, wanted)).toBe(false);
    expect(publicGroupMatches({ ...wanted, visibleUntil: '2027-01-01' }, wanted)).toBe(false);
    expect(publicGroupMatches(wanted, null)).toBe(false);
    expect(publicGroupMatches(null, wanted)).toBe(false);
  });

  it('stops showing after the review date', () => {
    const display = publicGroupFor(group())!;
    expect(publicGroupCurrent(display, NOW)).toBe(true);
    expect(publicGroupCurrent({ visibleUntil: '2026-12-19' }, NOW)).toBe(false);
  });
});

describe('interest availability', () => {
  const at = (overrides: Partial<OrganizationGroupRecord>) => interestAvailability(publicGroupFor(group(overrides)), NOW);

  it('is open with the permitted modes, never chair', () => {
    expect(at({})).toEqual({ state: 'open', modes: ['serve', 'help-occasionally'] });
  });

  it.each([
    ['not-listed', { publication: 'private', approvedVersion: null }],
    ['closed', { recruitment: { status: 'closed', modes: ['serve'], opensOn: null, closesOn: null } }],
    ['paused', { recruitment: { status: 'paused', modes: ['serve'], opensOn: null, closesOn: null } }],
    ['not-configured', { recruitment: { status: 'not-configured', modes: [], opensOn: null, closesOn: null } }],
    ['not-yet-open', { recruitment: { status: 'open', modes: ['serve'], opensOn: '2026-12-21', closesOn: null } }],
    ['ended', { recruitment: { status: 'open', modes: ['serve'], opensOn: null, closesOn: '2026-12-19' } }],
    ['no-modes', { recruitment: { status: 'open', modes: ['chair'], opensOn: null, closesOn: null } }],
    ['review-due', { reviewBy: '2026-12-19' }],
  ] as const)('reports %s', (state, overrides) => {
    expect(at(overrides as Partial<OrganizationGroupRecord>).state).toBe(state);
  });

  it('reports a paused group', () => {
    const display = { ...publicGroupFor(group())!, operatingStatus: 'paused' as const };
    expect(interestAvailability(display, NOW).state).toBe('group-paused');
  });
});

describe('interest ids and links', () => {
  it('uses one deterministic id per account and group', () => {
    expect(interestIdFor('abc', 'local-kitchen')).toBe('abc__local-kitchen');
    expect(ORGANIZATION_COLLECTIONS.interests).toBe('organizationInterests');
    expect(ORGANIZATION_COLLECTIONS.publicGroups).toBe('organizationPublicGroups');
  });

  it('accepts only known group ids from the query string', () => {
    expect(interestGroupIdFromQuery('communications')).toBe('communications');
    expect(interestGroupIdFromQuery('local-kitchen')).toBe('local-kitchen');
    expect(interestGroupIdFromQuery('lodge-officers')).toBeNull();
    expect(interestGroupIdFromQuery('local-<b>')).toBeNull();
    expect(interestGroupIdFromQuery(null)).toBeNull();
    expect(interestHref('local-kitchen')).toBe('/get-involved/committees/interest/?group=local-kitchen');
    expect(groupProfileHref('communications')).toBe('/get-involved/committees/communications/');
    expect(groupProfileHref('local-kitchen')).toBe('/get-involved/committees/group/?id=local-kitchen');
  });

  it('states every required notice', () => {
    const text = interestNotices.join(' ');
    expect(text).toMatch(/not an official committee appointment/);
    expect(text).toMatch(/Moose membership/);
    expect(text).toMatch(/not a confirmed volunteer commitment/);
    expect(text).toMatch(/website permissions/);
  });
});

describe('interest review access', () => {
  const grant: OrganizationGrantRecord = {
    uid: 'u1',
    groupId: 'communications',
    capabilities: ['read-group-config', 'manage-group-config', 'read-assignments', 'read-evidence'],
    status: 'active',
    expiresAt: new Date(NOW.getTime() + 86_400_000),
    revokedAt: null,
    version: 1,
    lastAuditId: 'oa_1',
    createdAt: null,
    updatedAt: null,
  } as unknown as OrganizationGrantRecord;

  const coordinator = { ...grant, uid: 'u2', groupId: 'local-kitchen', capabilities: ['review-interest'] } as OrganizationGrantRecord;
  const path = (pathname: string, grants: OrganizationGrantRecord[], role: 'administrator' | 'member' | 'volunteer-organizer' = 'member') =>
    canAccessOrganizationAdminPath({ pathname, role, grants, nowMs: NOW.getTime(), persistenceAvailable: true });

  it('opens to administrators and coordinator review holders, not to configuration-only holders', () => {
    expect(organizationAdminSurface('/admin/organization/interest/')).toBe('interest');
    expect(isOrganizationAdministratorOnlyPath('/admin/organization/interest/')).toBe(false);
    expect(path('/admin/organization/interest/', [grant], 'administrator')).toBe(true);
    expect(path('/admin/organization/interest/', [grant])).toBe(false);
    expect(path('/admin/organization/interest/', [], 'volunteer-organizer')).toBe(false);
    expect(path('/admin/organization/interest/', [coordinator])).toBe(true);
    expect(path('/admin/organization/interest/', [coordinator], 'volunteer-organizer')).toBe(true);
  });

  it('gives a review-only coordinator the overview and queue but nothing else', () => {
    expect(path('/admin/organization/', [coordinator])).toBe(true);
    expect(path('/admin/organization/groups/', [coordinator])).toBe(false);
    expect(path('/admin/organization/group/', [coordinator])).toBe(false);
    expect(path('/admin/organization/settings/', [coordinator])).toBe(false);
    expect(isOrganizationAdministratorOnlyPath('/admin/organization/settings/')).toBe(true);
    expect(path('/admin/organization/groups/', [grant])).toBe(true);
    expect(path('/admin/organization/settings/', [grant, coordinator])).toBe(false);
  });

  it('fails closed for expired, revoked or build-disabled coordinator grants', () => {
    const expired = { ...coordinator, expiresAt: new Date(NOW.getTime() - 1) } as unknown as OrganizationGrantRecord;
    const revoked = { ...coordinator, status: 'revoked' } as OrganizationGrantRecord;
    expect(path('/admin/organization/interest/', [expired])).toBe(false);
    expect(path('/admin/organization/interest/', [revoked])).toBe(false);
    expect(path('/admin/organization/', [revoked])).toBe(false);
    expect(canAccessOrganizationAdminPath({
      pathname: '/admin/organization/interest/', role: 'member', grants: [coordinator], nowMs: NOW.getTime(), persistenceAvailable: false,
    })).toBe(false);
  });

  it('lists each actively reviewed group once and shows coordinators the matching navigation', () => {
    const second = { ...coordinator, groupId: 'communications' } as OrganizationGrantRecord;
    const expired = { ...coordinator, groupId: 'membership', expiresAt: new Date(NOW.getTime() - 1) } as unknown as OrganizationGrantRecord;
    expect(coordinatorReviewGroupIds([coordinator, second, expired, grant], NOW.getTime())).toEqual(['communications', 'local-kitchen']);
    expect(organizationGrantNav([coordinator], NOW.getTime()).map((item) => item.label)).toEqual(['Organization', 'Interest queue']);
    expect(organizationGrantNav([grant], NOW.getTime()).map((item) => item.label)).toEqual(['Organization', 'Groups']);
    expect(organizationGrantNav([expired], NOW.getTime())).toEqual([]);
  });
});

describe('coordinator grant planning', () => {
  const future = new Date(NOW.getTime() + 86_400_000);
  const past = new Date(NOW.getTime() - 1);
  const at = NOW.getTime();
  const g = (capabilities: GrantCapability[], status: 'active' | 'revoked' = 'active', expiresAt: Date = future) =>
    ({ capabilities, status, expiresAt }) as unknown as OrganizationGrantRecord;

  it('creates, adds, recognizes and renews without reviving unrelated capabilities', () => {
    expect(planCoordinatorGrant(null, at)).toEqual({ kind: 'create', capabilities: ['review-interest'] });
    expect(planCoordinatorGrant(g(['read-group-config']), at)).toEqual({ kind: 'add', capabilities: ['read-group-config', 'review-interest'] });
    expect(planCoordinatorGrant(g(['read-group-config', 'review-interest']), at)).toEqual({ kind: 'already' });
    expect(planCoordinatorGrant(g(['read-group-config', 'manage-group-config'], 'revoked'), at)).toEqual({ kind: 'renew', capabilities: ['review-interest'] });
    expect(planCoordinatorGrant(g(['review-interest', 'read-evidence'], 'active', past), at)).toEqual({ kind: 'renew', capabilities: ['review-interest'] });
  });

  it('removes only coordinator review and never edits an expired grant that holds more', () => {
    expect(planCoordinatorRemoval(g(['review-interest']), at)).toEqual({ kind: 'revoke' });
    expect(planCoordinatorRemoval(g(['review-interest'], 'active', past), at)).toEqual({ kind: 'revoke' });
    expect(planCoordinatorRemoval(g(['read-group-config', 'review-interest']), at)).toEqual({ kind: 'remove-capability', capabilities: ['read-group-config'] });
    expect(planCoordinatorRemoval(g(['read-group-config', 'review-interest'], 'active', past), at)).toEqual({ kind: 'inactive' });
    expect(planCoordinatorRemoval(g(['review-interest'], 'revoked'), at)).toEqual({ kind: 'inactive' });
    expect(planCoordinatorRemoval(g(['read-group-config']), at)).toEqual({ kind: 'inactive' });
    expect(coordinatorReviewLapsed(g(['review-interest'], 'revoked'), at)).toBe(true);
    expect(coordinatorReviewLapsed(g(['review-interest'], 'active', past), at)).toBe(true);
    expect(coordinatorReviewLapsed(g(['review-interest']), at)).toBe(false);
    expect(coordinatorReviewLapsed(g(['read-group-config'], 'revoked'), at)).toBe(false);
  });

  it('accepts coordinator review as a standalone capability with no prerequisite', () => {
    expect(grantCapabilityProblems(['review-interest'])).toEqual([]);
    expect(grantCapabilityProblems(['review-interest', 'review-interest'])).toEqual(['List each capability once.']);
    expect(grantCapabilityLabels['review-interest']).toMatch(/shared with coordinators/);
  });
});

describe('coordinator disclosure copy', () => {
  it('shares only submitted requests a member opted into', () => {
    expect(sharedWithCoordinators({ status: 'submitted', coordinatorSharing: true })).toBe(true);
    expect(sharedWithCoordinators({ status: 'submitted' })).toBe(false);
    expect(sharedWithCoordinators({ status: 'submitted', coordinatorSharing: false })).toBe(false);
    expect(sharedWithCoordinators({ status: 'withdrawn', coordinatorSharing: true })).toBe(false);
  });

  it('says who can see the request and never mentions telephone contact as shared', () => {
    expect(interestVisibilityNote).toMatch(/administrators/i);
    expect(interestVisibilityNote).toMatch(/coordinator/i);
    expect(interestSharingLabel).toMatch(/name and email/i);
    expect(interestSharingNote).toMatch(/not a lodge office/i);
    expect(`${interestVisibilityNote} ${interestSharingNote}`).not.toMatch(/phone number (is|will be) (shared|shown)/i);
    expect(interestSharingStatus(true)).toMatch(/Shared/);
    expect(interestSharingStatus(false)).toMatch(/Not shared/);
  });
});

describe('interest rules and service worker', () => {
  const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

  it('declares the interest and public display collections with no delete of interest', () => {
    const block = rules.slice(rules.indexOf('match /organizationInterests/{interestId}'));
    expect(block.slice(0, block.indexOf('\n    }\n'))).toMatch(/allow delete: if false;/);
    expect(rules).toMatch(/match \/organizationPublicGroups\/\{groupId\}/);
    expect(rules).not.toMatch(/hasOrgCapability\([^)]*\)[^\n]*\n[^\n]*organizationInterests/);
  });

  it('never caches account or admin pages', () => {
    const sw = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
    expect(sw).toMatch(/\/account\//);
    expect(sw).toMatch(/\/admin\//);
  });
});
