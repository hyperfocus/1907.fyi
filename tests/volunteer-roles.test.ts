import { describe, expect, it } from 'vitest';
import {
  GENERAL_ROLE_ID,
  VOLUNTEER_TIMEZONE,
  hasNamedRoles,
  isVolunteerRoleId,
  opportunityRoles,
  registrationRoleId,
  roleNameFor,
  staffingSummary,
  type RoleCountsSource,
} from '../src/lib/volunteers/types';
import {
  VolunteerRoleChangeError,
  normalizeVolunteerDetails,
  parseVolunteerOpportunityInput,
  planOpportunityRoles,
  roleIdFromName,
  toOpportunityFirestorePayload,
} from '../src/lib/volunteers/validate';

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Friday Night Kitchen',
    description: 'Cook, prepare, serve and clean up for Friday dinner.',
    kind: 'preparation',
    origin: 'independent',
    startDate: '2027-03-19',
    endDate: null,
    timeKnown: true,
    startTime: '16:00',
    endTime: '20:00',
    location: 'Lodge kitchen',
    timezone: VOLUNTEER_TIMEZONE,
    skills: null,
    volunteersRequested: 11,
    status: 'open',
    cancellationNotice: null,
    contactVisibility: 'none',
    contactLabel: null,
    demonstration: false,
    sourceUrl: null,
    sourceType: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    relatedCalendarEventId: null,
    ...overrides,
  };
}

const kitchenRoles = [
  { name: 'Cook', capacity: 2 },
  { name: 'Food preparation', description: 'Chop and plate.', capacity: 3 },
  { name: 'Server', capacity: 4 },
  { name: 'Cleanup', capacity: 2 },
];

function existing(overrides: Partial<RoleCountsSource> = {}): RoleCountsSource {
  return {
    volunteersRequested: 11,
    confirmedCount: 3,
    roles: {
      cook: { name: 'Cook', description: null, capacity: 2, order: 0 },
      'food-preparation': { name: 'Food preparation', description: null, capacity: 3, order: 1 },
      server: { name: 'Server', description: null, capacity: 4, order: 2 },
      cleanup: { name: 'Cleanup', description: null, capacity: 2, order: 3 },
    },
    roleConfirmed: { cook: 2, server: 1 },
    ...overrides,
  };
}

describe('volunteer roles: input validation', () => {
  it('accepts roles whose capacities add up to the volunteers needed', () => {
    const input = parseVolunteerOpportunityInput(baseInput({ roles: kitchenRoles }));
    expect(input.roles).toHaveLength(4);
  });

  it('refuses a total that does not match the roles', () => {
    expect(() => parseVolunteerOpportunityInput(baseInput({ roles: kitchenRoles, volunteersRequested: 10 }))).toThrow(
      /total of the roles/,
    );
  });

  it('refuses duplicate role names, more than six roles and empty names', () => {
    expect(() =>
      parseVolunteerOpportunityInput(
        baseInput({ roles: [{ name: 'Cook', capacity: 1 }, { name: ' cook ', capacity: 1 }], volunteersRequested: 2 }),
      ),
    ).toThrow(/different name/);
    const seven = Array.from({ length: 7 }, (_, i) => ({ name: `Role ${i}`, capacity: 1 }));
    expect(() => parseVolunteerOpportunityInput(baseInput({ roles: seven, volunteersRequested: 7 }))).toThrow();
    expect(() =>
      parseVolunteerOpportunityInput(baseInput({ roles: [{ name: '  ', capacity: 1 }], volunteersRequested: 1 })),
    ).toThrow();
  });

  it('refuses personal contact details in role descriptions and details', () => {
    expect(() =>
      parseVolunteerOpportunityInput(
        baseInput({ roles: [{ name: 'Cook', description: 'Call 360-555-0100', capacity: 11 }] }),
      ),
    ).toThrow(/email address or phone number/);
    expect(() =>
      parseVolunteerOpportunityInput(baseInput({ details: { instructions: 'Email chef@example.com first.' } })),
    ).toThrow(/email address or phone number/);
  });

  it('accepts a standing committee or local group sponsor and refuses anything else', () => {
    expect(parseVolunteerOpportunityInput(baseInput({ groupId: 'activities' })).groupId).toBe('activities');
    expect(parseVolunteerOpportunityInput(baseInput({ groupId: 'local-kitchen-crew' })).groupId).toBe(
      'local-kitchen-crew',
    );
    expect(() => parseVolunteerOpportunityInput(baseInput({ groupId: 'Kitchen Crew' }))).toThrow();
  });

  it('stores trimmed details and drops empty ones', () => {
    expect(normalizeVolunteerDetails({ tasks: '  Cook dinner. ', dress: '   ', age: null })).toEqual({
      tasks: 'Cook dinner.',
    });
    expect(normalizeVolunteerDetails({ dress: ' ' })).toBeNull();
    expect(normalizeVolunteerDetails(null)).toBeNull();
  });
});

