import type { SiteRole } from '../../access';
import type { GrantCapability, OrganizationGrantRecord } from './types';

/**
 * Website permissions for operational organization records. They describe who may operate a screen
 * on this independent website. They never confer lodge authority, never verify Moose membership,
 * and never appoint anyone.
 *
 * Site roles are unchanged. Only `administrator` has organization-wide access. Event publishers and
 * volunteer organizers inherit nothing here. A scoped grant adds access to one group without
 * changing the holder's site role.
 */

export type OrganizationAction =
  | 'read-group'
  | 'configure-group'
  | 'change-recognition'
  | 'change-publication'
  | 'manage-positions'
  | 'propose-assignment'
  | 'verify-assignment'
  | 'end-assignment'
  | 'record-vacancy'
  | 'record-evidence'
  | 'set-trustee-configuration'
  | 'manage-grants'
  | 'read-audits';

const capabilityFor: Partial<Record<OrganizationAction, GrantCapability | 'any'>> = {
  'read-group': 'any',
  'read-audits': 'any',
  'configure-group': 'manage-group-config',
  'propose-assignment': 'manage-group-assignments',
  'record-evidence': 'record-evidence',
};

/** Actions that stay with a website administrator even for a group the actor coordinates. */
export const administratorOnlyActions: readonly OrganizationAction[] = [
  'change-recognition',
  'change-publication',
  'manage-positions',
  'verify-assignment',
  'end-assignment',
  'record-vacancy',
  'set-trustee-configuration',
  'manage-grants',
];

export function grantIsActive(
  grant: Pick<OrganizationGrantRecord, 'status' | 'expiresAt'> | null | undefined,
  nowMs: number,
): boolean {
  if (!grant || grant.status !== 'active') return false;
  const expires = grant.expiresAt;
  const expiresMs =
    expires && typeof expires === 'object' && typeof (expires as { toMillis?: () => number }).toMillis === 'function'
      ? (expires as { toMillis: () => number }).toMillis()
      : expires instanceof Date
        ? expires.getTime()
        : Number.NaN;
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

/**
 * Whether the website would allow `action` on `groupId`. `groupId` is null for Board and appointed
 * offices and for lodge settings, which only an administrator handles. Firestore rules are the
 * authority; this mirrors them for interface decisions.
 */
export function organizationActionAllowed(input: {
  role: SiteRole | null | undefined;
  action: OrganizationAction;
  groupId: string | null;
  grant?: Pick<OrganizationGrantRecord, 'uid' | 'groupId' | 'status' | 'expiresAt' | 'capabilities'> | null;
  nowMs: number;
}): boolean {
  if (!input.role) return false;
  if (input.role === 'administrator') return true;
  if (administratorOnlyActions.includes(input.action)) return false;
  if (!input.groupId || !input.grant || input.grant.groupId !== input.groupId) return false;
  if (!grantIsActive(input.grant, input.nowMs)) return false;
  const needed = capabilityFor[input.action];
  if (!needed) return false;
  return needed === 'any' || input.grant.capabilities.includes(needed);
}
