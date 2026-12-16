import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/firebase/config', () => ({
  isFirebaseConfigured: vi.fn(() => false),
}));

import { isFirebaseConfigured } from '../src/lib/firebase/config';
import {
  adminNavFor,
  canAccessAdminPortal,
  canEditOfficialListing,
  canManageUserRoles,
  permissionsFor,
  persistenceAvailable,
} from '../src/lib/access';

describe('access helpers', () => {
  afterEach(() => {
    vi.mocked(isFirebaseConfigured).mockReturnValue(false);
  });

  it('keeps persistence off when Firebase is not configured', () => {
    expect(persistenceAvailable()).toBe(false);
    expect(canEditOfficialListing('event-publisher')).toBe(false);
  });

  it('enables persistence helpers when Firebase is configured', () => {
    vi.mocked(isFirebaseConfigured).mockReturnValue(true);
    expect(persistenceAvailable()).toBe(true);
    expect(canEditOfficialListing('event-publisher')).toBe(true);
    expect(canEditOfficialListing('member')).toBe(false);
  });

  it('maps admin portal access to elevated roles only', () => {
    expect(canAccessAdminPortal('member')).toBe(false);
    expect(canAccessAdminPortal('volunteer-organizer')).toBe(true);
    expect(canAccessAdminPortal('event-publisher')).toBe(true);
    expect(canAccessAdminPortal('administrator')).toBe(true);
    expect(canManageUserRoles('event-publisher')).toBe(false);
    expect(canManageUserRoles('administrator')).toBe(true);
  });

  it('filters admin navigation by role', () => {
    const memberNav = adminNavFor('member');
    expect(memberNav).toHaveLength(0);

    const organizerHrefs = adminNavFor('volunteer-organizer').map((item) => item.href);
    expect(organizerHrefs).toContain('/admin/');
    expect(organizerHrefs).toContain('/admin/volunteers/');
    expect(organizerHrefs).not.toContain('/admin/users/');
    expect(organizerHrefs).not.toContain('/admin/calendar/');

    const adminHrefs = adminNavFor('administrator').map((item) => item.href);
    expect(adminHrefs).toContain('/admin/users/');
    expect(permissionsFor('administrator').manageUserRoles).toBe(true);
  });
});