describe('volunteer roles: planning a save', () => {
  it('gives a simple opportunity one general role', () => {
    const planned = planOpportunityRoles({ volunteersRequested: 4 }, null);
    expect(planned).toEqual({
      roles: { [GENERAL_ROLE_ID]: { name: 'General volunteer', description: null, capacity: 4, order: 0 } },
      roleConfirmed: {},
    });
  });

  it('creates ids from role names and keeps them unique', () => {
    const planned = planOpportunityRoles(
      { volunteersRequested: 3, roles: [{ name: 'Server', capacity: 2 }, { name: 'Server!', capacity: 1 }] },
      null,
      () => 'x1',
    );
    expect(Object.keys(planned.roles)).toEqual(['server', 'server-x1']);
    expect(planned.roles.server!.order).toBe(0);
  });

  it('keeps confirmed counts from the stored record, never the form', () => {
    const planned = planOpportunityRoles(
      {
        volunteersRequested: 12,
        roles: [
          { id: 'cook', name: 'Grill cook', capacity: 3 },
          { id: 'food-preparation', name: 'Food preparation', capacity: 3 },
          { id: 'server', name: 'Server', capacity: 4 },
          { id: 'cleanup', name: 'Cleanup', capacity: 2 },
        ],
      },
      existing(),
    );
    expect(planned.roleConfirmed).toEqual({ cook: 2, server: 1 });
    expect(planned.roles.cook!.name).toBe('Grill cook');
  });

  it('refuses removing a role with confirmed volunteers but allows removing an empty one', () => {
    expect(() =>
      planOpportunityRoles(
        { volunteersRequested: 9, roles: [{ id: 'food-preparation', name: 'Food preparation', capacity: 3 }, { id: 'server', name: 'Server', capacity: 4 }, { id: 'cleanup', name: 'Cleanup', capacity: 2 }] },
        existing(),
      ),
    ).toThrow(VolunteerRoleChangeError);
    const planned = planOpportunityRoles(
      { volunteersRequested: 6, roles: [{ id: 'cook', name: 'Cook', capacity: 2 }, { id: 'server', name: 'Server', capacity: 4 }] },
      existing(),
    );
    expect(Object.keys(planned.roles)).toEqual(['cook', 'server']);
  });

  it('refuses a capacity below the confirmed count', () => {
    expect(() =>
      planOpportunityRoles(
        { volunteersRequested: 10, roles: [{ id: 'cook', name: 'Cook', capacity: 1 }, { id: 'food-preparation', name: 'Food preparation', capacity: 3 }, { id: 'server', name: 'Server', capacity: 4 }, { id: 'cleanup', name: 'Cleanup', capacity: 2 }] },
        existing(),
      ),
    ).toThrow(/already has 2 confirmed volunteers/);
  });

  it('refuses a role id that no longer exists (stale form)', () => {
    expect(() =>
      planOpportunityRoles({ volunteersRequested: 2, roles: [{ id: 'dishes', name: 'Dishes', capacity: 2 }] }, existing({ roleConfirmed: {}, confirmedCount: 0 })),
    ).toThrow(/Reload/);
  });

  it('converts a record saved before roles, keeping its volunteers in the general role', () => {
    const legacy = { volunteersRequested: 4, confirmedCount: 2 };
    expect(planOpportunityRoles({ volunteersRequested: 5 }, legacy)).toEqual({
      roles: { general: { name: 'General volunteer', description: null, capacity: 5, order: 0 } },
      roleConfirmed: { general: 2 },
    });
    expect(() => planOpportunityRoles({ volunteersRequested: 1 }, legacy)).toThrow(VolunteerRoleChangeError);
    const split = planOpportunityRoles(
      { volunteersRequested: 5, roles: [{ id: 'general', name: 'Helpers', capacity: 3 }, { name: 'Cook', capacity: 2 }] },
      legacy,
    );
    expect(split.roleConfirmed).toEqual({ general: 2 });
    expect(Object.keys(split.roles)).toEqual(['general', 'cook']);
  });

  it('needs role input to edit an opportunity with several roles', () => {
    expect(() => planOpportunityRoles({ volunteersRequested: 11 }, existing())).toThrow(/several roles/);
  });

  it('writes roles, counts, sponsor, scope and details into the payload', () => {
    const input = parseVolunteerOpportunityInput(
      baseInput({ roles: kitchenRoles, groupId: 'activities', serviceScope: 'community', details: { dress: 'Aprons provided.' } }),
    );
    const payload = toOpportunityFirestorePayload(input, { createdAt: 't0', updatedAt: 't1' }, 0, {
      roles: planOpportunityRoles(input, null),
    });
    expect(Object.keys(payload.roles ?? {})).toEqual(['cook', 'food-preparation', 'server', 'cleanup']);
    expect(payload.roleConfirmed).toEqual({});
    expect(payload.groupId).toBe('activities');
    expect(payload.serviceScope).toBe('community');
    expect(payload.details).toEqual({ dress: 'Aprons provided.' });
  });
});

