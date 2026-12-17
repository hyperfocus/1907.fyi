import { describe, expect, it } from 'vitest';
import {
  assignableWebsiteRoles,
  isAssignableWebsiteRole,
  permissionChangeSummary,
  roleLabel,
} from '../src/lib/access';

describe('website role helpers', () => {
  it('exposes assignable non-administrator roles only', () => {
    expect(assignableWebsiteRoles).toEqual(['member', 'volunteer-organizer', 'event-publisher']);
    expect(isAssignableWebsiteRole('administrator')).toBe(false);
    expect(isAssignableWebsiteRole('event-publisher')).toBe(true);
    expect(roleLabel('volunteer-organizer')).toContain('Volunteer');
  });

  it('summarizes permission gains and removals from the shared matrix', () => {
    const toPublisher = permissionChangeSummary('member', 'event-publisher');
    expect(toPublisher.gained).toEqual(
      expect.arrayContaining([
        'Publish official calendar events',
        'Create or edit official calendar listings',
        'Open the administrative portal',
      ]),
    );
    expect(toPublisher.removed).toEqual(expect.arrayContaining(['Submit a volunteer request']));

    const demote = permissionChangeSummary('event-publisher', 'member');
    expect(demote.removed).toEqual(
      expect.arrayContaining([
        'Publish official calendar events',
        'Open the administrative portal',
      ]),
    );
    expect(demote.gained).toEqual(expect.arrayContaining(['Submit a volunteer request']));
  });
});
