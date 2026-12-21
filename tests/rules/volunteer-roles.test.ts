import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registrationClosesAtDate } from '../../src/lib/volunteers/schedule';
import { VOLUNTEER_TIMEZONE } from '../../src/lib/volunteers/types';

const PROJECT_ID = 'demo-1907-fyi';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

type Data = Record<string, unknown>;
type Roles = Record<string, Data>;

function profile(uid: string, role: string): Data {
  const now = Timestamp.now();
  return {
    uid,
    email: `${uid}@example.com`,
    displayName: uid,
    photoURL: null,
    role,
    createdAt: now,
    updatedAt: now,
  };
}

/** Cook 2, Food preparation 3, Server 4, Cleanup 1. */
function kitchenRoles(): Roles {
  return {
    cook: { name: 'Cook', description: null, capacity: 2, order: 0 },
    prep: { name: 'Food preparation', description: 'Chop and plate.', capacity: 3, order: 1 },
    server: { name: 'Server', description: null, capacity: 4, order: 2 },
    cleanup: { name: 'Cleanup', description: null, capacity: 1, order: 3 },
  };
}

function opportunity(overrides: Data = {}): Data {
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
    volunteersRequested: 10,
    confirmedCount: 0,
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
    groupId: null,
    serviceScope: 'lodge',
    details: { tasks: 'Cook and serve dinner.', dress: 'Closed-toe shoes.' },
    roles: kitchenRoles(),
    roleConfirmed: {},
    registrationClosesAt: Timestamp.fromDate(
      registrationClosesAtDate({
        startDate: '2027-03-19',
        endDate: null,
        timeKnown: true,
        endTime: '20:00',
        timezone: VOLUNTEER_TIMEZONE,
      }),
    ),
    hasRegistrationHistory: false,
    ...overrides,
  };
}

function legacyOpportunity(overrides: Data = {}): Data {
  const legacy = opportunity({ volunteersRequested: 3, ...overrides });
  delete legacy.roles;
  delete legacy.roleConfirmed;
  delete legacy.groupId;
  delete legacy.serviceScope;
  delete legacy.details;
  return legacy;
}

