import { describe, expect, it } from 'vitest';
import {
  FINDER_UNVERIFIED_GRACE_MS,
  checkFinderAccess,
  finderFailureIsLoss,
  finderLossMessages,
  finderResultsMayStay,
  type FinderContext,
} from '../src/lib/volunteers/finder-access';
import type { OrganizationGrantRecord } from '../src/lib/organization/operations/types';

const NOW = Date.UTC(2027, 2, 1);
const at = (ms: number) => ({ toMillis: () => ms });

const opportunity = (overrides: Record<string, unknown> = {}) => ({
  id: 'friday',
  status: 'open' as const,
  registrationClosesAt: at(NOW + 86_400_000),
  groupId: 'kitchen',
  serviceScope: 'lodge' as const,
  ...overrides,
}) as Parameters<typeof checkFinderAccess>[0]['opportunity'];

const grant = (overrides: Partial<OrganizationGrantRecord> = {}) =>
  ({
    uid: 'coord',
    groupId: 'kitchen',
    capabilities: ['find-volunteers'],
    status: 'active',
    expiresAt: at(NOW + 3_600_000),
    ...overrides,
  }) as unknown as OrganizationGrantRecord;

const context: FinderContext = { opportunityId: 'friday', groupId: 'kitchen', serviceScope: 'lodge' };

describe('Find Volunteers access revalidation', () => {
  it('confirms access for an open, sponsored opportunity and an active grant, with its expiry', () => {
    expect(checkFinderAccess({ opportunity: opportunity(), grants: [grant()], nowMs: NOW, previous: null })).toEqual({
      kind: 'ok',
      context,
      grantExpiresAtMs: NOW + 3_600_000,
    });
    expect(checkFinderAccess({ opportunity: opportunity(), grants: [grant()], nowMs: NOW, previous: context }).kind).toBe('ok');
  });

  it('ends access when the grant is revoked, expired, for another group or lacks the capability', () => {
    for (const grants of [
      [],
      [grant({ status: 'revoked' as never })],
      [grant({ expiresAt: at(NOW - 1) as never })],
      [grant({ expiresAt: at(NOW) as never })],
      [grant({ groupId: 'grounds' })],
      [grant({ capabilities: ['review-interest'] as never })],
    ]) {
      expect(checkFinderAccess({ opportunity: opportunity(), grants, nowMs: NOW, previous: context })).toEqual({ kind: 'lost', reason: 'no-grant' });
    }
  });

  it('ends access when the opportunity is gone, cancelled, closed, filled, past its closing time or unsponsored', () => {
    expect(checkFinderAccess({ opportunity: null, grants: [grant()], nowMs: NOW, previous: context })).toEqual({ kind: 'lost', reason: 'closed' });
    for (const status of ['cancelled', 'closed', 'filled', 'completed']) {
      expect(checkFinderAccess({ opportunity: opportunity({ status }), grants: [grant()], nowMs: NOW, previous: context }).kind).toBe('lost');
    }
    expect(checkFinderAccess({ opportunity: opportunity({ registrationClosesAt: at(NOW - 1) }), grants: [grant()], nowMs: NOW, previous: context })).toEqual({
      kind: 'lost',
      reason: 'closed',
    });
    expect(checkFinderAccess({ opportunity: opportunity({ groupId: null }), grants: [grant()], nowMs: NOW, previous: context })).toEqual({
      kind: 'lost',
      reason: 'unsponsored',
    });
  });

  it('treats a new sponsor or service scope as a different authorization, even with access to both', () => {
    const both = [grant(), grant({ groupId: 'activities' })];
    expect(checkFinderAccess({ opportunity: opportunity({ groupId: 'activities' }), grants: both, nowMs: NOW, previous: context })).toEqual({ kind: 'changed' });
    expect(checkFinderAccess({ opportunity: opportunity({ serviceScope: 'community' }), grants: both, nowMs: NOW, previous: context })).toEqual({ kind: 'changed' });
    // Missing service scope means lodge, as everywhere else.
    expect(checkFinderAccess({ opportunity: opportunity({ serviceScope: null }), grants: both, nowMs: NOW, previous: context }).kind).toBe('ok');
  });

  it('only a rules refusal is a confirmed loss; results stay at most briefly while access is unconfirmed', () => {
    expect(finderFailureIsLoss({ code: 'permission-denied' })).toBe(true);
    for (const error of [{ code: 'unavailable' }, { code: 'deadline-exceeded' }, new Error('offline'), null]) {
      expect(finderFailureIsLoss(error)).toBe(false);
    }
    expect(finderResultsMayStay(NOW, NOW + 1_000)).toBe(true);
    expect(finderResultsMayStay(NOW, NOW + FINDER_UNVERIFIED_GRACE_MS)).toBe(false);
    expect(finderResultsMayStay(0, NOW)).toBe(false);
    for (const text of Object.values(finderLossMessages)) expect(text).toContain('cleared');
  });
});
