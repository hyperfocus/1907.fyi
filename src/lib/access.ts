import { ORGANIZATION_OPERATIONS_ENABLED, isFirebaseConfigured } from './firebase/config';

export const siteRoles = ['administrator', 'event-publisher', 'volunteer-organizer', 'member'] as const;

export type SiteRole = (typeof siteRoles)[number];

/** Roles an administrator may assign through /admin/users/ (never administrator). */
export const assignableWebsiteRoles = ['member', 'volunteer-organizer', 'event-publisher'] as const;

export type AssignableWebsiteRole = (typeof assignableWebsiteRoles)[number];

export interface RolePermissions {
  role: SiteRole;
  label: string;
  manageSite: boolean;
  publishOfficialEvents: boolean;
  editOfficialListings: boolean;
  cancelOfficialListings: boolean;
  manageAnnouncements: boolean;
  submitVolunteerRequest: boolean;
  moderateVolunteerRequests: boolean;
  organizeOpportunities: boolean;
  signUpForOpportunities: boolean;
  viewOrganizerDashboard: boolean;
  recordVolunteerHours: boolean;
  accessAdminPortal: boolean;
  manageUserRoles: boolean;
}

export interface AdminRoute {
  href: string;
  label: string;
  description: string;
  roles: readonly SiteRole[];
}

const roleLabels: Record<SiteRole, string> = {
  administrator: 'Website administrator',
  'event-publisher': 'Authorized event publisher',
  'volunteer-organizer': 'Volunteer organizer',
  member: 'Participating member',
};

/** Human-readable labels for boolean permission keys (reuse in role-change confirmations). */
export const permissionCapabilityLabels: Partial<Record<keyof RolePermissions, string>> = {
  manageSite: 'Manage the whole website',
  publishOfficialEvents: 'Publish official calendar events',
  editOfficialListings: 'Create or edit official calendar listings',
  cancelOfficialListings: 'Cancel published official listings',
  manageAnnouncements: 'Manage operational announcements',
  submitVolunteerRequest: 'Submit a volunteer request',
  moderateVolunteerRequests: 'Approve volunteer requests',
  organizeOpportunities: 'Organize volunteer opportunities',
  signUpForOpportunities: 'Sign up for volunteer opportunities',
  viewOrganizerDashboard: 'Open the organizer dashboard',
  recordVolunteerHours: 'Record volunteer hours',
  accessAdminPortal: 'Open the administrative portal',
  manageUserRoles: 'Manage website account roles',
};

export function roleLabel(role: SiteRole): string {
  return roleLabels[role];
}

export function isAssignableWebsiteRole(value: unknown): value is AssignableWebsiteRole {
  return typeof value === 'string' && (assignableWebsiteRoles as readonly string[]).includes(value);
}

/**
 * Compare two roles using the shared permission matrix. Used for confirmation copy only;
 * Firestore rules remain the authority for what may be written.
 */
export function permissionChangeSummary(
  before: SiteRole,
  after: SiteRole,
): { gained: string[]; removed: string[] } {
  const beforePerms = permissionsFor(before);
  const afterPerms = permissionsFor(after);
  const gained: string[] = [];
  const removed: string[] = [];
  for (const [key, label] of Object.entries(permissionCapabilityLabels) as [
    keyof RolePermissions,
    string,
  ][]) {
    if (key === 'role' || key === 'label') continue;
    const was = Boolean(beforePerms[key]);
    const next = Boolean(afterPerms[key]);
    if (!was && next) gained.push(label);
    if (was && !next) removed.push(label);
  }
  return { gained, removed };
}

/**
 * Public browsing stays open without sign-in. `activeRole` is the anonymous default
 * used at build time. Signed-in roles come from Firestore profiles at runtime.
 *
 * Calendar, volunteer, and announcement persistence each follow Firebase config independently.
 */
export const activeRole: SiteRole = 'member';

/** True when the public Firebase web config was present at build time. */
export function firebaseConfigured(): boolean {
  return isFirebaseConfigured();
}

/**
 * Announcement CRUD is available when the public Firebase web config is present.
 * Independent of calendar and volunteer persistence.
 */
export function announcementPersistenceAvailable(): boolean {
  return isFirebaseConfigured();
}

/**
 * Alias for announcement operational writes (historical name used by coordination/docs).
 */
export function persistenceAvailable(): boolean {
  return announcementPersistenceAvailable();
}

/**
 * Calendar event CRUD is available when the public Firebase web config is present.
 * Independent of volunteer/announcement persistence.
 */
export function calendarPersistenceAvailable(): boolean {
  return isFirebaseConfigured();
}

/**
 * Volunteer opportunity CRUD and registration are available when the public Firebase
 * web config is present. Independent of calendar and announcement persistence.
 */
export function volunteerPersistenceAvailable(): boolean {
  return isFirebaseConfigured();
}

/**
 * Organization records (positions, assignments, local groups, grants) are default-off. They need
 * the Firebase config and an explicit `PUBLIC_ORGANIZATION_OPERATIONS=true` build flag. Site roles
 * are unchanged by this domain; see `src/lib/organization/operations/permissions.ts`.
 */
