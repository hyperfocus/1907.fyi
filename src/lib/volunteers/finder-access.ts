import { grantIsActive } from '../organization/operations/permissions';
import { FIND_VOLUNTEERS_CAPABILITY, type OrganizationGrantRecord } from '../organization/operations/types';
import { opportunityStillInvitable } from './invitations';
import type { VolunteerOpportunityRecord } from './types';

/** What the Find Volunteers page was authorized for: one opportunity, its sponsor and its service scope. */
export interface FinderContext {
  opportunityId: string;
  groupId: string;
  serviceScope: 'lodge' | 'community';
  administratorUid?: string;
}

export type FinderLossReason = 'closed' | 'unsponsored' | 'no-grant';

export type FinderAccessCheck =
  | { kind: 'ok'; context: FinderContext; grantExpiresAtMs: number | null }
  | { kind: 'lost'; reason: FinderLossReason }
  /** The sponsor or service scope moved: earlier results and invitations no longer apply. */
  | { kind: 'changed' };

/** Visible pages re-check access this often, besides focus, reconnection and grant expiry. */
export const FINDER_RECHECK_MS = 15_000;

/**
 * How long results may stay on screen while access cannot be confirmed (for example offline).
 * Private actions are blocked throughout; after this, results are cleared as well.
 */
export const FINDER_UNVERIFIED_GRACE_MS = 60_000;

type OpportunityFacts = Pick<VolunteerOpportunityRecord, 'status' | 'registrationClosesAt' | 'groupId' | 'serviceScope'> & {
  id: string;
};

function expiresAtMs(grant: Pick<OrganizationGrantRecord, 'expiresAt'>): number | null {
  const value = grant.expiresAt as unknown;
  const stamp = value as { toMillis?: () => number } | null;
  if (stamp && typeof stamp.toMillis === 'function') return stamp.toMillis();
  if (value instanceof Date) return value.getTime();
  return null;
}

/**
 * Decides, from a fresh server read of the opportunity and the account's own grants, whether the page
 * may keep its results and act. Rules check the same things again on every read and write.
 */
export function checkFinderAccess(input: {
  opportunity: OpportunityFacts | null;
  grants: readonly OrganizationGrantRecord[];
  nowMs: number;
  previous: FinderContext | null;
  administratorUid?: string;
}): FinderAccessCheck {
  const { opportunity, grants, nowMs, previous, administratorUid } = input;
  if (!opportunity || !opportunityStillInvitable(opportunity, nowMs)) return { kind: 'lost', reason: 'closed' };
  if (!opportunity.groupId) return { kind: 'lost', reason: 'unsponsored' };
  const context: FinderContext = {
    opportunityId: opportunity.id,
    groupId: opportunity.groupId,
    serviceScope: opportunity.serviceScope === 'community' ? 'community' : 'lodge',
    ...(administratorUid ? { administratorUid } : {}),
  };
  if (previous && (previous.opportunityId !== context.opportunityId || previous.groupId !== context.groupId || previous.serviceScope !== context.serviceScope || previous.administratorUid !== context.administratorUid)) {
    return { kind: 'changed' };
  }
  if (administratorUid) return { kind: 'ok', context, grantExpiresAtMs: null };
  const grant = grants.find(
    (candidate) =>
      candidate.groupId === context.groupId && candidate.capabilities.includes(FIND_VOLUNTEERS_CAPABILITY) && grantIsActive(candidate, nowMs),
  );
  if (!grant) return { kind: 'lost', reason: 'no-grant' };
  return { kind: 'ok', context, grantExpiresAtMs: expiresAtMs(grant) };
}

export const finderLossMessages: Record<FinderLossReason, string> = {
  closed: 'This opportunity is no longer open for sign-ups, so search results and invitations were cleared.',
  unsponsored: 'This opportunity is no longer sponsored by a committee or group, so search results and invitations were cleared.',
  'no-grant': 'Your find volunteers access for this opportunity\u2019s sponsor has ended or was removed, so search results and invitations were cleared.',
};

/** A refusal by the rules is a confirmed loss of access; anything else (offline, timeouts) is not. */
export function finderFailureIsLoss(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'permission-denied');
}

/** Whether results may stay on screen while access cannot be confirmed. */
export function finderResultsMayStay(lastVerifiedMs: number, nowMs: number): boolean {
  return lastVerifiedMs > 0 && nowMs - lastVerifiedMs < FINDER_UNVERIFIED_GRACE_MS;
}
