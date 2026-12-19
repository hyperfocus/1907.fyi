import { describe, expect, it } from 'vitest';
import { applyReviewStamps, groupVerificationFields, groupPublicationFields } from '../src/lib/organization/operations/lifecycle';
import { evidencePayloadMatches } from '../src/lib/firebase/organization';
import {
  createLatestRefreshQueue,
  deliberateReviewIntent,
  earliestGrantExpiryMs,
  grantAccessKey,
  organizationAccessKey,
} from '../src/scripts/admin-organization-shared';
import { evidenceSupports } from '../src/lib/organization/operations/lifecycle';
import type { OrganizationGrantRecord } from '../src/lib/organization/operations/types';
import { Timestamp } from 'firebase/firestore';

describe('B5a deliberate review intent', () => {
  it('does not re-stamp when an ordinary material edit keeps verified selected', () => {
    const intent = deliberateReviewIntent({
      nextVerification: 'verified',
      nextPublication: 'approved',
      beforeVerification: 'verified',
      beforePublication: 'approved',
      reverify: false,
      reapprove: false,
    });
    expect(intent.verify).toBeUndefined();
    expect(intent.approve).toBeUndefined();

    const before = {
      verificationStatus: 'verified' as const,
      verifiedDate: '2026-12-01',
      verifiedVersion: 2 as number | null,
      evidenceId: 'ev_existing',
      publication: 'approved' as const,
      approvedVersion: 3 as number | null,
      version: 3,
      localSummary: 'Before',
    };
    const after = applyReviewStamps(
      before,
      {
        verificationStatus: 'verified' as const,
        verifiedDate: '2026-12-01',
        verifiedVersion: null as number | null,
        evidenceId: 'ev_existing',
        publication: 'approved' as const,
        approvedVersion: null as number | null,
        localSummary: 'After material change',
      },
      { verification: groupVerificationFields, publication: groupPublicationFields },
      intent,
    );
    expect(after.verificationStatus).toBe('needs-review');
    expect(after.verifiedVersion).toBeNull();
    expect(after.publication).toBe('withdrawn');
    expect(after.approvedVersion).toBeNull();
  });

  it('stamps a new revision only when re-verify / re-approve is explicit', () => {
    const intent = deliberateReviewIntent({
      nextVerification: 'verified',
      nextPublication: 'approved',
      beforeVerification: 'verified',
      beforePublication: 'approved',
      reverify: true,
      reapprove: true,
    });
    expect(intent).toEqual({ verify: true, approve: true });

    const before = {
      verificationStatus: 'verified' as const,
      verifiedDate: '2026-12-01',
      verifiedVersion: 2 as number | null,
      evidenceId: 'ev_existing',
      publication: 'approved' as const,
      approvedVersion: 3 as number | null,
      version: 3,
      localSummary: 'Before',
    };
    const after = applyReviewStamps(
      before,
      {
        verificationStatus: 'verified' as const,
        verifiedDate: '2026-12-02',
        verifiedVersion: null as number | null,
        evidenceId: 'ev_new',
        publication: 'approved' as const,
        approvedVersion: null as number | null,
        localSummary: 'After material change',
      },
      { verification: groupVerificationFields, publication: groupPublicationFields },
      intent,
    );
    expect(after.verificationStatus).toBe('verified');
    expect(after.verifiedVersion).toBe(4);
    expect(after.publication).toBe('approved');
    expect(after.approvedVersion).toBe(4);
  });

  it('treats first verification as deliberate without a checkbox', () => {
    const intent = deliberateReviewIntent({
      nextVerification: 'verified',
      nextPublication: 'private',
      beforeVerification: 'unverified',
      beforePublication: 'private',
      reverify: false,
      reapprove: false,
    });
    expect(intent.verify).toBe(true);
    expect(intent.approve).toBeUndefined();
  });
});

