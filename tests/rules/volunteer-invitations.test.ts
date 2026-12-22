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
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  VOLUNTEER_DISCOVERY_COLLECTION,
  VolunteerSkillsSharingConsentError,
  armVolunteerSkillsFaultForTests,
  newSkillsAttemptId,
  newSkillsProfileId,
  volunteerSkillsStore,
} from '../../src/lib/firebase/volunteer-skills-store';
import {
  armVolunteerInvitationFaultForTests,
  volunteerInvitationsStore,
  type FinderOpportunity,
} from '../../src/lib/firebase/volunteer-invitations-store';
import { ORGANIZATION_COLLECTIONS as C, grantIdFor } from '../../src/lib/organization/operations/types';
import { invitationIdFor, type DiscoveryFilters } from '../../src/lib/volunteers/invitations';
import { DISCOVERY_CONSENT_VERSION, emptySkillsInput, type VolunteerSkillsInput } from '../../src/lib/volunteers/skills';
import { VOLUNTEER_TIMEZONE } from '../../src/lib/volunteers/types';

/** Milestone 3B: organizer search and private invitations against the real rules and production stores. */

const PROJECT_ID = 'demo-1907-fyi-invitations';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

const KITCHEN = 'local-kitchen';
const GROUNDS = 'local-grounds';
const FINDER = 'inv-finder';
const FINDER2 = 'inv-finder-two';
const REVIEWER = 'inv-reviewer';
const GROUNDS_FINDER = 'inv-grounds-finder';
const ORGANIZER = 'inv-organizer';
const ADMIN = 'inv-admin';
const COOK_A = 'inv-cook-a';
const COOK_B = 'inv-cook-b';
const COOK_C = 'inv-cook-c';
const OLD_3A = 'inv-old-3a';
const PAUSED = 'inv-paused';
const COMMUNITY_ONLY = 'inv-community';
const STRANGER = 'inv-stranger';

const FRIDAY = 'friday-kitchen-2027-03-19';
const SATURDAY = 'friday-kitchen-2027-03-20';
const COMMUNITY_EVENT = 'community-cleanup';
const GROUNDS_DAY = 'grounds-day';

type Data = Record<string, unknown>;

const anyone: DiscoveryFilters = { skill: null, minLevel: null, availability: [], commitments: [] };
const cooking: DiscoveryFilters = { ...anyone, skill: 'cooking' };

function input(overrides: Partial<VolunteerSkillsInput> = {}): VolunteerSkillsInput {
  return {
    ...emptySkillsInput(),
    skills: { cooking: 'experienced', 'food-prep': 'some' },
    experience: 'Cooked for the fish fry for years.',
    qualifications: 'Food handler card',
    activities: ['kitchen'],
    commitments: ['one-time', 'recurring'],
    availability: ['weekday-evenings'],
    contact: { website: true, email: true, phone: true, phoneNumber: '(360) 555-0101', preferredChannel: 'website' },
    sharing: { lodge: true, community: false },
    ...overrides,
  };
}

