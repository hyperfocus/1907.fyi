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
  submitVolunteerRequest: boolean;
  moderateVolunteerRequests: boolean;
  organizeOpportunities: boolean;
  signUpForOpportunities: boolean;
  viewOrganizerDashboard: boolean;
  recordVolunteerHours: boolean;
  accessAdminPortal: boolean;
  manageUserRoles: boolean;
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
 * `persistenceAvailable` is true when the public Firebase web config is present so
 * permission helpers can distinguish “backend wired” from “demo-only.” Actual writes
 * are still enforced by Firestore security rules, not by these helpers alone.
 */
export const activeRole: SiteRole = 'member';

export function persistenceAvailable(): boolean {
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
  return persistenceAvailable() && permissionsFor(role).editOfficialListings;
}

export function canAccessAdminPortal(role: SiteRole | null | undefined): boolean {
  if (!role) return false;
  return permissionsFor(role).accessAdminPortal;
}

export function canManageUserRoles(role: SiteRole | null | undefined): boolean {
  if (!role) return false;
  return permissionsFor(role).manageUserRoles;
}

export function adminNavFor(role: SiteRole): { href: string; label: string; description: string }[] {
  const items = [
    {
      href: '/admin/',
      label: 'Overview',
      description: 'Role-aware home for site administration.',
      roles: ['administrator', 'event-publisher', 'volunteer-organizer'] as SiteRole[],
    },
    {
      href: '/admin/calendar/',
      label: 'Calendar',
      description: 'Placeholder for publishing operational calendar events.',
      roles: ['administrator', 'event-publisher'] as SiteRole[],
    },
    {
      href: '/admin/volunteers/',
      label: 'Volunteers',
      description: 'Placeholder for moderating volunteer listings and capacity.',
      roles: ['administrator', 'event-publisher', 'volunteer-organizer'] as SiteRole[],
    },
    {
      href: '/admin/announcements/',
      label: 'Announcements',
      description: 'Placeholder for short-lived operational notices.',
      roles: ['administrator', 'event-publisher'] as SiteRole[],
    },
    {
      href: '/admin/users/',
      label: 'Users',
      description: 'Placeholder for reviewing accounts and assigning roles.',
      roles: ['administrator'] as SiteRole[],
    },
  ];

  return items
    .filter((item) => item.roles.includes(role))
    .map(({ href, label, description }) => ({ href, label, description }));
}