describe('B5a evidence payload matching', () => {
  const base = {
    targetType: 'group' as const,
    targetId: 'activities',
    groupId: 'activities',
    kind: 'lodge-minutes-reference' as const,
    locator: 'Minutes reference A',
    observedDate: '2026-12-01',
    reviewBy: '2027-01-01',
    supersedesEvidenceId: null as string | null,
  };

  it('requires reviewBy and supersedesEvidenceId to match for idempotent retries', () => {
    expect(evidencePayloadMatches(base, base)).toBe(true);
    expect(evidencePayloadMatches(base, { ...base, reviewBy: null })).toBe(false);
    expect(evidencePayloadMatches(base, { ...base, supersedesEvidenceId: 'ev_old' })).toBe(false);
    expect(evidencePayloadMatches(base, { ...base, locator: 'Different' })).toBe(false);
  });
});

describe('B5a access fingerprints', () => {
  it('changes when grants expire or capabilities change for the same uid', () => {
    const base: OrganizationGrantRecord = {
      uid: 'member-1',
      groupId: 'local-technology',
      capabilities: ['read-group-config', 'manage-group-config'],
      status: 'active',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_1',
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    };
    const keyA = organizationAccessKey({
      uid: 'member-1',
      role: 'member',
      operationsEnabled: true,
      grants: [base],
    });
    const keyB = organizationAccessKey({
      uid: 'member-1',
      role: 'member',
      operationsEnabled: true,
      grants: [{ ...base, capabilities: ['read-group-config'], version: 2 }],
    });
    const keyC = organizationAccessKey({
      uid: 'member-1',
      role: 'member',
      operationsEnabled: false,
      grants: [base],
    });
    const keyD = organizationAccessKey({
      uid: 'member-1',
      role: 'member',
      operationsEnabled: true,
      grants: [{ ...base, status: 'revoked', version: 3 }],
    });
    expect(keyA).not.toBe(keyB);
    expect(keyA).not.toBe(keyC);
    expect(keyA).not.toBe(keyD);
    expect(grantAccessKey([base])).toContain('local-technology');
  });
});

describe('B5a latest-refresh queue', () => {
  it('keeps the newest refresh when work is already running', async () => {
    const queue = createLatestRefreshQueue();
    const order: number[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    queue.schedule(async () => {
      order.push(1);
      await firstGate;
      order.push(1.5);
    });
    queue.schedule(async () => {
      order.push(2);
    });
    queue.schedule(async () => {
      order.push(3);
    });

    releaseFirst();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual([1, 1.5, 3]);
  });
});

describe('B5a evidenceSupports date relationship', () => {
  it('rejects a verified date earlier than the evidence observed date', () => {
    expect(
      evidenceSupports(
        {
          targetType: 'group',
          targetId: 'activities',
          groupId: 'activities',
          observedDate: '2026-12-18',
        },
        {
          targetType: 'group',
          targetId: 'activities',
          groupId: 'activities',
          verifiedDate: '2026-12-01',
        },
      ),
    ).toBe(false);
    expect(
      evidenceSupports(
        {
          targetType: 'group',
          targetId: 'activities',
          groupId: 'activities',
          observedDate: '2026-12-01',
        },
        {
          targetType: 'group',
          targetId: 'activities',
          groupId: 'activities',
          verifiedDate: '2026-12-18',
        },
      ),
    ).toBe(true);
  });
});

describe('B5a earliest grant expiry', () => {
  it('returns the soonest active grant expiry', () => {
    const now = Date.now();
    const grants: OrganizationGrantRecord[] = [
      {
        uid: 'member-1',
        groupId: 'local-technology',
        capabilities: ['read-group-config'],
        status: 'active',
        expiresAt: Timestamp.fromMillis(now + 60_000),
        revokedAt: null,
        version: 1,
        lastAuditId: 'oa_1',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      },
      {
        uid: 'member-1',
        groupId: 'activities',
        capabilities: ['read-group-config'],
        status: 'active',
        expiresAt: Timestamp.fromMillis(now + 10_000),
        revokedAt: null,
        version: 1,
        lastAuditId: 'oa_2',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      },
    ];
    expect(earliestGrantExpiryMs(grants, now)).toBe(now + 10_000);
  });
});
