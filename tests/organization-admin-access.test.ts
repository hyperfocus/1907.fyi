import { describe, expect, it } from 'vitest';
import {
  canAccessOrganizationAdminPath,
  configReadableGroupIds,
  hasAnyOrganizationGrant,
  isOrganizationAdminPath,
  isOrganizationAdministratorOnlyPath,
  organizationAdminSurface,
} from '../src/lib/organization/operations/admin-access';
import { localDirectoryRows, standingDirectoryRows } from '../src/lib/organization/operations/directory';
import type { OrganizationGrantRecord, OrganizationGroupRecord } from '../src/lib/organization/operations/types';
import { Timestamp } from 'firebase/firestore';

function grant(
  groupId: string,
  capabilities: OrganizationGrantRecord['capabilities'],
  overrides: Partial<OrganizationGrantRecord> = {},
): OrganizationGrantRecord {
  return {
    uid: 'member-1',
    groupId,
    capabilities,
    status: 'active',
    expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
    revokedAt: null,
    version: 1,
    lastAuditId: 'oa_test',
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

describe('organization admin access', () => {
  it('recognizes organization admin paths and administrator-only settings', () => {
    expect(isOrganizationAdminPath('/admin/organization')).toBe(true);
    expect(isOrganizationAdminPath('/admin/calendar/')).toBe(false);
    expect(organizationAdminSurface('/admin/organization/groups/')).toBe('groups');
    expect(organizationAdminSurface('/admin/organization/group/?id=activities')).toBe('group-detail');
    expect(isOrganizationAdministratorOnlyPath('/admin/organization/settings/')).toBe(true);
    expect(isOrganizationAdministratorOnlyPath('/admin/organization/groups/')).toBe(false);
  });

  it('lets administrators open organization paths even when persistence is off', () => {
    expect(
      canAccessOrganizationAdminPath({
        pathname: '/admin/organization/',
        role: 'administrator',
        grants: [],
        nowMs: Date.now(),
        persistenceAvailable: false,
      }),
    ).toBe(true);
  });

  it('requires an active read-group-config grant for non-administrators', () => {
    const now = Date.now();
    const grants = [grant('activities', ['read-group-config', 'manage-group-config'])];
    expect(
      canAccessOrganizationAdminPath({
        pathname: '/admin/organization/groups/',
        role: 'member',
        grants,
        nowMs: now,
        persistenceAvailable: true,
      }),
    ).toBe(true);
    expect(
      canAccessOrganizationAdminPath({
        pathname: '/admin/organization/settings/',
        role: 'member',
        grants,
        nowMs: now,
        persistenceAvailable: true,
      }),
    ).toBe(false);
    expect(
      canAccessOrganizationAdminPath({
        pathname: '/admin/organization/groups/',
        role: 'member',
        grants: [grant('activities', ['read-assignments'])],
        nowMs: now,
        persistenceAvailable: true,
      }),
    ).toBe(false);
    expect(
      canAccessOrganizationAdminPath({
        pathname: '/admin/organization/groups/',
        role: 'member',
        grants: [grant('activities', ['read-group-config'], { status: 'revoked' })],
        nowMs: now,
        persistenceAvailable: true,
      }),
    ).toBe(false);
    expect(hasAnyOrganizationGrant(grants, now, 'read-group-config')).toBe(true);
  });

  it('selects only active read-group-config grants for configuration probes and lists', () => {
    const now = Date.now();
    const mixed = [
      grant('local-community-volunteer', ['read-evidence']),
      grant('local-technology', ['read-group-config', 'manage-group-config']),
      grant('activities', ['read-group-config'], { status: 'revoked' }),
    ];
    expect(configReadableGroupIds(mixed, now)).toEqual(['local-technology']);
    expect(
      configReadableGroupIds(
        [grant('local-technology', ['read-group-config']), grant('local-community-volunteer', ['read-evidence'])],
        now,
      ),
    ).toEqual(['local-technology']);
    expect(configReadableGroupIds([grant('local-community-volunteer', ['read-evidence', 'record-evidence'])], now)).toEqual(
      [],
    );
  });
});

describe('organization directory merge', () => {
  it('shows all eleven standing definitions without overlays', () => {
    const labels = [
      { id: 'activities' as const, name: 'Activities' },
      { id: 'membership' as const, name: 'Membership' },
      { id: 'communications' as const, name: 'Communications' },
      { id: 'moose-charities' as const, name: 'Moose Charities' },
      { id: 'financial-review' as const, name: 'Financial Review' },
      { id: 'application-review' as const, name: 'Application Review' },
      { id: 'heart-of-the-community' as const, name: 'Heart of the Community' },
      { id: 'loss-prevention' as const, name: 'Loss Prevention' },
      { id: 'government-relations' as const, name: 'Government Relations' },
      { id: 'moose-legion' as const, name: 'Moose Legion' },
      { id: 'ritual' as const, name: 'Ritual' },
    ];
    const rows = standingDirectoryRows(labels, new Map(), null);
    expect(rows).toHaveLength(11);
    expect(rows.every((row) => !row.hasLocalConfiguration)).toBe(true);
    expect(rows.find((row) => row.groupId === 'activities')?.operatingStatus).toBe('unconfigured');
  });

  it('marks standing overlays and filters local rows by grant', () => {
    const overlay = {
      id: 'activities',
      groupId: 'activities',
      classification: 'standing-committee',
      name: null,
      localSummary: 'Local note',
      recognition: 'established-by-general-laws',
      operatingStatus: 'active',
      recruitment: { status: 'closed', modes: [], opensOn: null, closesOn: null },
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      reviewBy: null,
      publication: 'private',
      approvedVersion: null,
      version: 2,
      lastAuditId: 'oa_1',
      createdAt: null,
      updatedAt: null,
    } as OrganizationGroupRecord & { id: string };

    const standing = standingDirectoryRows(
      [{ id: 'activities', name: 'Activities' }],
      new Map([['activities', overlay]]),
      new Set(['activities']),
    );
    expect(standing).toHaveLength(1);
    expect(standing[0]?.hasLocalConfiguration).toBe(true);
    expect(standing[0]?.source).toBe('standing-overlay');

    const local = localDirectoryRows(
      [
        {
          ...overlay,
          id: 'local-technology',
          groupId: 'local-technology',
          classification: 'local-committee',
          name: 'Technology',
          recognition: 'proposed',
          operatingStatus: 'inactive',
        },
        {
          ...overlay,
          id: 'local-other',
          groupId: 'local-other',
          classification: 'member-initiative',
          name: 'Other',
          recognition: 'not-sought',
          operatingStatus: 'active',
        },
      ],
      new Set(['local-technology']),
    );
    expect(local).toHaveLength(1);
    expect(local[0]?.groupId).toBe('local-technology');
  });
});
