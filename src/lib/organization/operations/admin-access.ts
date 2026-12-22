import type { SiteRole } from '../../access';
import { normalizeAdminPath } from '../../access';
import {
  administratorOnlyActions,
  grantIsActive,
  organizationActionAllowed,
  type OrganizationAction,
} from './permissions';
import {
  COORDINATOR_REVIEW_CAPABILITY,
  FIND_VOLUNTEERS_CAPABILITY,
  RECORD_ATTENDANCE_CAPABILITY,
  type GrantCapability,
  type OrganizationGrantRecord,
} from './types';

/** Capabilities an administrator grants on their own from a group page, each needing nothing else. */
export type StandaloneCapability =
  | typeof COORDINATOR_REVIEW_CAPABILITY
  | typeof FIND_VOLUNTEERS_CAPABILITY
  | typeof RECORD_ATTENDANCE_CAPABILITY;

/**
 * Narrow organization-path helpers for Phase B5a. Website roles stay unchanged: only administrators
 * get organization-wide navigation. Active, unexpired grants unlock only `/admin/organization/`
 * paths for the granted groups and capabilities. Grants never promote a site role and never unlock
 * calendar, volunteers, announcements, users, or other admin surfaces.
 */

export const ORGANIZATION_ADMIN_PREFIX = '/admin/organization/';

/**
 * Paths under organization administration that stay administrator-only. Interest review is not here:
 * since milestone 1B it also opens for a `review-interest` grant, and rules limit what that grant reads.
 */
export const ORGANIZATION_ADMINISTRATOR_ONLY_PREFIXES = [`${ORGANIZATION_ADMIN_PREFIX}settings/`] as const;

export const ORGANIZATION_INTEREST_PATH = `${ORGANIZATION_ADMIN_PREFIX}interest/`;

export type OrganizationAdminSurface = 'overview' | 'groups' | 'group-detail' | 'settings' | 'interest';

export function isOrganizationAdminPath(pathname: string): boolean {
  return normalizeAdminPath(pathname).startsWith(ORGANIZATION_ADMIN_PREFIX);
}