describe('volunteer roles: views and staffing', () => {
  it('orders roles and reports remaining places', () => {
    const roles = opportunityRoles(existing());
    expect(roles.map((role) => [role.id, role.confirmed, role.remaining, role.full])).toEqual([
      ['cook', 2, 0, true],
      ['food-preparation', 0, 3, false],
      ['server', 1, 3, false],
      ['cleanup', 0, 2, false],
    ]);
  });

  it('treats a record saved before roles as one general role', () => {
    const roles = opportunityRoles({ volunteersRequested: 4, confirmedCount: 1 });
    expect(roles).toEqual([
      { id: 'general', name: 'General volunteer', description: null, capacity: 4, confirmed: 1, remaining: 3, full: false },
    ]);
    expect(registrationRoleId({ roleId: null })).toBe('general');
    expect(registrationRoleId({})).toBe('general');
    expect(roleNameFor(existing(), 'server')).toBe('Server');
    expect(roleNameFor(existing(), 'gone')).toBeNull();
  });

  it('summarizes staffing without identities', () => {
    const summary = staffingSummary(existing());
    expect(summary.needed).toBe(11);
    expect(summary.confirmed).toBe(3);
    expect(summary.remaining).toBe(8);
    expect(summary.fullyStaffed.map((role) => role.id)).toEqual(['cook']);
    expect(summary.understaffed.map((role) => role.id)).toEqual(['food-preparation', 'server', 'cleanup']);
    expect(JSON.stringify(summary)).not.toMatch(/uid|displayName|email/i);
  });

  it('shows role names for several roles or one named role, but not for the general role', () => {
    expect(hasNamedRoles(existing())).toBe(true);
    expect(hasNamedRoles({ volunteersRequested: 4, confirmedCount: 0 })).toBe(false);
    const single = (id: string, name: string): RoleCountsSource => ({
      volunteersRequested: 4,
      confirmedCount: 0,
      roles: { [id]: { name, description: null, capacity: 4, order: 0 } },
      roleConfirmed: {},
    });
    expect(hasNamedRoles(single('general', 'General volunteer'))).toBe(false);
    expect(hasNamedRoles(single('general-volunteer', ' general Volunteer '))).toBe(false);
    expect(hasNamedRoles(single('grill-cook', 'Grill cook'))).toBe(true);
    expect(hasNamedRoles(single('general', 'Helpers'))).toBe(true);
  });

  it('leaves out malformed roles and never reads inherited keys', () => {
    const roles = JSON.parse(
      '{"__proto__": {"name": "Injected", "description": null, "capacity": 9, "order": 0},' +
        ' "Cook": {"name": "Upper", "description": null, "capacity": 1, "order": 0},' +
        ' "server": {"name": "Server", "description": null, "capacity": 2, "order": 1},' +
        ' "cook": {"name": "Cook", "description": null, "capacity": 2, "order": "0"},' +
        ' "prep": {"name": "Prep", "description": 5, "capacity": 2, "order": 0},' +
        ' "dishes": {"name": "Dishes", "description": null, "capacity": 1.5, "order": 2},' +
        ' "bar": "Bar"}',
    ) as RoleCountsSource['roles'];
    const roleConfirmed = JSON.parse('{"__proto__": 5, "server": 1, "cook": -2}') as Record<string, number>;
    const view = opportunityRoles({ volunteersRequested: 4, confirmedCount: 1, roles, roleConfirmed });
    expect(view.map((role) => [role.id, role.confirmed])).toEqual([
      ['server', 1],
      ['cook', 0],
    ]);
    expect(opportunityRoles({ volunteersRequested: 4, confirmedCount: 1, roles: { constructor: {} } as never })).toEqual([
      { id: 'general', name: 'General volunteer', description: null, capacity: 4, confirmed: 1, remaining: 3, full: false },
    ]);
    expect(roleNameFor(existing(), 'constructor')).toBeNull();
    expect(roleNameFor(existing(), '__proto__')).toBeNull();
  });
});