export function organizationPersistenceAvailable(): boolean {
  return isFirebaseConfigured() && ORGANIZATION_OPERATIONS_ENABLED;
}

export function permissionsFor(role: SiteRole): RolePermissions {
  const publisher = role === 'administrator' || role === 'event-publisher';
  const organizer = role === 'administrator' || role === 'volunteer-organizer';
  const participant = role === 'member' || organizer;
  const adminPortal = role === 'administrator' || publisher || organizer;
  return {
    role,
    label: roleLabels[role],
    manageSite: role === 'administrator',
    publishOfficialEvents: publisher,
    editOfficialListings: publisher,
    cancelOfficialListings: publisher,
    manageAnnouncements: role === 'administrator',
    submitVolunteerRequest: participant,
    moderateVolunteerRequests: publisher || organizer,
    organizeOpportunities: organizer,
    signUpForOpportunities: true,
    viewOrganizerDashboard: organizer,
    recordVolunteerHours: organizer,
    accessAdminPortal: adminPortal,
    manageUserRoles: role === 'administrator',
  };
}

export function canEditOfficialListing(role: SiteRole = activeRole): boolean {
  return calendarPersistenceAvailable() && permissionsFor(role).editOfficialListings;
}

export function canManageCalendarEvents(role: SiteRole | null | undefined): boolean {
  if (!role) return false;
  return calendarPersistenceAvailable() && permissionsFor(role).publishOfficialEvents;
}

export function canManageVolunteers(role: SiteRole | null | undefined): boolean {
  if (!role) return false;
  return volunteerPersistenceAvailable() && permissionsFor(role).organizeOpportunities;
}

/** Announcement management is administrators only — never inherited by publishers or organizers. */
export function canManageAnnouncements(role: SiteRole | null | undefined): boolean {
  if (!role) return false;
  return announcementPersistenceAvailable() && permissionsFor(role).manageAnnouncements;
}

export function canAccessAdminPortal(role: SiteRole | null | undefined): boolean {
  if (!role) return false;
  return permissionsFor(role).accessAdminPortal;
}

export function canManageUserRoles(role: SiteRole | null | undefined): boolean {
  if (!role) return false;
  return permissionsFor(role).manageUserRoles;
}

/** Single source of truth for admin navigation and direct-route authorization. */
export const adminRoutes: readonly AdminRoute[] = [
  {
    href: '/admin/',
    label: 'Overview',
    description: 'Role-aware home for site administration.',
    roles: ['administrator', 'event-publisher', 'volunteer-organizer'],
  },
  {
    href: '/admin/calendar/',
    label: 'Calendar',
    description: 'Create, edit, publish, cancel, and archive operational calendar events.',
    roles: ['administrator', 'event-publisher'],
  },
  {
    href: '/admin/volunteers/',
    label: 'Volunteers',
    description: 'Create, publish, and manage volunteer opportunities and private rosters.',
    roles: ['administrator', 'volunteer-organizer'],
  },
  {
    href: '/admin/announcements/',
    label: 'Announcements',
    description: 'Create, schedule, publish, and archive short-lived operational notices.',
    roles: ['administrator'],
  },
  {
    href: '/admin/users/',
    label: 'Users',
    description: 'Review website accounts and assign non-administrator roles.',
    roles: ['administrator'],
  },
  {
    href: '/admin/organization/',
    label: 'Organization',
    description:
      'Configure standing committee overlays, local groups, evidence, and Trustee settings. Private operational records only.',
    roles: ['administrator'],
  },
  {
    href: '/admin/leadership/',
    label: 'Leadership directory',
    description: 'Edit, preview, publish, and unpublish the public leadership directory, including portraits.',
    roles: ['administrator'],
  },
] as const;

export function normalizeAdminPath(pathname: string): string {
  if (!pathname) return '/';
  const withLeading = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

export function matchAdminRoute(pathname: string): AdminRoute | null {
  const normalized = normalizeAdminPath(pathname);
  if (!normalized.startsWith('/admin/')) return null;
  const exact = adminRoutes.find((route) => route.href === normalized);
  if (exact) return exact;
  return adminRoutes.find((route) => route.href !== '/admin/' && normalized.startsWith(route.href)) ?? null;
}

/**
 * Direct navigation must use the same role lists as admin nav visibility.
 * Organization grant holders are a narrow path exception handled by `canAccessOrganizationAdminPath`
 * in `src/lib/organization/operations/admin-access.ts` and the admin gate — not by promoting site roles.
 */
export function canAccessAdminPath(pathname: string, role: SiteRole | null | undefined): boolean {
  const route = matchAdminRoute(pathname);
  if (!route || !role) return false;
  return route.roles.includes(role);
}

/** Whether this build may show organization operation screens and call the organization adapter. */
export function canUseOrganizationOperations(): boolean {
  return organizationPersistenceAvailable();
}

export function adminNavFor(role: SiteRole): { href: string; label: string; description: string }[] {
  return adminRoutes
    .filter((route) => route.roles.includes(role))
    .map(({ href, label, description }) => ({ href, label, description }));
}
