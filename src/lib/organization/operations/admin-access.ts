import type { SiteRole } from '../../access';
import { normalizeAdminPath } from '../../access';
import {
  administratorOnlyActions,
  grantIsActive,
  organizationActionAllowed,
  type OrganizationAction,
} from './permissions';
import type { GrantCapability, OrganizationGrantRecord } from './types';

/**
 * Narrow organization-path helpers for Phase B5a. Website roles stay unchanged: only administrators
 * get organization-wide navigation. Active, unexpired grants unlock only `/admin/organization/`
 * paths for the granted groups and capabilities. Grants never promote a site role and never unlock
 * calendar, volunteers, announcements, users, or other admin surfaces.
 */

export const ORGANIZATION_ADMIN_PREFIX = '/admin/organization/';

/**
 * Paths under organization administration that stay administrator-only. Interest review is here
 * because group grants confer no access to expressions of interest.
 */
export const ORGANIZATION_ADMINISTRATOR_ONLY_PREFIXES = [
  `${ORGANIZATION_ADMIN_PREFIX}settings/`,
  `${ORGANIZATION_ADMIN_PREFIX}interest/`,
] as const;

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

  if (surface === 'overview' || surface === 'groups') {
    return grants.some((grant) => grant.capabilities.includes('read-group-config'));
  }

  if (surface === 'group-detail') {
    // Group id is checked again after the query string is read; path entry only needs any config read.
    return grants.some((grant) => grant.capabilities.includes('read-group-config'));
  }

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
  if (!hasAnyOrganizationGrant(grants, nowMs, 'read-group-config')) return [];
  return [
    {
      href: ORGANIZATION_ADMIN_PREFIX,
      label: 'Organization',
      description: 'Groups you are permitted to review or configure on this website.',
    },
    {
      href: `${ORGANIZATION_ADMIN_PREFIX}groups/`,
      label: 'Groups',
      description: 'Standing overlays and local groups within your grant.',
    },
  ];
}

export function isAdministratorOnlyOrganizationAction(action: OrganizationAction): boolean {
  return administratorOnlyActions.includes(action);
}