describe('volunteer roles and sponsors', () => {
  let env: RulesTestEnvironment;
  let auditSeq = 0;
  const nextAudit = () => `audit-${++auditSeq}`;
  const as = (uid: string): Firestore => env.authenticatedContext(uid).firestore() as unknown as Firestore;
  const anon = (): Firestore => env.unauthenticatedContext().firestore() as unknown as Firestore;

  beforeAll(async () => {
    env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
  }, 60_000);

  afterAll(async () => {
    await env.cleanup();
  });

  beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/organizer'), profile('organizer', 'volunteer-organizer'));
      await setDoc(doc(db, 'users/member-a'), profile('member-a', 'member'));
      await setDoc(doc(db, 'users/member-b'), profile('member-b', 'member'));
      await setDoc(doc(db, 'users/coordinator'), profile('coordinator', 'member'));
      await setDoc(doc(db, 'organizationPublicGroups/local-kitchen-crew'), {
        groupId: 'local-kitchen-crew',
        visibleUntil: '2099-01-01',
      });
      await setDoc(doc(db, 'organizationPublicGroups/local-old-crew'), {
        groupId: 'local-old-crew',
        visibleUntil: '2000-01-01',
      });
    });
  });

  function create(db: Firestore, id: string, data: Data) {
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerAudits/${id}`), {
      opportunityId: id,
      action: 'create',
      at: serverTimestamp(),
      byUid: 'organizer',
      summary: 'Created opportunity.',
      beforeStatus: null,
      afterStatus: data.status,
      registrationUid: null,
      registrationStatus: null,
    });
    batch.set(doc(db, `volunteerOpportunityPrivate/${id}`), {
      opportunityId: id,
      createdByUid: 'organizer',
      updatedByUid: 'organizer',
      lastAuditId: id,
      organizerContactLabel: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `volunteerOpportunities/${id}`), {
      ...data,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return batch.commit();
  }

  /** `audit` overrides fields of the paired update audit; `null` leaves the audit out. */
  function update(db: Firestore, id: string, before: Data, after: Data, byUid = 'organizer', audit: Data | null = {}) {
    const auditId = nextAudit();
    const batch = writeBatch(db);
    if (audit) {
      batch.set(doc(db, `volunteerAudits/${auditId}`), {
        opportunityId: id,
        action: 'update',
        at: serverTimestamp(),
        byUid,
        summary: 'Updated opportunity.',
        beforeStatus: before.status,
        afterStatus: after.status,
        registrationUid: null,
        registrationStatus: null,
        ...audit,
      });
    }
    batch.update(doc(db, `volunteerOpportunityPrivate/${id}`), {
      updatedByUid: byUid,
      lastAuditId: auditId,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, `volunteerOpportunities/${id}`), {
      ...after,
      createdAt: before.createdAt,
      updatedAt: serverTimestamp(),
    });
    return batch.commit();
  }

  function confirmedIn(data: Data, roleId: string): number {
    return Number((data.roleConfirmed as Record<string, number> | undefined)?.[roleId] ?? 0);
  }

  /** Mirrors registerForOpportunity: the registration names the role whose count moves. */
  function register(
    db: Firestore,
    uid: string,
    id: string,
    before: Data,
    roleId: string | null,
    options: { countedRole?: string | null; registrationExists?: boolean } = {},
  ) {
    const auditId = nextAudit();
    const nextCount = Number(before.confirmedCount) + 1;
    const nextStatus = nextCount >= Number(before.volunteersRequested) ? 'filled' : 'open';
    const counted = options.countedRole === undefined ? roleId : options.countedRole;
    const batch = writeBatch(db);
    const registration: Data = {
      opportunityId: id,
      uid,
      status: 'confirmed',
      displayName: uid,
      roleId,
      lastAuditId: auditId,
      updatedAt: serverTimestamp(),
    };
    if (options.registrationExists) {
      batch.update(doc(db, `volunteerOpportunities/${id}/registrations/${uid}`), registration);
    } else {
      batch.set(doc(db, `volunteerOpportunities/${id}/registrations/${uid}`), {
        ...registration,
        createdAt: serverTimestamp(),
      });
    }
    batch.update(doc(db, `volunteerOpportunities/${id}`), {
      confirmedCount: nextCount,
      status: nextStatus,
      hasRegistrationHistory: true,
      updatedAt: serverTimestamp(),
      ...(counted ? { [`roleConfirmed.${counted}`]: confirmedIn(before, counted) + 1 } : {}),
    });
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId: id,
      action: 'register',
      at: serverTimestamp(),
      byUid: uid,
      summary: 'Registration confirmed.',
      beforeStatus: before.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'confirmed',
    });
    return batch.commit();
  }

  function cancel(
    db: Firestore,
    uid: string,
    id: string,
    before: Data,
    countedRole: string | null,
    options: { keepZero?: boolean } = {},
  ) {
    const auditId = nextAudit();
    const nextCount = Number(before.confirmedCount) - 1;
    const nextStatus = before.status === 'cancelled' ? 'cancelled' : 'open';
    const left = countedRole ? confirmedIn(before, countedRole) - 1 : 0;
    const batch = writeBatch(db);
    batch.update(doc(db, `volunteerOpportunities/${id}/registrations/${uid}`), {
      status: 'cancelled',
      lastAuditId: auditId,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, `volunteerOpportunities/${id}`), {
      confirmedCount: nextCount,
      status: nextStatus,
      updatedAt: serverTimestamp(),
      ...(countedRole
        ? { [`roleConfirmed.${countedRole}`]: left > 0 || options.keepZero ? left : deleteField() }
        : {}),
    });
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId: id,
      action: 'cancel-registration',
      at: serverTimestamp(),
      byUid: uid,
      summary: 'Registration cancelled.',
      beforeStatus: before.status,
      afterStatus: nextStatus,
      registrationUid: uid,
      registrationStatus: 'cancelled',
    });
    return batch.commit();
  }

  async function stored(id: string): Promise<Data> {
    let data: Data = {};
    await env.withSecurityRulesDisabled(async (context) => {
      data = (await getDoc(doc(context.firestore(), `volunteerOpportunities/${id}`))).data() as Data;
    });
    return data;
  }

  async function seed(id: string, data: Data) {
    await assertSucceeds(create(as('organizer'), id, data));
    return stored(id);
  }

  describe('creating opportunities with roles', () => {
    it('accepts a kitchen opportunity with four roles whose capacities add up', async () => {
      const data = await seed('kitchen', opportunity());
      expect(Object.keys(data.roles as Data).sort()).toEqual(['cleanup', 'cook', 'prep', 'server']);
      const listed = await getDocs(
        query(collection(anon(), 'volunteerOpportunities'), where('status', '==', 'open')),
      );
      expect(listed.docs.map((row) => row.id)).toEqual(['kitchen']);
    });

    it('accepts six roles', async () => {
      const roles = Object.fromEntries(
        Array.from({ length: 6 }, (_, i) => [`r${i}`, { name: `Role ${i}`, description: null, capacity: 2, order: i }]),
      );
      await assertSucceeds(create(as('organizer'), 'six', opportunity({ volunteersRequested: 12, roles })));
    });

    it('refuses capacities that do not add up to the volunteers needed', async () => {
      await assertFails(create(as('organizer'), 'bad-sum', opportunity({ volunteersRequested: 9 })));
    });

    it('refuses a new opportunity that claims confirmed volunteers', async () => {
      await assertFails(create(as('organizer'), 'claims', opportunity({ roleConfirmed: { cook: 1 } })));
      await assertFails(
        create(as('organizer'), 'claims-total', opportunity({ roleConfirmed: { cook: 1 }, confirmedCount: 1 })),
      );
    });

    it('refuses malformed role maps', async () => {
      const organizer = as('organizer');
      await assertFails(create(organizer, 'r-empty', opportunity({ roles: {} })));
      await assertFails(create(organizer, 'r-no-counts', opportunity({ roleConfirmed: null })));
      await assertFails(create(organizer, 'r-counts-only', { ...legacyOpportunity(), roleConfirmed: {} }));
      await assertFails(
        create(organizer, 'r-extra', opportunity({
          volunteersRequested: 1,
          roles: { cook: { name: 'Cook', capacity: 1, order: 0, email: 'cook@example.com' } },
        })),
      );
      await assertFails(
        create(organizer, 'r-zero', opportunity({
          volunteersRequested: 1,
          roles: {
            cook: { name: 'Cook', capacity: 0, order: 0 },
            prep: { name: 'Prep', capacity: 1, order: 1 },
          },
        })),
      );
      await assertFails(
        create(organizer, 'r-name', opportunity({
          volunteersRequested: 1,
          roles: { cook: { name: 7, capacity: 1, order: 0 } },
        })),
      );
      const seven = Object.fromEntries(
        Array.from({ length: 7 }, (_, i) => [`r${i}`, { name: `Role ${i}`, capacity: 1, order: i }]),
      );
      await assertFails(create(organizer, 'r-seven', opportunity({ volunteersRequested: 7, roles: seven })));
    });

    it('validates service scope and details', async () => {
      const organizer = as('organizer');
      await assertFails(create(organizer, 'scope', opportunity({ serviceScope: 'national' })));
      await assertFails(create(organizer, 'details-key', opportunity({ details: { notes: 'x' } })));
      await assertSucceeds(create(organizer, 'details-none', opportunity({ details: null, serviceScope: null })));
    });

    it('creates, signs up for, edits every role and detail of, and cancels the largest opportunity at its limits', async () => {
      const organizer = as('organizer');
      const ids = Array.from({ length: 6 }, (_, i) => `role-${i}-${'x'.repeat(33)}`);
      const detailKeys = ['tasks', 'physical', 'age', 'supplies', 'dress', 'instructions'];
      const rolesWith = (fill: string, first: number, reverse: boolean): Roles =>
        Object.fromEntries(
          ids.map((id, i) => [
            id,
            {
              name: `${i}${fill.repeat(79)}`,
              description: fill.repeat(500),
              capacity: i === 0 ? first : 1,
              order: reverse ? 5 - i : i,
            },
          ]),
        );
      const detailsWith = (fill: string) => Object.fromEntries(detailKeys.map((key) => [key, fill.repeat(1000)]));
      const largest = opportunity({
        volunteersRequested: 500,
        roles: rolesWith('a', 495, false),
        details: detailsWith('a'),
        groupId: 'local-kitchen-crew',
        serviceScope: 'community',
      });

      // Authorized creation, with its audit and private document, at every limit.
      await assertSucceeds(create(organizer, 'largest', largest));
      let before = await stored('largest');
      await assertSucceeds(register(as('member-a'), 'member-a', 'largest', before, ids[5]!));
      before = await stored('largest');
      expect(confirmedIn(before, ids[5]!)).toBe(1);

      // One organizer save rewrites all six roles (names, descriptions, capacities, orders) and every detail.
      const edited = {
        ...before,
        title: 'Friday Night Kitchen (revised)',
        volunteersRequested: 499,
        roles: rolesWith('b', 494, true),
        details: detailsWith('b'),
      };
      await assertSucceeds(update(organizer, 'largest', before, edited));
      const after = await stored('largest');
      expect(after.roles).toEqual(edited.roles);
      expect(after.details).toEqual(edited.details);
      expect(after.roleConfirmed).toEqual({ [ids[5]!]: 1 });
      expect(after.confirmedCount).toBe(1);

      // The same full rewrite is refused when it would squeeze out a confirmed volunteer…
      const squeezed = rolesWith('c', 495, false);
      squeezed[ids[5]!] = { ...squeezed[ids[5]!]!, capacity: 0 };
      await assertFails(update(organizer, 'largest', after, { ...after, roles: squeezed, details: detailsWith('c') }));
      // …or rewrite the confirmed counts…
      await assertFails(
        update(organizer, 'largest', after, {
          ...after,
          roles: rolesWith('c', 494, false),
          details: detailsWith('c'),
          roleConfirmed: { [ids[0]!]: 1 },
        }),
      );
      // …or when its audit is missing or does not match this organizer, time, opportunity or status.
      const rewrite = { ...after, roles: rolesWith('c', 494, false), details: detailsWith('c') };
      await assertFails(update(organizer, 'largest', after, rewrite, 'organizer', null));
      await assertFails(update(organizer, 'largest', after, rewrite, 'organizer', { opportunityId: 'kitchen' }));
      await assertFails(update(organizer, 'largest', after, rewrite, 'organizer', { byUid: 'member-a' }));
      await assertFails(update(organizer, 'largest', after, rewrite, 'organizer', { afterStatus: 'cancelled' }));
      await assertFails(update(organizer, 'largest', after, rewrite, 'organizer', { at: new Date(0) }));
      expect(await stored('largest')).toEqual(after);

      await assertSucceeds(cancel(as('member-a'), 'member-a', 'largest', after, ids[5]!));
      const released = await stored('largest');
      expect(released.roleConfirmed).toEqual({});
      expect(released.confirmedCount).toBe(0);
    });

    it('refuses role ids that are not lowercase words joined by hyphens', async () => {
      const organizer = as('organizer');
      const single = (id: string) =>
        opportunity({ volunteersRequested: 1, roles: { [id]: { name: 'Cook', description: null, capacity: 1, order: 0 } } });
      await assertFails(create(organizer, 'id-upper', single('Cook')));
      await assertFails(create(organizer, 'id-underscore', single('cook_1')));
      await assertFails(create(organizer, 'id-leading', single('-cook')));
      await assertFails(create(organizer, 'id-proto', single('proto__')));
      await assertFails(create(organizer, 'id-long', single('c'.repeat(41))));
      await assertSucceeds(create(organizer, 'id-ok', single('c'.repeat(40))));
    });

    it('refuses role fields of the wrong type or length', async () => {
      const organizer = as('organizer');
      const single = (role: Data) => opportunity({ volunteersRequested: 1, roles: { cook: role } });
      const base = { name: 'Cook', description: null, capacity: 1, order: 0 };
      await assertFails(create(organizer, 'name-empty', single({ ...base, name: '' })));
      await assertFails(create(organizer, 'name-long', single({ ...base, name: 'n'.repeat(81) })));
      await assertFails(create(organizer, 'desc-long', single({ ...base, description: 'd'.repeat(501) })));
      await assertFails(create(organizer, 'desc-type', single({ ...base, description: 7 })));
      await assertFails(create(organizer, 'cap-type', single({ ...base, capacity: 1.5 })));
      await assertFails(create(organizer, 'cap-string', single({ ...base, capacity: '1' })));
      await assertFails(create(organizer, 'cap-zero', opportunity({ volunteersRequested: 1, roles: {
        cook: { ...base, capacity: 0 },
        prep: { ...base, name: 'Prep', capacity: 1, order: 1 },
      } })));
      await assertFails(create(organizer, 'role-type', opportunity({ volunteersRequested: 1, roles: { cook: 'Cook' } })));
      await assertFails(
        create(organizer, 'cap-high', opportunity({
          volunteersRequested: 500,
          roles: { cook: { ...base, capacity: 501 }, prep: { ...base, name: 'Prep', capacity: -1, order: 1 } },
        })),
      );
    });

    it('refuses role orders that are missing, fractional or outside 0..n-1', async () => {
      const organizer = as('organizer');
      const pair = (cookOrder: unknown, prepOrder: unknown) =>
        opportunity({
          volunteersRequested: 2,
          roles: {
            cook: { name: 'Cook', description: null, capacity: 1, order: cookOrder },
            prep: { name: 'Prep', description: null, capacity: 1, order: prepOrder },
          },
        });
      await assertFails(create(organizer, 'order-range', pair(0, 2)));
      await assertFails(create(organizer, 'order-negative', pair(-1, 0)));
      await assertFails(create(organizer, 'order-wrapped', pair(-6, 0)));
      await assertFails(create(organizer, 'order-fraction', pair(0.5, 1)));
      await assertFails(create(organizer, 'order-type', pair('0', 1)));
      const { order: _omitted, ...noOrder } = { name: 'Cook', description: null, capacity: 1, order: 0 };
      await assertFails(create(organizer, 'order-missing', opportunity({ volunteersRequested: 1, roles: { cook: noOrder } })));
      await assertSucceeds(create(organizer, 'order-ok', pair(1, 0)));
    });

    it('refuses an organizer update with a malformed role', async () => {
      const before = await seed('kitchen', opportunity());
      const outOfRange = kitchenRoles();
      outOfRange.server = { ...outOfRange.server, order: 4 };
      await assertFails(update(as('organizer'), 'kitchen', before, { ...before, roles: outOfRange }));
      const longName = kitchenRoles();
      longName.cook = { ...longName.cook, name: 'n'.repeat(81) };
      await assertFails(update(as('organizer'), 'kitchen', before, { ...before, roles: longName }));
      await assertFails(
        update(as('organizer'), 'kitchen', before, { ...before, details: { tasks: 'v'.repeat(1001) } }),
      );
    });

    it('refuses details that are not short text', async () => {
      const organizer = as('organizer');
      await assertFails(create(organizer, 'detail-long', opportunity({ details: { tasks: 'v'.repeat(1001) } })));
      await assertFails(create(organizer, 'detail-number', opportunity({ details: { age: 18 } })));
      await assertFails(create(organizer, 'detail-map', opportunity({ details: { dress: { shoes: 'closed' } } })));
      await assertFails(create(organizer, 'details-type', opportunity({ details: 'Cook and serve.' })));
    });
  });

  describe('sponsors', () => {
    it('accepts a standing committee or a local group with a current public profile', async () => {
      const organizer = as('organizer');
      await assertSucceeds(create(organizer, 'standing', opportunity({ groupId: 'activities' })));
      await assertSucceeds(create(organizer, 'local', opportunity({ groupId: 'local-kitchen-crew' })));
    });

    it('refuses unknown, lapsed or unpublished groups', async () => {
      const organizer = as('organizer');
      await assertFails(create(organizer, 'unknown', opportunity({ groupId: 'not-a-committee' })));
      await assertFails(create(organizer, 'lapsed', opportunity({ groupId: 'local-old-crew' })));
      await assertFails(create(organizer, 'missing', opportunity({ groupId: 'local-hidden-crew' })));
    });

    it('keeps a sponsor whose profile lapsed later but refuses switching to one', async () => {
      const before = await seed('kitchen', opportunity({ groupId: 'local-kitchen-crew' }));
      await env.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'organizationPublicGroups/local-kitchen-crew'), {
          groupId: 'local-kitchen-crew',
          visibleUntil: '2000-01-01',
        });
      });
      await assertSucceeds(update(as('organizer'), 'kitchen', before, { ...before, title: 'Friday Night Kitchen crew' }));
      const after = await stored('kitchen');
      await assertFails(update(as('organizer'), 'kitchen', after, { ...after, groupId: 'local-old-crew' }));
      await assertSucceeds(update(as('organizer'), 'kitchen', after, { ...after, groupId: 'activities' }));
    });

    it('lists only a group’s open opportunities for the committee page', async () => {
      await seed('kitchen', opportunity({ groupId: 'activities' }));
      await seed('draft', opportunity({ groupId: 'activities', status: 'draft' }));
      await seed('other', opportunity({ groupId: 'membership' }));
      const rows = await getDocs(
        query(
          collection(anon(), 'volunteerOpportunities'),
          where('groupId', '==', 'activities'),
          where('status', 'in', ['open', 'filled']),
          where('registrationClosesAt', '>=', Timestamp.now()),
          orderBy('registrationClosesAt', 'asc'),
          limit(20),
        ),
      );
      expect(rows.docs.map((row) => row.id)).toEqual(['kitchen']);
      await assertFails(
        getDocs(query(collection(anon(), 'volunteerOpportunities'), where('groupId', '==', 'activities'))),
      );
    });
  });

  describe('member registration by role', () => {
    it('counts a registration in the chosen role and refuses a full role', async () => {
      let before = await seed('kitchen', opportunity());
      await assertSucceeds(register(as('member-a'), 'member-a', 'kitchen', before, 'cleanup'));
      before = await stored('kitchen');
      expect(before.roleConfirmed).toEqual({ cleanup: 1 });
      expect(before.confirmedCount).toBe(1);
      await assertFails(register(as('member-b'), 'member-b', 'kitchen', before, 'cleanup'));
      await assertSucceeds(register(as('member-b'), 'member-b', 'kitchen', before, 'cook'));
      expect((await stored('kitchen')).roleConfirmed).toEqual({ cleanup: 1, cook: 1 });
    });

    it('lets only one of two members take the final place in a role', async () => {
      const before = await seed('kitchen', opportunity());
      await assertSucceeds(register(as('member-a'), 'member-a', 'kitchen', before, 'cleanup'));
      // Member B prepared the same write against the record before A's commit.
      await assertFails(register(as('member-b'), 'member-b', 'kitchen', before, 'cleanup'));
      const after = await stored('kitchen');
      expect(after.roleConfirmed).toEqual({ cleanup: 1 });
      expect(after.confirmedCount).toBe(1);
    });

    it('refuses counting a different role than the registration names', async () => {
      const before = await seed('kitchen', opportunity());
      const member = as('member-a');
      await assertFails(register(member, 'member-a', 'kitchen', before, 'cook', { countedRole: 'server' }));
      await assertFails(register(member, 'member-a', 'kitchen', before, 'cook', { countedRole: null }));
      await assertFails(register(member, 'member-a', 'kitchen', before, null, { countedRole: 'cook' }));
      await assertFails(register(member, 'member-a', 'kitchen', before, 'nonexistent'));
    });

    it('refuses a second registration from the same account', async () => {
      let before = await seed('kitchen', opportunity());
      await assertSucceeds(register(as('member-a'), 'member-a', 'kitchen', before, 'cook'));
      before = await stored('kitchen');
      await assertFails(
        register(as('member-a'), 'member-a', 'kitchen', before, 'server', { registrationExists: true }),
      );
    });

    it('releases the place in the role on cancellation and allows signing up again in another role', async () => {
      let before = await seed('kitchen', opportunity());
      await assertSucceeds(register(as('member-a'), 'member-a', 'kitchen', before, 'cleanup'));
      before = await stored('kitchen');
      await assertFails(cancel(as('member-a'), 'member-a', 'kitchen', before, 'cook'));
      await assertFails(cancel(as('member-a'), 'member-a', 'kitchen', before, 'cleanup', { keepZero: true }));
      await assertSucceeds(cancel(as('member-a'), 'member-a', 'kitchen', before, 'cleanup'));
      before = await stored('kitchen');
      expect(before.roleConfirmed).toEqual({});
      expect(before.confirmedCount).toBe(0);
      await assertSucceeds(
        register(as('member-a'), 'member-a', 'kitchen', before, 'server', { registrationExists: true }),
      );
      expect((await stored('kitchen')).roleConfirmed).toEqual({ server: 1 });
    });

    it('refuses changing the role on a cancellation', async () => {
      const before = await seed('kitchen', opportunity());
      await assertSucceeds(register(as('member-a'), 'member-a', 'kitchen', before, 'cook'));
      const db = as('member-a');
      const auditId = nextAudit();
      const batch = writeBatch(db);
      batch.update(doc(db, 'volunteerOpportunities/kitchen/registrations/member-a'), {
        status: 'cancelled',
        roleId: 'server',
        lastAuditId: auditId,
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'volunteerOpportunities/kitchen'), {
        confirmedCount: 0,
        status: 'open',
        updatedAt: serverTimestamp(),
        'roleConfirmed.cook': deleteField(),
      });
      batch.set(doc(db, `volunteerAudits/${auditId}`), {
        opportunityId: 'kitchen',
        action: 'cancel-registration',
        at: serverTimestamp(),
        byUid: 'member-a',
        summary: 'Registration cancelled.',
        beforeStatus: 'open',
        afterStatus: 'open',
        registrationUid: 'member-a',
        registrationStatus: 'cancelled',
      });
      await assertFails(batch.commit());
    });

    it('refuses a member changing roles while registering', async () => {
      const before = await seed('kitchen', opportunity());
      const db = as('member-a');
      const auditId = nextAudit();
      const batch = writeBatch(db);
      batch.set(doc(db, 'volunteerOpportunities/kitchen/registrations/member-a'), {
        opportunityId: 'kitchen',
        uid: 'member-a',
        status: 'confirmed',
        displayName: 'member-a',
        roleId: 'cleanup',
        lastAuditId: auditId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'volunteerOpportunities/kitchen'), {
        confirmedCount: 1,
        status: 'open',
        hasRegistrationHistory: true,
        updatedAt: serverTimestamp(),
        'roleConfirmed.cleanup': 1,
        'roles.cleanup.capacity': 2,
      });
      batch.set(doc(db, `volunteerAudits/${auditId}`), {
        opportunityId: 'kitchen',
        action: 'register',
        at: serverTimestamp(),
        byUid: 'member-a',
        summary: 'Registration confirmed.',
        beforeStatus: before.status,
        afterStatus: 'open',
        registrationUid: 'member-a',
        registrationStatus: 'confirmed',
      });
      await assertFails(batch.commit());
    });
  });

  describe('opportunities saved before roles', () => {
    async function seedLegacy(confirmedUid?: string) {
      let before = await seed('legacy', legacyOpportunity());
      if (confirmedUid) {
        await assertSucceeds(register(as(confirmedUid), confirmedUid, 'legacy', before, null));
        before = await stored('legacy');
      }
      return before;
    }

    it('keeps registering and cancelling without roles', async () => {
      let before = await seedLegacy();
      await assertFails(register(as('member-a'), 'member-a', 'legacy', before, 'general'));
      await assertFails(
        register(as('member-a'), 'member-a', 'legacy', before, null, { countedRole: 'general' }),
      );
      await assertSucceeds(register(as('member-a'), 'member-a', 'legacy', before, null));
      before = await stored('legacy');
      expect(before.roles).toBeUndefined();
      expect(before.roleConfirmed).toBeUndefined();
      await assertSucceeds(cancel(as('member-a'), 'member-a', 'legacy', before, null));
    });

    it('converts to roles only with existing volunteers counted in the general role', async () => {
      const before = await seedLegacy('member-a');
      const organizer = as('organizer');
      const roles: Roles = {
        general: { name: 'General volunteer', description: null, capacity: 2, order: 0 },
        cook: { name: 'Cook', description: null, capacity: 1, order: 1 },
      };
      await assertFails(update(organizer, 'legacy', before, { ...before, roles, roleConfirmed: {} }));
      await assertFails(update(organizer, 'legacy', before, { ...before, roles, roleConfirmed: { cook: 1 } }));
      const withoutGeneral: Roles = { cook: { name: 'Cook', description: null, capacity: 3, order: 0 } };
      await assertFails(
        update(organizer, 'legacy', before, { ...before, roles: withoutGeneral, roleConfirmed: { general: 1 } }),
      );
      await assertSucceeds(update(organizer, 'legacy', before, { ...before, roles, roleConfirmed: { general: 1 } }));

      const converted = await stored('legacy');
      // The registration from before roles is released from the general role.
      await assertFails(cancel(as('member-a'), 'member-a', 'legacy', converted, 'cook'));
      await assertSucceeds(cancel(as('member-a'), 'member-a', 'legacy', converted, 'general'));
      const after = await stored('legacy');
      expect(after.roleConfirmed).toEqual({});
      expect(after.confirmedCount).toBe(0);
    });

    it('keeps an organizer edit of an opportunity without roles working', async () => {
      const before = await seedLegacy('member-a');
      await assertSucceeds(update(as('organizer'), 'legacy', before, { ...before, volunteersRequested: 5 }));
    });
  });

  describe('organizer changes after sign-ups', () => {
    async function seedWithVolunteer() {
      let before = await seed('kitchen', opportunity());
      await assertSucceeds(register(as('member-a'), 'member-a', 'kitchen', before, 'cook'));
      before = await stored('kitchen');
      return before;
    }

    it('renames and resizes a role with volunteers but keeps its confirmed count', async () => {
      const before = await seedWithVolunteer();
      const roles = kitchenRoles();
      roles.cook = { ...roles.cook, name: 'Grill cook', capacity: 3 };
      await assertSucceeds(update(as('organizer'), 'kitchen', before, { ...before, roles, volunteersRequested: 11 }));
      expect((await stored('kitchen')).roleConfirmed).toEqual({ cook: 1 });
    });

    it('refuses dropping a role with volunteers, lowering it below them or rewriting counts', async () => {
      const before = await seedWithVolunteer();
      const organizer = as('organizer');

      const withoutCook = kitchenRoles();
      delete withoutCook.cook;
      await assertFails(update(organizer, 'kitchen', before, { ...before, roles: withoutCook, volunteersRequested: 8 }));
      await assertFails(
        update(organizer, 'kitchen', before, { ...before, roles: withoutCook, roleConfirmed: {}, volunteersRequested: 8 }),
      );

      const shrunk = kitchenRoles();
      shrunk.cook = { ...shrunk.cook, capacity: 1 };
      shrunk.server = { ...shrunk.server, capacity: 5 };
      await assertSucceeds(update(organizer, 'kitchen', before, { ...before, roles: shrunk }));
      const after = await stored('kitchen');
      const tooSmall = kitchenRoles();
      tooSmall.cook = { ...tooSmall.cook, capacity: 0 };
      tooSmall.server = { ...tooSmall.server, capacity: 6 };
      await assertFails(update(organizer, 'kitchen', after, { ...after, roles: tooSmall }));

      await assertFails(update(organizer, 'kitchen', after, { ...after, roleConfirmed: { server: 1 } }));
      await assertFails(update(organizer, 'kitchen', after, { ...after, roleConfirmed: { cook: 2 } }));

      const withoutRoles = { ...after };
      delete withoutRoles.roles;
      delete withoutRoles.roleConfirmed;
      await assertFails(update(organizer, 'kitchen', after, withoutRoles));
    });

    it('refuses capacities that no longer add up after an edit', async () => {
      const before = await seedWithVolunteer();
      const roles = kitchenRoles();
      roles.server = { ...roles.server, capacity: 6 };
      await assertFails(update(as('organizer'), 'kitchen', before, { ...before, roles }));
    });

    it('removes an empty role and adds a new one', async () => {
      const before = await seedWithVolunteer();
      const roles = kitchenRoles();
      delete roles.cleanup;
      roles.dishes = { name: 'Dishwasher', description: null, capacity: 1, order: 3 };
      await assertSucceeds(update(as('organizer'), 'kitchen', before, { ...before, roles }));
    });

    it('refuses an organizer save prepared before a member signed up', async () => {
      const stale = await seed('kitchen', opportunity());
      await assertSucceeds(register(as('member-a'), 'member-a', 'kitchen', stale, 'cook'));
      await assertFails(
        update(as('organizer'), 'kitchen', stale, { ...stale, title: 'Friday Night Kitchen (edited)' }),
      );
    });

    it('releases a role place when a member cancels after the opportunity is cancelled', async () => {
      const before = await seedWithVolunteer();
      await assertSucceeds(
        update(as('organizer'), 'kitchen', before, {
          ...before,
          status: 'cancelled',
          cancellationNotice: 'Dinner is cancelled this week.',
        }),
      );
      const cancelled = await stored('kitchen');
      expect(cancelled.roleConfirmed).toEqual({ cook: 1 });
      await assertSucceeds(cancel(as('member-a'), 'member-a', 'kitchen', cancelled, 'cook'));
      expect((await stored('kitchen')).roleConfirmed).toEqual({});
    });

    it('stays within the rules expression limit for the largest opportunity', async () => {
      const roles = Object.fromEntries(
        Array.from({ length: 6 }, (_, i) => [
          `role-${i}`,
          { name: `Role ${i}`, description: 'Describe the task in a sentence or two.', capacity: 3, order: i },
        ]),
      );
      const largest = opportunity({
        origin: 'lodge-official',
        sourceUrl: 'https://example.org/notice',
        sourceType: 'lodge-notice',
        verificationStatus: 'verified',
        verifiedDate: '2027-01-02',
        contactVisibility: 'public',
        contactLabel: 'Ask the House Committee',
        skills: 'Food handler card helpful.',
        groupId: 'local-kitchen-crew',
        serviceScope: 'community',
        details: {
          tasks: 'Cook.',
          physical: 'Standing for two hours.',
          age: '16 and older.',
          supplies: 'Aprons provided.',
          dress: 'Closed-toe shoes.',
          instructions: 'Check in at the kitchen door.',
        },
        volunteersRequested: 18,
        roles,
      });
      let before = await seed('largest', largest);
      await assertSucceeds(register(as('member-a'), 'member-a', 'largest', before, 'role-5'));
      before = await stored('largest');
      const resized = { ...roles, 'role-5': { ...roles['role-5']!, name: 'Closing crew', capacity: 4 } };
      await assertSucceeds(
        update(as('organizer'), 'largest', before, {
          ...before,
          roles: resized,
          volunteersRequested: 19,
          groupId: 'activities',
        }),
      );
      before = await stored('largest');
      await assertSucceeds(
        update(as('organizer'), 'largest', before, {
          ...before,
          status: 'cancelled',
          cancellationNotice: 'This event is cancelled.',
        }),
      );
      before = await stored('largest');
      await assertSucceeds(cancel(as('member-a'), 'member-a', 'largest', before, 'role-5'));
    });

    it('does not let a member or committee coordinator edit roles', async () => {
      const before = await seed('kitchen', opportunity());
      for (const uid of ['member-a', 'coordinator']) {
        const roles = kitchenRoles();
        roles.cook = { ...roles.cook, capacity: 1 };
        await assertFails(update(as(uid), 'kitchen', before, { ...before, roles, volunteersRequested: 9 }, uid));
      }
    });
  });
});