describe('volunteer roles: ids', () => {
  it('accepts lowercase words joined by hyphens within 40 characters', () => {
    expect(isVolunteerRoleId('food-preparation')).toBe(true);
    expect(isVolunteerRoleId('c'.repeat(40))).toBe(true);
    for (const bad of ['c'.repeat(41), 'Cook', 'cook_1', '-cook', 'cook-', 'a--b', '__proto__', 'constructor ', '', 7]) {
      expect(isVolunteerRoleId(bad)).toBe(false);
    }
  });

  it('always generates a valid, unused id', () => {
    const taken = new Set(['server']);
    expect(roleIdFromName('Server', taken, () => '')).toBe('server-1');
    taken.add('server-1');
    expect(roleIdFromName('Server', taken, () => '')).toBe('server-2');
    expect(roleIdFromName('Server', taken, () => '.A_')).toBe('server-a');
    expect(roleIdFromName('!!!', new Set(), () => 'x')).toBe('role');
    const long = roleIdFromName('x'.repeat(80), new Set(['x'.repeat(30)]), () => 'abcdefghijklmnop');
    expect(isVolunteerRoleId(long)).toBe(true);
    expect(long).toBe(`${'x'.repeat(30)}-abcdefgh`);
  });

  it('refuses a malformed role id when planning a save', () => {
    expect(() =>
      planOpportunityRoles({ volunteersRequested: 1, roles: [{ id: '__proto__', name: 'Cook', capacity: 1 }] }, null),
    ).toThrow(VolunteerRoleChangeError);
    expect(() =>
      parseVolunteerOpportunityInput(baseInput({ volunteersRequested: 1, roles: [{ id: 'C'.repeat(3), name: 'Cook', capacity: 1 }] })),
    ).toThrow();
  });
});
