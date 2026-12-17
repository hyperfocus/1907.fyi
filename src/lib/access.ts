import { isFirebaseConfigured } from './firebase/config';

export const siteRoles = ['administrator', 'event-publisher', 'volunteer-organizer', 'member'] as const;

export type SiteRole = (typeof siteRoles)[number];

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
    description: 'Placeholder for reviewing accounts and assigning roles.',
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

/** Direct navigation must use the same role lists as admin nav visibility. */
export function canAccessAdminPath(pathname: string, role: SiteRole | null | undefined): boolean {
  const route = matchAdminRoute(pathname);
  if (!route || !role) return false;
  return route.roles.includes(role);
}

export function adminNavFor(role: SiteRole): { href: string; label: string; description: string }[] {
  return adminRoutes
    .filter((route) => route.roles.includes(role))
    .map(({ href, label, description }) => ({ href, label, description }));
}