function opportunity(overrides: Data = {}): Data {
  return {
    title: 'Friday Night Kitchen',
    description: 'Cook and serve Friday dinner.',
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
    volunteersRequested: 3,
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
    groupId: KITCHEN,
    serviceScope: 'lodge',
    details: null,
    roles: {
      cook: { name: 'Cook', description: null, capacity: 2, order: 0 },
      server: { name: 'Server', description: null, capacity: 1, order: 1 },
    },
    roleConfirmed: {},
    registrationClosesAt: Timestamp.fromMillis(Date.now() + 30 * 86_400_000),
    hasRegistrationHistory: false,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

const finderOpp = (id: string, groupId = KITCHEN, serviceScope: string | null = 'lodge'): FinderOpportunity => ({ id, groupId, serviceScope });

describe('milestone 3B: authorized skills search and private invitations', () => {
  let env: RulesTestEnvironment;
  let auditSeq = 0;

  const as = (uid: string): Firestore => env.authenticatedContext(uid).firestore() as unknown as Firestore;
  const anonymous = (): Firestore => env.unauthenticatedContext().firestore() as unknown as Firestore;
  const skills = (uid: string) => volunteerSkillsStore(as(uid));
  const invites = (uid: string) => volunteerInvitationsStore(as(uid));

  async function seed(path: string, data: Data) {
    await env.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore() as unknown as Firestore, path), data);
    });
  }

  async function read(path: string): Promise<Data | undefined> {
    let value: Data | undefined;
    await env.withSecurityRulesDisabled(async (context) => {
      const snap = await getDoc(doc(context.firestore() as unknown as Firestore, path));
      value = snap.exists() ? snap.data() : undefined;
    });
    return value;
  }

  async function grant(uid: string, groupId: string, capabilities: string[], overrides: Data = {}) {
    const now = Timestamp.now();
    await seed(`${C.grants}/${grantIdFor(uid, groupId)}`, {
      uid, groupId, capabilities, status: 'active',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000), revokedAt: null, version: 1,
      lastAuditId: 'oa_seeded_grant', createdAt: now, updatedAt: now, ...overrides,
    });
  }

  /** A member who agreed to organizer search through the production store. */
  async function share(uid: string, overrides: Partial<VolunteerSkillsInput> = {}) {
    return skills(uid).save(uid, {
      input: input(overrides),
      profileId: newSkillsProfileId(),
      expectedRevision: 0,
      attemptId: newSkillsAttemptId(),
      consent: true,
      sharingConsent: true,
    });
  }

  const names = (rows: { uid: string }[]) => rows.map((row) => row.uid).sort();
  const searchUids = async (uid: string, opp: FinderOpportunity, filters = cooking) => names((await invites(uid).search(uid, opp, filters)).rows);

  async function discovery(uid: string) {
    return (await read(`${VOLUNTEER_DISCOVERY_COLLECTION}/${uid}`)) ?? null;
  }

  async function invite(byUid: string, recipient: string, opp = finderOpp(FRIDAY), roleId: string | null = 'cook', message: string | null = null) {
    const disc = await discovery(recipient);
    return invites(byUid).invite(
      byUid,
      opp,
      { uid: recipient, profileId: String(disc?.profileId ?? `p${'z'.repeat(15)}`), displayName: String(disc?.displayName ?? 'Nobody') },
      { roleId, message },
    );
  }

  /** Mirrors registerForOpportunity: registration, counts and audit, and the invitation in the same write. */
  async function register(uid: string, opportunityId: string, roleId: string, withInvitation = true) {
    const db = as(uid);
    const before = (await read(`volunteerOpportunities/${opportunityId}`))!;
    const invitation = await read(`volunteerInvitations/${invitationIdFor(opportunityId, uid)}`);
    const auditId = `audit-inv-${++auditSeq}`;
    const nextCount = Number(before.confirmedCount) + 1;
    const nextStatus = nextCount >= Number(before.volunteersRequested) ? 'filled' : 'open';
    const batch = writeBatch(db);
    batch.set(doc(db, `volunteerOpportunities/${opportunityId}/registrations/${uid}`), {
      opportunityId, uid, status: 'confirmed', displayName: `Fictional ${uid}`, roleId, lastAuditId: auditId,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, `volunteerOpportunities/${opportunityId}`), {
      confirmedCount: nextCount, status: nextStatus, hasRegistrationHistory: true, updatedAt: serverTimestamp(),
      [`roleConfirmed.${roleId}`]: Number((before.roleConfirmed as Record<string, number>)[roleId] ?? 0) + 1,
    });
    batch.set(doc(db, `volunteerAudits/${auditId}`), {
      opportunityId, action: 'register', at: serverTimestamp(), byUid: uid, summary: 'Registration confirmed.',
      beforeStatus: before.status, afterStatus: nextStatus, registrationUid: uid, registrationStatus: 'confirmed',
    });
    if (withInvitation && invitation) {
      batch.update(doc(db, `volunteerInvitations/${invitationIdFor(opportunityId, uid)}`), {
        status: 'registered', version: Number(invitation.version) + 1, updatedAt: serverTimestamp(), respondedAt: serverTimestamp(),
      });
    }
    return batch.commit();
  }

  beforeAll(async () => {
    env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
  }, 60_000);

  afterAll(async () => {
    await env.cleanup();
  });

  beforeEach(async () => {
    armVolunteerSkillsFaultForTests(null);
    armVolunteerInvitationFaultForTests(null);
    await env.clearFirestore();
    const now = Timestamp.now();
    const account = (uid: string, role = 'member') => ({
      uid, email: `${uid}@example.com`, displayName: `Fictional ${uid}`, photoURL: null, role, createdAt: now, updatedAt: now,
    });
    for (const uid of [FINDER, FINDER2, REVIEWER, GROUNDS_FINDER, COOK_A, COOK_B, COOK_C, OLD_3A, PAUSED, COMMUNITY_ONLY, STRANGER]) {
      await seed(`users/${uid}`, account(uid));
    }
    await seed(`users/${ORGANIZER}`, account(ORGANIZER, 'volunteer-organizer'));
    await seed(`users/${ADMIN}`, account(ADMIN, 'administrator'));
    await seed('organizationSettings/control', { enabled: true });
    await seed(`organizationPublicGroups/${KITCHEN}`, { groupId: KITCHEN, visibleUntil: '2099-01-01' });
    await grant(FINDER, KITCHEN, ['find-volunteers']);
    await grant(FINDER2, KITCHEN, ['find-volunteers', 'review-interest']);
    await grant(REVIEWER, KITCHEN, ['review-interest', 'read-group-config']);
    await grant(GROUNDS_FINDER, GROUNDS, ['find-volunteers']);
    await seed(`volunteerOpportunities/${FRIDAY}`, opportunity());
    await seed(`volunteerOpportunities/${SATURDAY}`, opportunity({ startDate: '2027-03-20' }));
    await seed(`volunteerOpportunities/${COMMUNITY_EVENT}`, opportunity({ title: 'Park cleanup', serviceScope: 'community' }));
    await seed(`volunteerOpportunities/${GROUNDS_DAY}`, opportunity({ title: 'Grounds day', groupId: GROUNDS }));

    await share(COOK_A);
    await share(COOK_B, { skills: { cooking: 'some' }, availability: ['weekend-mornings'] });
    await share(COOK_C, { skills: { cooking: 'learning' }, sharing: { lodge: true, community: true } });
    await share(COMMUNITY_ONLY, { sharing: { lodge: false, community: true } });
    // A 3A profile: active, consented to the registry, never agreed to organizer search.
    await skills(OLD_3A).save(OLD_3A, {
      input: input({ sharing: { lodge: false, community: false } }),
      profileId: newSkillsProfileId(), expectedRevision: 0, attemptId: newSkillsAttemptId(), consent: true,
    });
    const paused = await share(PAUSED);
    await skills(PAUSED).setStatus(PAUSED, { status: 'paused', profileId: paused.profile.profileId, expectedRevision: 1, attemptId: newSkillsAttemptId() });
  });

  describe('consent and the searchable copy', () => {
    it('shares nothing for a 3A profile or a paused one, and only the minimal fields for a consenting member', async () => {
      expect(await discovery(OLD_3A)).toBeNull();
      expect(await discovery(PAUSED)).toBeNull();
      const record = (await discovery(COOK_A))!;
      expect(Object.keys(record).sort()).toEqual(
        ['activities', 'availability', 'commitments', 'consentVersion', 'displayName', 'profileId', 'revision', 'shareCommunity', 'shareLodge', 'skillIds', 'skills', 'uid', 'updatedAt'],
      );
      expect(record).toMatchObject({ consentVersion: DISCOVERY_CONSENT_VERSION, displayName: `Fictional ${COOK_A}`, shareLodge: true, shareCommunity: false });
      const text = JSON.stringify(record);
      for (const secret of ['example.com', '555-0101', 'Food handler', 'fish fry']) expect(text).not.toContain(secret);
    });

    it('turning search on needs the separate unchecked agreement, and website contact', async () => {
      const profileId = newSkillsProfileId();
      await expect(
        skills(STRANGER).save(STRANGER, { input: input(), profileId, expectedRevision: 0, attemptId: newSkillsAttemptId(), consent: true }),
      ).rejects.toBeInstanceOf(VolunteerSkillsSharingConsentError);
      expect(await read(`users/${STRANGER}/volunteerSkills/profile`)).toBeUndefined();
      expect(await discovery(STRANGER)).toBeNull();

      // Agreed but unreachable on the website: the profile saves, the member is not searchable.
      await skills(STRANGER).save(STRANGER, {
        input: input({ contact: { website: false, email: true, phone: false, phoneNumber: null, preferredChannel: 'email' } }),
        profileId, expectedRevision: 0, attemptId: newSkillsAttemptId(), consent: true, sharingConsent: true,
      });
      expect(await discovery(STRANGER)).toBeNull();
    });

    it('a 3A member can opt in later; widening needs fresh agreement, narrowing keeps it', async () => {
      const record = (await skills(OLD_3A).get(OLD_3A))!;
      const id = record.profile.profileId;
      await expect(
        skills(OLD_3A).save(OLD_3A, { input: input(), profileId: id, expectedRevision: 1, attemptId: newSkillsAttemptId(), consent: false }),
      ).rejects.toBeInstanceOf(VolunteerSkillsSharingConsentError);
      await skills(OLD_3A).save(OLD_3A, { input: input(), profileId: id, expectedRevision: 1, attemptId: newSkillsAttemptId(), consent: false, sharingConsent: true });
      expect(await discovery(OLD_3A)).toMatchObject({ shareLodge: true, shareCommunity: false, revision: 2 });
      await expect(
        skills(OLD_3A).save(OLD_3A, { input: input({ sharing: { lodge: true, community: true } }), profileId: id, expectedRevision: 2, attemptId: newSkillsAttemptId(), consent: false }),
      ).rejects.toBeInstanceOf(VolunteerSkillsSharingConsentError);
      await skills(OLD_3A).save(OLD_3A, { input: input({ sharing: { lodge: false, community: false } }), profileId: id, expectedRevision: 2, attemptId: newSkillsAttemptId(), consent: false });
      expect(await discovery(OLD_3A)).toBeNull();
    });

    it('the rules refuse a searchable copy that is out of step, widened or padded', async () => {
      const record = (await discovery(COOK_A))!;
      const db = as(COOK_A);
      const path = `${VOLUNTEER_DISCOVERY_COLLECTION}/${COOK_A}`;
      await assertFails(setDoc(doc(db, path), { ...record, email: `${COOK_A}@example.com`, updatedAt: serverTimestamp() }));
      await assertFails(setDoc(doc(db, path), { ...record, shareCommunity: true, updatedAt: serverTimestamp() }));
      await assertFails(setDoc(doc(db, path), { ...record, skills: { cooking: 'expert' }, updatedAt: serverTimestamp() }));
      await assertFails(setDoc(doc(db, path), { ...record, displayName: 'Someone Else', updatedAt: serverTimestamp() }));
      // The copy cannot be dropped while the profile is searchable, nor written for someone else.
      await assertFails(deleteDoc(doc(db, path)));
      await assertFails(setDoc(doc(as(COOK_B), path), { ...record, updatedAt: serverTimestamp() }));
      // A profile pause that leaves the copy behind is refused.
      await assertFails(updateDoc(doc(db, `users/${COOK_A}/volunteerSkills/profile`), { status: 'paused', revision: 2, updatedAt: serverTimestamp(), lastSaveId: 'attempt-x' }));
      // Widening the stored agreement without a fresh one is refused.
      await assertFails(updateDoc(doc(db, `users/${COOK_A}/volunteerSkills/profile`), { 'sharing.community': true }));
    });

    it('pause, website contact off and withdrawal remove the member from results at once; resume restores', async () => {
      const opp = finderOpp(FRIDAY);
      expect(await searchUids(FINDER, opp)).toEqual([COOK_A, COOK_B, COOK_C].sort());
      const a = (await skills(COOK_A).get(COOK_A))!;
      await skills(COOK_A).setStatus(COOK_A, { status: 'paused', profileId: a.profile.profileId, expectedRevision: 1, attemptId: newSkillsAttemptId() });
      expect(await searchUids(FINDER, opp)).toEqual([COOK_B, COOK_C].sort());
      await skills(COOK_A).setStatus(COOK_A, { status: 'active', profileId: a.profile.profileId, expectedRevision: 2, attemptId: newSkillsAttemptId() });
      expect(await searchUids(FINDER, opp)).toContain(COOK_A);

      const b = (await skills(COOK_B).get(COOK_B))!;
      await skills(COOK_B).save(COOK_B, {
        input: input({ skills: { cooking: 'some' }, contact: { website: false, email: true, phone: false, phoneNumber: null, preferredChannel: 'email' } }),
        profileId: b.profile.profileId, expectedRevision: 1, attemptId: newSkillsAttemptId(), consent: false,
      });
      expect(await searchUids(FINDER, opp)).toEqual([COOK_A, COOK_C].sort());

      const c = (await skills(COOK_C).get(COOK_C))!;
      expect(await skills(COOK_C).withdraw(COOK_C, c.profile.profileId)).toBe('withdrawn');
      expect(await discovery(COOK_C)).toBeNull();
      expect(await searchUids(FINDER, opp)).toEqual([COOK_A]);
    });
  });

  describe('who may search, and how', () => {
    it('only a find-volunteers grant for the sponsoring group may search, from one of its open opportunities', async () => {
      expect(await searchUids(FINDER, finderOpp(FRIDAY))).toEqual([COOK_A, COOK_B, COOK_C].sort());
      for (const uid of [REVIEWER, ORGANIZER, ADMIN, STRANGER, COOK_A]) {
        await expect(invites(uid).search(uid, finderOpp(FRIDAY), cooking)).rejects.toMatchObject({ code: 'permission-denied' });
      }
      // A grant for another group does not reach this one.
      await expect(invites(GROUNDS_FINDER).search(GROUNDS_FINDER, finderOpp(FRIDAY), cooking)).rejects.toMatchObject({ code: 'permission-denied' });
      await expect(invites(FINDER).search(FINDER, finderOpp(GROUNDS_DAY, GROUNDS), cooking)).rejects.toMatchObject({ code: 'permission-denied' });
      // A forged group on the scope does not help either.
      await expect(invites(GROUNDS_FINDER).search(GROUNDS_FINDER, finderOpp(FRIDAY, GROUNDS), cooking)).rejects.toMatchObject({ code: 'permission-denied' });
      await assertFails(getDocs(query(collection(anonymous(), VOLUNTEER_DISCOVERY_COLLECTION), limit(5))));
    });

    it('a community opportunity finds only community sharers; lodge-only members stay hidden', async () => {
      expect(await searchUids(FINDER, finderOpp(COMMUNITY_EVENT, KITCHEN, 'community'))).toEqual([COMMUNITY_ONLY, COOK_C].sort());
      expect(await searchUids(FINDER, finderOpp(FRIDAY))).not.toContain(COMMUNITY_ONLY);
    });

    it('refuses unbounded, unscoped or out-of-scope reads, and never shows profiles or contact choices', async () => {
      await invites(FINDER).setScope(FINDER, finderOpp(FRIDAY));
      const db = as(FINDER);
      const discoveries = collection(db, VOLUNTEER_DISCOVERY_COLLECTION);
      await assertFails(getDocs(query(discoveries, where('shareLodge', '==', true), limit(25))));
      await assertFails(getDocs(query(discoveries, where('consentVersion', '==', DISCOVERY_CONSENT_VERSION), where('shareLodge', '==', true), limit(26))));
      await assertFails(getDocs(query(discoveries, where('consentVersion', '==', DISCOVERY_CONSENT_VERSION), where('shareLodge', '==', true))));
      await assertFails(getDocs(query(discoveries, where('consentVersion', '==', DISCOVERY_CONSENT_VERSION), where('shareCommunity', '==', true), limit(25))));
      await assertSucceeds(getDoc(doc(db, VOLUNTEER_DISCOVERY_COLLECTION, COOK_A)));
      await assertFails(getDoc(doc(db, VOLUNTEER_DISCOVERY_COLLECTION, COMMUNITY_ONLY)));
      await assertFails(getDoc(doc(db, `users/${COOK_A}/volunteerSkills/profile`)));
      await assertFails(getDoc(doc(db, `users/${COOK_A}/volunteerSkills/contact`)));
      await assertFails(getDoc(doc(db, `users/${COOK_A}`)));
      await assertFails(getDoc(doc(db, `volunteerFinderScopes/${FINDER2}`)));
    });

    it('closed, cancelled or past opportunities cannot be searched from', async () => {
      await seed(`volunteerOpportunities/closed`, opportunity({ registrationClosesAt: Timestamp.fromMillis(Date.now() - 60_000) }));
      await seed(`volunteerOpportunities/cancelled`, opportunity({ status: 'cancelled' }));
      await seed(`volunteerOpportunities/filled`, opportunity({ status: 'filled' }));
      for (const id of ['closed', 'cancelled', 'filled']) {
        await expect(invites(FINDER).search(FINDER, finderOpp(id), cooking)).rejects.toMatchObject({ code: 'permission-denied' });
      }
    });

    it('revoking, expiring or switching off access stops searching at once, even with a scope already set', async () => {
      await invites(FINDER).setScope(FINDER, finderOpp(FRIDAY));
      const q = () =>
        getDocs(query(collection(as(FINDER), VOLUNTEER_DISCOVERY_COLLECTION), where('consentVersion', '==', DISCOVERY_CONSENT_VERSION), where('shareLodge', '==', true), limit(25)));
      await assertSucceeds(q());
      await grant(FINDER, KITCHEN, ['find-volunteers'], { status: 'revoked', revokedAt: Timestamp.now(), version: 2 });
      await assertFails(q());
      await grant(FINDER, KITCHEN, ['find-volunteers'], { expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
      await assertFails(q());
      await grant(FINDER, KITCHEN, ['find-volunteers']);
      await seed('organizationSettings/control', { enabled: false });
      await assertFails(q());
      await seed('organizationSettings/control', { enabled: true });
      await assertSucceeds(q());
      // The opportunity closing also ends the scope.
      await seed(`volunteerOpportunities/${FRIDAY}`, opportunity({ status: 'cancelled' }));
      await assertFails(q());
    });

    it('a new consent version hides every earlier agreement immediately', async () => {
      await env.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore() as unknown as Firestore, `${VOLUNTEER_DISCOVERY_COLLECTION}/${COOK_A}`), { consentVersion: 'discovery-older' }, { merge: true });
      });
      expect(await searchUids(FINDER, finderOpp(FRIDAY))).toEqual([COOK_B, COOK_C].sort());
      await invites(FINDER).setScope(FINDER, finderOpp(FRIDAY));
      await assertFails(getDoc(doc(as(FINDER), VOLUNTEER_DISCOVERY_COLLECTION, COOK_A)));
    });
  });

  describe('invitations', () => {
    it('invites two cooks to the Friday shift without touching capacity; no duplicates', async () => {
      const first = await invite(FINDER, COOK_A, finderOpp(FRIDAY), 'cook', 'We could use your help on the grill.');
      expect(first.kind).toBe('invited');
      expect((await invite(FINDER, COOK_B)).kind).toBe('invited');
      const stored = await read(`volunteerInvitations/${invitationIdFor(FRIDAY, COOK_A)}`);
      expect(stored).toMatchObject({ status: 'pending', version: 1, roleId: 'cook', groupId: KITCHEN, invitedByUid: FINDER, recipientName: `Fictional ${COOK_A}` });
      expect(JSON.stringify(stored)).not.toContain('example.com');
      // Capacity, counts and registrations are untouched.
      expect(await read(`volunteerOpportunities/${FRIDAY}`)).toMatchObject({ confirmedCount: 0, roleConfirmed: {}, status: 'open' });
      expect(await read(`volunteerOpportunities/${FRIDAY}/registrations/${COOK_A}`)).toBeUndefined();
      // Again, from the same or another organizer: still one invitation.
      expect((await invite(FINDER, COOK_A)).kind).toBe('already-invited');
      expect((await invite(FINDER2, COOK_A)).kind).toBe('already-invited');
      expect((await read(`volunteerInvitations/${invitationIdFor(FRIDAY, COOK_A)}`))!.version).toBe(1);
      // The other date of the schedule is a separate invitation.
      expect((await invite(FINDER, COOK_A, finderOpp(SATURDAY))).kind).toBe('invited');
    });

    it('two organizers inviting the same member at once leave one invitation', async () => {
      const results = await Promise.all([invite(FINDER, COOK_A), invite(FINDER2, COOK_A)]);
      expect(results.map((r) => r.kind).sort()).toEqual(['already-invited', 'invited']);
      expect((await read(`volunteerInvitations/${invitationIdFor(FRIDAY, COOK_A)}`))!.version).toBe(1);
    });

    it('refuses ineligible recipients, unknown roles, election material, self-invites and forged fields', async () => {
      for (const uid of [OLD_3A, PAUSED, STRANGER]) expect((await invite(FINDER, uid)).kind).toBe('not-eligible');
      expect((await invite(FINDER, COMMUNITY_ONLY)).kind).toBe('not-eligible');
      expect((await invite(FINDER, COOK_A, finderOpp(FRIDAY), 'dishwasher')).kind).toBe('not-eligible');
      expect((await invite(FINDER, COOK_A, finderOpp(FRIDAY), 'cook', 'Please vote for our candidate')).kind).toBe('not-eligible');
      expect((await invite(REVIEWER, COOK_A)).kind).toBe('not-eligible');
      expect((await invite(ADMIN, COOK_A)).kind).toBe('not-eligible');
      expect((await invite(GROUNDS_FINDER, COOK_A, finderOpp(FRIDAY, GROUNDS))).kind).toBe('not-eligible');
      expect(await read(`volunteerInvitations/${invitationIdFor(FRIDAY, COOK_A)}`)).toBeUndefined();

      const disc = (await discovery(COOK_A))!;
      const base = {
        opportunityId: FRIDAY, recipientUid: COOK_A, recipientName: disc.displayName, profileId: disc.profileId, groupId: KITCHEN,
        roleId: 'cook', message: null, invitedByUid: FINDER, status: 'pending', version: 1, attemptId: `i${'a'.repeat(15)}`,
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(), respondedAt: null,
      };
      const ref = doc(as(FINDER), 'volunteerInvitations', invitationIdFor(FRIDAY, COOK_A));
      await assertFails(setDoc(ref, { ...base, invitedByUid: FINDER2 }));
      await assertFails(setDoc(ref, { ...base, status: 'registered' }));
      await assertFails(setDoc(ref, { ...base, recipientName: 'Edited Name' }));
      await assertFails(setDoc(ref, { ...base, email: `${COOK_A}@example.com` }));
      await assertFails(setDoc(doc(as(FINDER), 'volunteerInvitations', invitationIdFor(SATURDAY, COOK_A)), base));
      await assertFails(setDoc(doc(as(COOK_A), 'volunteerInvitations', invitationIdFor(FRIDAY, COOK_A)), { ...base, invitedByUid: COOK_A }));
      await assertSucceeds(setDoc(ref, base));
      await assertFails(deleteDoc(ref));
    });

    it('only the recipient and searchers for the group read invitations', async () => {
      await invite(FINDER, COOK_A);
      const id = invitationIdFor(FRIDAY, COOK_A);
      await assertSucceeds(getDoc(doc(as(COOK_A), 'volunteerInvitations', id)));
      await assertSucceeds(getDoc(doc(as(FINDER2), 'volunteerInvitations', id)));
      for (const uid of [COOK_B, REVIEWER, ORGANIZER, ADMIN, GROUNDS_FINDER]) await assertFails(getDoc(doc(as(uid), 'volunteerInvitations', id)));
      expect((await invites(COOK_A).listMine(COOK_A)).map((row) => row.id)).toEqual([id]);
      expect(await invites(COOK_B).listMine(COOK_B)).toEqual([]);
      await assertFails(getDocs(query(collection(as(COOK_B), 'volunteerInvitations'), where('recipientUid', '==', COOK_A), orderBy('createdAt', 'desc'), limit(10))));
      expect((await invites(FINDER).listForOpportunity(finderOpp(FRIDAY))).map((row) => row.id)).toEqual([id]);
      await expect(invites(REVIEWER).listForOpportunity(finderOpp(FRIDAY))).rejects.toMatchObject({ code: 'permission-denied' });
      await expect(invites(GROUNDS_FINDER).listForOpportunity(finderOpp(FRIDAY))).rejects.toMatchObject({ code: 'permission-denied' });
    });

    it('the member registers through the usual sign-up, or declines; only that member can respond', async () => {
      await invite(FINDER, COOK_A);
      await invite(FINDER, COOK_B);
      const idA = invitationIdFor(FRIDAY, COOK_A);
      const idB = invitationIdFor(FRIDAY, COOK_B);
      // Nobody else can answer for the member, and "registered" needs a real confirmed registration.
      await assertFails(updateDoc(doc(as(FINDER), 'volunteerInvitations', idA), { status: 'declined', version: 2, updatedAt: serverTimestamp(), respondedAt: serverTimestamp() }));
      await assertFails(updateDoc(doc(as(COOK_A), 'volunteerInvitations', idA), { status: 'registered', version: 2, updatedAt: serverTimestamp(), respondedAt: serverTimestamp() }));
      await assertFails(updateDoc(doc(as(COOK_A), 'volunteerInvitations', idA), { status: 'withdrawn', version: 2, updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(doc(as(COOK_A), 'volunteerInvitations', idA), { roleId: 'server', version: 2, updatedAt: serverTimestamp() }));

      await assertSucceeds(register(COOK_A, FRIDAY, 'cook'));
      expect(await read(`volunteerInvitations/${idA}`)).toMatchObject({ status: 'registered', version: 2 });
      expect(await read(`volunteerOpportunities/${FRIDAY}`)).toMatchObject({ confirmedCount: 1, roleConfirmed: { cook: 1 } });

      expect((await invites(COOK_B).decline(COOK_B, idB)).status).toBe('declined');
      expect((await invites(COOK_B).decline(COOK_B, idB)).status).toBe('declined');
      expect(await read(`volunteerInvitations/${idB}`)).toMatchObject({ status: 'declined', version: 2 });
      await expect(invites(COOK_A).decline(COOK_A, idB)).rejects.toThrow();
      // A decline is no barrier: the member can still sign up later.
      await assertSucceeds(register(COOK_B, FRIDAY, 'server'));
      expect(await read(`volunteerInvitations/${idB}`)).toMatchObject({ status: 'registered', version: 3 });
      // Organizers cannot invite again over an answer.
      expect((await invite(FINDER, COOK_A)).kind).toBe('registered');
    });

    it('organizers withdraw pending invitations; a withdrawn one may be sent again', async () => {
      await invite(FINDER, COOK_A);
      const id = invitationIdFor(FRIDAY, COOK_A);
      await expect(invites(REVIEWER).withdraw(id)).rejects.toMatchObject({ code: 'permission-denied' });
      expect((await invites(FINDER2).withdraw(id)).status).toBe('withdrawn');
      expect((await invites(FINDER).withdraw(id)).status).toBe('withdrawn');
      await assertFails(updateDoc(doc(as(COOK_A), 'volunteerInvitations', id), { status: 'declined', version: 3, updatedAt: serverTimestamp(), respondedAt: serverTimestamp() }));
      const again = await invite(FINDER, COOK_A, finderOpp(FRIDAY), 'server');
      expect(again.kind).toBe('invited');
      expect(await read(`volunteerInvitations/${id}`)).toMatchObject({ status: 'pending', version: 3, roleId: 'server' });
      // Declined invitations cannot be withdrawn or re-sent.
      await invites(COOK_A).decline(COOK_A, id);
      expect((await invites(FINDER).withdraw(id)).status).toBe('declined');
      expect((await invite(FINDER, COOK_A)).kind).toBe('declined-earlier');
    });

    it('losing access stops reading, inviting and withdrawing; the member keeps the invitation and can still answer', async () => {
      await invite(FINDER, COOK_A);
      const id = invitationIdFor(FRIDAY, COOK_A);
      await grant(FINDER, KITCHEN, ['find-volunteers'], { status: 'revoked', revokedAt: Timestamp.now(), version: 2 });
      await assertFails(getDoc(doc(as(FINDER), 'volunteerInvitations', id)));
      await expect(invites(FINDER).listForOpportunity(finderOpp(FRIDAY))).rejects.toMatchObject({ code: 'permission-denied' });
      await expect(invites(FINDER).withdraw(id)).rejects.toMatchObject({ code: 'permission-denied' });
      expect((await invite(FINDER, COOK_B)).kind).toBe('not-eligible');
      expect(await read(`volunteerInvitations/${invitationIdFor(FRIDAY, COOK_B)}`)).toBeUndefined();
      // The member still sees and answers it.
      expect((await invites(COOK_A).listMine(COOK_A))[0]).toMatchObject({ id, status: 'pending' });
      expect((await invites(COOK_A).decline(COOK_A, id)).status).toBe('declined');
      // Another organizer with access is unaffected.
      expect((await invites(FINDER2).listForOpportunity(finderOpp(FRIDAY))).length).toBe(1);
    });

    it('a member who pauses or withdraws keeps pending invitations but cannot be invited again', async () => {
      await invite(FINDER, COOK_A);
      const a = (await skills(COOK_A).get(COOK_A))!;
      await skills(COOK_A).withdraw(COOK_A, a.profile.profileId);
      expect((await invite(FINDER, COOK_A, finderOpp(SATURDAY))).kind).toBe('not-eligible');
      expect((await invites(COOK_A).listMine(COOK_A)).length).toBe(1);
      await assertSucceeds(register(COOK_A, FRIDAY, 'cook'));
      expect(await read(`volunteerInvitations/${invitationIdFor(FRIDAY, COOK_A)}`)).toMatchObject({ status: 'registered' });
      // Unrelated dates are untouched.
      expect(await read(`volunteerOpportunities/${SATURDAY}`)).toMatchObject({ confirmedCount: 0 });
    });

    it('invitations to a closed or cancelled opportunity are refused; registering without an invitation is unchanged', async () => {
      await seed(`volunteerOpportunities/${FRIDAY}`, opportunity({ status: 'cancelled' }));
      expect((await invite(FINDER, COOK_A)).kind).toBe('not-eligible');
      await assertSucceeds(register(COOK_B, SATURDAY, 'cook', false));
      expect(await read(`volunteerInvitations/${invitationIdFor(SATURDAY, COOK_B)}`)).toBeUndefined();
    });

    it('a lost response is reconciled from the stored invitation; an interrupted send writes nothing', async () => {
      armVolunteerInvitationFaultForTests({ operation: 'invite', mode: 'after-write' });
      expect((await invite(FINDER, COOK_A)).kind).toBe('invited');
      armVolunteerInvitationFaultForTests({ operation: 'invite', mode: 'before-write' });
      expect((await invite(FINDER, COOK_B)).kind).toBe('not-eligible');
      expect(await read(`volunteerInvitations/${invitationIdFor(FRIDAY, COOK_B)}`)).toBeUndefined();
      armVolunteerInvitationFaultForTests({ operation: 'invite', mode: 'after-write', reconcile: 'fail' });
      expect((await invite(FINDER, COOK_C)).kind).toBe('unconfirmed');
      expect(await read(`volunteerInvitations/${invitationIdFor(FRIDAY, COOK_C)}`)).toMatchObject({ status: 'pending' });
    });
  });
});
