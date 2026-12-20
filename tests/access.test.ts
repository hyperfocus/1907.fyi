import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/firebase/config', () => ({
  isFirebaseConfigured: vi.fn(() => false),
}));

import { isFirebaseConfigured } from '../src/lib/firebase/config';
import {
  adminNavFor,
  announcementPersistenceAvailable,
  canAccessAdminPath,
  canAccessAdminPortal,
  calendarPersistenceAvailable,
  canEditOfficialListing,
  canManageAnnouncements,
  canManageCalendarEvents,
  canManageUserRoles,
  canManageVolunteers,
  firebaseConfigured,
  matchAdminRoute,
  permissionsFor,
  persistenceAvailable,
  volunteerPersistenceAvailable,
} from '../src/lib/access';

describe('access helpers', () => {
  afterEach(() => {
    vi.mocked(isFirebaseConfigured).mockReturnValue(false);
  });

  it('enables calendar, volunteer, and announcement persistence from Firebase config', () => {
    expect(persistenceAvailable()).toBe(false);
    expect(announcementPersistenceAvailable()).toBe(false);
    expect(canManageAnnouncements('administrator')).toBe(false);

    vi.mocked(isFirebaseConfigured).mockReturnValue(true);
    expect(firebaseConfigured()).toBe(true);
    expect(persistenceAvailable()).toBe(true);
    expect(announcementPersistenceAvailable()).toBe(true);
    expect(calendarPersistenceAvailable()).toBe(true);
    expect(volunteerPersistenceAvailable()).toBe(true);
    expect(canEditOfficialListing('event-publisher')).toBe(true);
    expect(canManageCalendarEvents('event-publisher')).toBe(true);
    expect(canManageCalendarEvents('member')).toBe(false);
    expect(canManageVolunteers('volunteer-organizer')).toBe(true);
    expect(canManageVolunteers('event-publisher')).toBe(false);
    expect(canManageVolunteers('member')).toBe(false);
  });

  it('limits announcement management to administrators', () => {
    vi.mocked(isFirebaseConfigured).mockReturnValue(true);
    expect(canManageAnnouncements('administrator')).toBe(true);
    expect(canManageAnnouncements('event-publisher')).toBe(false);
    expect(canManageAnnouncements('volunteer-organizer')).toBe(false);
    expect(canManageAnnouncements('member')).toBe(false);
    expect(canManageAnnouncements(null)).toBe(false);
    expect(permissionsFor('administrator').manageAnnouncements).toBe(true);
    expect(permissionsFor('event-publisher').manageAnnouncements).toBe(false);
    expect(permissionsFor('volunteer-organizer').manageAnnouncements).toBe(false);

    expect(matchAdminRoute('/admin/announcements/')?.roles).toEqual(['administrator']);
    expect(canAccessAdminPath('/admin/announcements/', 'administrator')).toBe(true);
    expect(canAccessAdminPath('/admin/announcements/', 'event-publisher')).toBe(false);
    expect(canAccessAdminPath('/admin/announcements', 'volunteer-organizer')).toBe(false);
    expect(adminNavFor('event-publisher').map((item) => item.href)).not.toContain('/admin/announcements/');
    expect(adminNavFor('administrator').map((item) => item.href)).toContain('/admin/announcements/');
  });

  it('reports firebaseConfigured from public web config', () => {
    expect(firebaseConfigured()).toBe(false);
    vi.mocked(isFirebaseConfigured).mockReturnValue(true);
    expect(firebaseConfigured()).toBe(true);
  });

  it('maps admin portal access to elevated roles only', () => {
    expect(canAccessAdminPortal('member')).toBe(false);
    expect(canAccessAdminPortal('volunteer-organizer')).toBe(true);
    expect(canAccessAdminPortal('event-publisher')).toBe(true);
    expect(canAccessAdminPortal('administrator')).toBe(true);
    expect(canManageUserRoles('event-publisher')).toBe(false);
    expect(canManageUserRoles('administrator')).toBe(true);
  });

  it('enforces the same role lists for nav and direct routes', () => {
    expect(canAccessAdminPath('/admin/', 'member')).toBe(false);
    expect(canAccessAdminPath('/admin/users/', 'event-publisher')).toBe(false);
    expect(canAccessAdminPath('/admin/calendar/', 'event-publisher')).toBe(true);
    expect(canAccessAdminPath('/admin/users', 'administrator')).toBe(true);

    const organizerHrefs = adminNavFor('volunteer-organizer').map((item) => item.href);
    expect(organizerHrefs).toContain('/admin/');
    expect(organizerHrefs).toContain('/admin/volunteers/');
    expect(organizerHrefs).not.toContain('/admin/users/');
    expect(organizerHrefs).not.toContain('/admin/calendar/');

    for (const href of organizerHrefs) {
      expect(canAccessAdminPath(href, 'volunteer-organizer')).toBe(true);
    }

    expect(canAccessAdminPath('/admin/volunteers/', 'event-publisher')).toBe(false);
    expect(matchAdminRoute('/admin/volunteers/')?.roles).toEqual(['administrator', 'volunteer-organizer']);
    expect(matchAdminRoute('/admin/users/')?.roles).toEqual(['administrator']);
    expect(matchAdminRoute('/admin/organization/')?.roles).toEqual(['administrator']);
    expect(matchAdminRoute('/admin/organization/groups/')?.href).toBe('/admin/organization/');
    expect(canAccessAdminPath('/admin/organization/', 'administrator')).toBe(true);
    expect(canAccessAdminPath('/admin/organization/', 'member')).toBe(false);
    expect(canAccessAdminPath('/admin/organization/', 'event-publisher')).toBe(false);
    expect(adminNavFor('administrator').map((item) => item.href)).toContain('/admin/organization/');
    expect(adminNavFor('event-publisher').map((item) => item.href)).not.toContain('/admin/organization/');
    expect(permissionsFor('administrator').manageUserRoles).toBe(true);
  });
});
