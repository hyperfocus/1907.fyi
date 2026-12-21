import type { SiteRole } from '../../access';
import { capabilityPrerequisites, grantCapabilities, type GrantCapability, type OrganizationGrantRecord } from './types';

/**
 * Website permissions for operational organization records. They describe who may operate a screen
 * on this independent website. They never confer lodge authority, never verify Moose membership,
 * and never appoint anyone.
 *
 * Site roles are unchanged. Only `administrator` has organization-wide access. Event publishers and
 * volunteer organizers inherit nothing here. A scoped grant adds named capabilities for one group
 * without changing the holder's site role; one capability never implies another.
 */

export type OrganizationAction =
  | 'read-group-config'
  | 'configure-group'
  | 'read-assignments'
  | 'propose-assignment'
  | 'read-evidence'
  | 'record-evidence'
  | 'read-audits'
  | 'read-vacancies'
  | 'change-recognition'
  | 'verify-record'
  | 'approve-publication'
  | 'manage-positions'
  | 'activate-assignment'
  | 'end-assignment'
  | 'record-vacancy'
  | 'set-trustee-configuration'
  | 'manage-grants'
  | 'review-interest';

const capabilityFor: Partial<Record<OrganizationAction, GrantCapability>> = {
  'read-group-config': 'read-group-config',
  'configure-group': 'manage-group-config',
  'read-assignments': 'read-assignments',
  'propose-assignment': 'propose-assignments',
  'read-evidence': 'read-evidence',
  'record-evidence': 'record-evidence',
  'review-interest': 'review-interest',
};

/** Reads an administrator keeps while operations are switched off. */
const readActions: readonly OrganizationAction[] = [
  'read-group-config',
  'read-assignments',
  'read-evidence',
  'read-audits',
  'read-vacancies',
  'review-interest',
];

/**
 * Actions that stay with a website administrator even for a group the actor coordinates. Audit
 * history stays here until an operational need justifies delegated access.
 */
export const administratorOnlyActions: readonly OrganizationAction[] = [
  'read-audits',
  'read-vacancies',
  'change-recognition',
  'verify-record',
  'approve-publication',
  'manage-positions',
  'activate-assignment',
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

/** Problems with a capability list: unknown values, duplicates, or a write without its read. */
export function grantCapabilityProblems(capabilities: readonly string[]): string[] {
  const problems: string[] = [];
  if (capabilities.length === 0) problems.push('Choose at least one capability.');
  for (const capability of capabilities) {
    if (!(grantCapabilities as readonly string[]).includes(capability)) problems.push(`Unknown capability ${capability}.`);
  }
  if (new Set(capabilities).size !== capabilities.length) problems.push('List each capability once.');
  for (const [write, read] of Object.entries(capabilityPrerequisites)) {
    if (capabilities.includes(write) && !capabilities.includes(read)) {
      problems.push(`${write} also needs ${read}.`);
    }
  }
  return problems;
}

/**
 * Whether the website would allow `action` on `groupId`. `groupId` is null for Board and appointed
 * offices and for lodge settings, which only an administrator handles. Firestore rules are the
 * authority; this mirrors them for interface decisions. With operations off, every write and every
 * delegated read stops; administrators keep their reads.
 */
export function organizationActionAllowed(input: {
  role: SiteRole | null | undefined;
  action: OrganizationAction;
  groupId: string | null;
  grant?: Pick<OrganizationGrantRecord, 'uid' | 'groupId' | 'status' | 'expiresAt' | 'capabilities'> | null;
  nowMs: number;
  operationsEnabled: boolean;
}): boolean {
  if (!input.role) return false;
  if (input.role === 'administrator') return input.operationsEnabled || readActions.includes(input.action);
  if (!input.operationsEnabled) return false;
  if (administratorOnlyActions.includes(input.action)) return false;
  if (!input.groupId || !input.grant || input.grant.groupId !== input.groupId) return false;
  if (!grantIsActive(input.grant, input.nowMs)) return false;
  const needed = capabilityFor[input.action];
  return needed !== undefined && input.grant.capabilities.includes(needed);
}
