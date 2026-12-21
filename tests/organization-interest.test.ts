import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canAccessOrganizationAdminPath,
  isOrganizationAdministratorOnlyPath,
  organizationAdminSurface,
} from '../src/lib/organization/operations/admin-access';
import {
  groupProfileHref,
  interestAvailability,
  interestGroupIdFromQuery,
  interestHref,
  interestNotices,
  lodgeDateBounds,
  publicGroupCurrent,
  publicGroupFor,
  publicGroupMatches,
} from '../src/lib/organization/operations/interest';
import {
  ORGANIZATION_COLLECTIONS,
  interestIdFor,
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

  it('is an administrator-only organization surface', () => {
    expect(organizationAdminSurface('/admin/organization/interest/')).toBe('interest');
    expect(isOrganizationAdministratorOnlyPath('/admin/organization/interest/')).toBe(true);
    const input = { pathname: '/admin/organization/interest/', grants: [grant], nowMs: NOW.getTime(), persistenceAvailable: true };
    expect(canAccessOrganizationAdminPath({ ...input, role: 'administrator' })).toBe(true);
    expect(canAccessOrganizationAdminPath({ ...input, role: 'member' })).toBe(false);
    expect(canAccessOrganizationAdminPath({ ...input, role: 'volunteer-organizer' })).toBe(false);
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
