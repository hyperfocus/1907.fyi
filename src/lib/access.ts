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
}

const roleLabels: Record<SiteRole, string> = {
  administrator: 'Website administrator',
  'event-publisher': 'Authorized event publisher',
  'volunteer-organizer': 'Volunteer organizer',
  member: 'Participating member',
};

/**
 * The live site has no accounts. Every visitor is treated as a member.
 * `permissionsFor` describes who may act once authentication exists.
 * `persistenceAvailable` stays false until a real backend is introduced,
 * so a preview of a role never grants a working control.
 */
export const activeRole: SiteRole = 'member';

export function persistenceAvailable(): false {
  return false;
}

export function permissionsFor(role: SiteRole): RolePermissions {
  const publisher = role === 'administrator' || role === 'event-publisher';
  const organizer = role === 'administrator' || role === 'volunteer-organizer';
  const participant = role === 'member' || organizer;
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
  };
}

export function canEditOfficialListing(role: SiteRole = activeRole): boolean {
  return persistenceAvailable() && permissionsFor(role).editOfficialListings;
}
