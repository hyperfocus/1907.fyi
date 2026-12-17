import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/firebase/config', () => ({
  isFirebaseConfigured: vi.fn(() => false),
}));

import { isFirebaseConfigured } from '../src/lib/firebase/config';
import {
  adminNavFor,
  canAccessAdminPath,
  canAccessAdminPortal,
  calendarPersistenceAvailable,
  canEditOfficialListing,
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

  it('enables calendar and volunteer persistence independently of announcements', () => {
    vi.mocked(isFirebaseConfigured).mockReturnValue(true);
    expect(firebaseConfigured()).toBe(true);
    expect(persistenceAvailable()).toBe(false);
    expect(calendarPersistenceAvailable()).toBe(true);
    expect(volunteerPersistenceAvailable()).toBe(true);
    expect(canEditOfficialListing('event-publisher')).toBe(true);
    expect(canManageCalendarEvents('event-publisher')).toBe(true);
    expect(canManageCalendarEvents('member')).toBe(false);
    expect(canManageVolunteers('volunteer-organizer')).toBe(true);
    expect(canManageVolunteers('event-publisher')).toBe(false);
    expect(canManageVolunteers('member')).toBe(false);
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
    expect(permissionsFor('administrator').manageUserRoles).toBe(true);
  });
});