export function isOrganizationAdministratorOnlyPath(pathname: string): boolean {
  const normalized = normalizeAdminPath(pathname);
  return ORGANIZATION_ADMINISTRATOR_ONLY_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function organizationAdminSurface(pathname: string): OrganizationAdminSurface | null {
  const normalized = normalizeAdminPath(pathname);
  if (!normalized.startsWith(ORGANIZATION_ADMIN_PREFIX)) return null;
  if (normalized.startsWith(`${ORGANIZATION_ADMIN_PREFIX}settings/`)) return 'settings';
  if (normalized.startsWith(`${ORGANIZATION_ADMIN_PREFIX}interest/`)) return 'interest';
  if (normalized.startsWith(`${ORGANIZATION_ADMIN_PREFIX}group/`)) return 'group-detail';
  if (normalized.startsWith(`${ORGANIZATION_ADMIN_PREFIX}groups/`)) return 'groups';
  if (normalized === ORGANIZATION_ADMIN_PREFIX) return 'overview';
  return null;
}

/** Active grants for the signed-in account, filtered client-side after a bounded own-grants query. */
export function activeOwnGrants(
  grants: readonly OrganizationGrantRecord[],
  nowMs: number,
): OrganizationGrantRecord[] {
  return grants.filter((grant) => grantIsActive(grant, nowMs));
}

export function grantForGroup(
  grants: readonly OrganizationGrantRecord[],
  groupId: string,
  nowMs: number,
): OrganizationGrantRecord | null {
  return activeOwnGrants(grants, nowMs).find((grant) => grant.groupId === groupId) ?? null;
}

export function hasAnyOrganizationGrant(
  grants: readonly OrganizationGrantRecord[],
  nowMs: number,
  capability?: GrantCapability,
): boolean {
  return activeOwnGrants(grants, nowMs).some(
    (grant) => capability === undefined || grant.capabilities.includes(capability),
  );
}

/**
 * Active grants that may read group configuration. Evidence-only grants stay valid for evidence
 * work and must not confer configuration reads, probes, or directory rows.
 */
export function configReadableGrants(
  grants: readonly OrganizationGrantRecord[],
  nowMs: number,
): OrganizationGrantRecord[] {
  return activeOwnGrants(grants, nowMs).filter((grant) => grant.capabilities.includes('read-group-config'));
}

export function configReadableGroupIds(
  grants: readonly OrganizationGrantRecord[],
  nowMs: number,
): string[] {
  return [...new Set(configReadableGrants(grants, nowMs).map((grant) => grant.groupId))];
}

/** Groups whose shared expressions of interest this account may review as a website coordinator. */
export function coordinatorReviewGroupIds(
  grants: readonly OrganizationGrantRecord[],
  nowMs: number,
): string[] {
  return [
    ...new Set(
      activeOwnGrants(grants, nowMs)
        .filter((grant) => grant.capabilities.includes(COORDINATOR_REVIEW_CAPABILITY))
        .map((grant) => grant.groupId),
    ),
  ].sort();
}

/**
 * Whether the signed-in account may open an organization admin path. Role lists remain the default;
 * grant holders are a path-scoped exception that still needs Firestore rules to enforce data access.
 */
export function canAccessOrganizationAdminPath(input: {
  pathname: string;
  role: SiteRole | null | undefined;
  grants: readonly OrganizationGrantRecord[];
  nowMs: number;
  /** Build flag only. Control.enabled is enforced by rules and the page script. */
  persistenceAvailable: boolean;
}): boolean {
  const surface = organizationAdminSurface(input.pathname);
  if (!surface || !input.role) return false;

  if (input.role === 'administrator') {
    // Administrators may open the shell even when the build flag is off, so the disabled state is honest.
    return true;
  }

  if (!input.persistenceAvailable) return false;
  if (isOrganizationAdministratorOnlyPath(input.pathname)) return false;

  const grants = activeOwnGrants(input.grants, input.nowMs);
  if (grants.length === 0) return false;
  const configRead = grants.some((grant) => grant.capabilities.includes('read-group-config'));
  const interestReview = grants.some((grant) => grant.capabilities.includes(COORDINATOR_REVIEW_CAPABILITY));

  // The overview reads only the account's own grants, so either kind of grant may open it.
  if (surface === 'overview') return configRead || interestReview;

  if (surface === 'groups') return configRead;

  if (surface === 'group-detail') {
    // Group id is checked again after the query string is read; path entry only needs any config read.
    return configRead;
  }

  if (surface === 'interest') return interestReview;

  return false;
}

export function canActOnOrganizationGroup(input: {
  role: SiteRole | null | undefined;
  action: OrganizationAction;
  groupId: string | null;
  grant: OrganizationGrantRecord | null;
  nowMs: number;
  operationsEnabled: boolean;
}): boolean {
  return organizationActionAllowed({
    role: input.role,
    action: input.action,
    groupId: input.groupId,
    grant: input.grant,
    nowMs: input.nowMs,
    operationsEnabled: input.operationsEnabled,
  });
}

/** Nav items a grant-only visitor may see inside the organization shell. */
export function organizationGrantNav(grants: readonly OrganizationGrantRecord[], nowMs: number): {
  href: string;
  label: string;
  description: string;
}[] {
  const configRead = hasAnyOrganizationGrant(grants, nowMs, 'read-group-config');
  const interestReview = hasAnyOrganizationGrant(grants, nowMs, COORDINATOR_REVIEW_CAPABILITY);
  if (!configRead && !interestReview) return [];
  const items = [
    {
      href: ORGANIZATION_ADMIN_PREFIX,
      label: 'Organization',
      description: 'Groups you are permitted to review or configure on this website.',
    },
  ];
  if (configRead) {
    items.push({
      href: `${ORGANIZATION_ADMIN_PREFIX}groups/`,
      label: 'Groups',
      description: 'Standing overlays and local groups within your grant.',
    });
  }
  if (interestReview) {
    items.push({
      href: ORGANIZATION_INTEREST_PATH,
      label: 'Interest queue',
      description: 'Expressions of interest that members chose to share with your groups’ website coordinators.',
    });
  }
  return items;
}

export function isAdministratorOnlyOrganizationAction(action: OrganizationAction): boolean {
  return administratorOnlyActions.includes(action);
}

/**
 * How giving coordinator review to an account changes its grant for one group. An active grant keeps
 * its other capabilities and its expiry. A lapsed grant (revoked or expired) is renewed with coordinator
 * review only, so lapsed unrelated capabilities never return as a side effect.
 */
export type CoordinatorGrantPlan =
  | { kind: 'create'; capabilities: GrantCapability[] }
  | { kind: 'add'; capabilities: GrantCapability[] }
  | { kind: 'already' }
  | { kind: 'renew'; capabilities: GrantCapability[] };

export function planCoordinatorGrant(
  existing: Pick<OrganizationGrantRecord, 'status' | 'expiresAt' | 'capabilities'> | null,
  nowMs: number,
  capability: StandaloneCapability = COORDINATOR_REVIEW_CAPABILITY,
): CoordinatorGrantPlan {
  if (!existing) return { kind: 'create', capabilities: [capability] };
  if (!grantIsActive(existing, nowMs)) return { kind: 'renew', capabilities: [capability] };
  if (existing.capabilities.includes(capability)) return { kind: 'already' };
  return { kind: 'add', capabilities: [...existing.capabilities, capability] };
}

/**
 * How removing coordinator review changes a grant. A grant that allows only coordinator review is
 * revoked. Otherwise only that capability is removed, keeping the rest and the expiry. An expired grant
 * that still allows other work cannot be edited without renewing it, and its coordinator review has
 * already stopped, so nothing changes.
 */
export type CoordinatorRemovalPlan =
  | { kind: 'revoke' }
  | { kind: 'remove-capability'; capabilities: GrantCapability[] }
  | { kind: 'inactive' };

export function planCoordinatorRemoval(
  grant: Pick<OrganizationGrantRecord, 'status' | 'expiresAt' | 'capabilities'>,
  nowMs: number,
  capability: StandaloneCapability = COORDINATOR_REVIEW_CAPABILITY,
): CoordinatorRemovalPlan {
  if (grant.status !== 'active' || !grant.capabilities.includes(capability)) return { kind: 'inactive' };
  const rest = grant.capabilities.filter((entry) => entry !== capability);
  if (rest.length === 0) return { kind: 'revoke' };
  if (!grantIsActive(grant, nowMs)) return { kind: 'inactive' };
  return { kind: 'remove-capability', capabilities: rest };
}

/** Whether coordinator review on this grant has lapsed and may be renewed explicitly. */
export function coordinatorReviewLapsed(
  grant: Pick<OrganizationGrantRecord, 'status' | 'expiresAt' | 'capabilities'>,
  nowMs: number,
  capability: StandaloneCapability = COORDINATOR_REVIEW_CAPABILITY,
): boolean {
  return grant.capabilities.includes(capability) && !grantIsActive(grant, nowMs);
}

/** Groups whose members this account may search for and invite (milestone 3B). */
export function findVolunteersGroupIds(grants: readonly OrganizationGrantRecord[], nowMs: number): string[] {
  return [
    ...new Set(
      activeOwnGrants(grants, nowMs)
        .filter((grant) => grant.capabilities.includes(FIND_VOLUNTEERS_CAPABILITY))
        .map((grant) => grant.groupId),
    ),
  ].sort();
}
