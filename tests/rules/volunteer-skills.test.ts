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
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  VolunteerSkillsConflictError,
  VolunteerSkillsConsentError,
  volunteerSkillsStore,
} from '../../src/lib/firebase/volunteer-skills-store';
import { ORGANIZATION_COLLECTIONS as C, grantIdFor } from '../../src/lib/organization/operations/types';
import { SKILLS_CONSENT_VERSION, emptySkillsInput, type VolunteerSkillsInput } from '../../src/lib/volunteers/skills';

/** Milestone 3A: the Volunteer Skills Registry against the real rules and the production store. */

const PROJECT_ID = 'demo-1907-fyi-skills';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

const MEMBER = 'sk-member';
const OTHER = 'sk-other';
const ORGANIZER = 'sk-organizer';
const ADMIN = 'sk-admin';
const COORD = 'sk-coordinator';
const NO_ACCOUNT = 'sk-no-account';

type Data = Record<string, unknown>;

/** The fictional acceptance member: carpentry, maintenance and cooking; weekends; prefers email. */
function sampleInput(overrides: Partial<VolunteerSkillsInput> = {}): VolunteerSkillsInput {
  return {
    ...emptySkillsInput(),
    skills: { carpentry: 'experienced', 'general-repairs': 'some', cooking: 'unstated' },
    experience: 'Built the shed at a church camp.',
    activities: ['building', 'kitchen'],
    serviceScope: 'lodge',
    commitments: ['one-time', 'occasional'],
    availability: ['weekend-mornings', 'weekend-afternoons'],
    contact: { website: true, email: true, phone: false, phoneNumber: null, preferredChannel: 'email' },
    ...overrides,
  };
}

function profileDoc(uid: string, revision: number, overrides: Data = {}): Data {
  return {
    uid,
    schemaVersion: 1,
    status: 'active',
    skills: { carpentry: 'experienced' },
    otherSkills: null,
    experience: null,
    qualifications: null,
    activities: [],
    serviceScope: null,
    commitments: [],
    availability: [],
    availabilityNote: null,
    consentVersion: SKILLS_CONSENT_VERSION,
    consentedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    revision,
    lastSaveId: `attempt-${revision}-xyz`,
    ...overrides,
  };
}

function contactDoc(uid: string, revision: number, overrides: Data = {}): Data {
  return {
    uid,
    schemaVersion: 1,
    website: false,
    email: true,
    phone: false,
    phoneNumber: null,
    preferredChannel: 'email',
    revision,
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

describe('milestone 3A: volunteer skills registry rules', () => {
  let testEnv: RulesTestEnvironment;

  const as = (uid: string): Firestore =>
    testEnv.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore() as unknown as Firestore;
  const anonymous = (): Firestore => testEnv.unauthenticatedContext().firestore() as unknown as Firestore;
  const store = (uid: string) => volunteerSkillsStore(as(uid));
  const path = (uid: string, docId: string) => `users/${uid}/volunteerSkills/${docId}`;

  async function seed(docPath: string, data: Data) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore() as unknown as Firestore, docPath), data);
    });
  }

  async function read(docPath: string): Promise<Data | undefined> {
    let value: Data | undefined;
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const snap = await getDoc(doc(context.firestore() as unknown as Firestore, docPath));
      value = snap.exists() ? snap.data() : undefined;
    });
    return value;
  }

  /** Both documents written together, as the store does, with chosen fields. */
  function pairedWrite(db: Firestore, uid: string, profile: Data | null, contact: Data | null) {
    const batch = writeBatch(db);
    if (profile) batch.set(doc(db, path(uid, 'profile')), profile);
    if (contact) batch.set(doc(db, path(uid, 'contact')), contact);
    return batch.commit();
  }

  /** Creates the member's profile through the store and returns the saved record. */
  const createSample = (uid = MEMBER, input = sampleInput()) =>
    store(uid).save(uid, { input, expectedRevision: 0, attemptId: 'attempt-create-1', consent: true });

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
  }, 60_000);

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    const now = Timestamp.now();
    const account = (uid: string, role: string) => ({
      uid, email: `${uid}@example.com`, displayName: `Fictional ${uid}`, photoURL: null, role, createdAt: now, updatedAt: now,
    });
    for (const uid of [MEMBER, OTHER, COORD]) await seed(`users/${uid}`, account(uid, 'member'));
    await seed(`users/${ORGANIZER}`, account(ORGANIZER, 'volunteer-organizer'));
    await seed(`users/${ADMIN}`, account(ADMIN, 'administrator'));
    // An active coordinator grant gives no access to anyone's skills profile.
    await seed(`${C.grants}/${grantIdFor(COORD, 'local-kitchen')}`, {
      uid: COORD, groupId: 'local-kitchen', capabilities: ['review-interest'], status: 'active',
      expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000), revokedAt: null, version: 1,
      lastAuditId: 'oa_seeded_grant', createdAt: now, updatedAt: now,
    });
  });

  describe('lifecycle through the production store', () => {
    it('creates an active profile with several skills, optional fields empty, and recorded consent', async () => {
      const saved = await createSample(MEMBER, sampleInput({ experience: null }));
      expect(saved.profile).toMatchObject({
        status: 'active',
        revision: 1,
        consentVersion: SKILLS_CONSENT_VERSION,
        skills: { carpentry: 'experienced', 'general-repairs': 'some', cooking: 'unstated' },
        experience: null,
        qualifications: null,
      });
      expect(saved.profile.consentedAt).toBeInstanceOf(Date);
      const contact = await read(path(MEMBER, 'contact'));
      expect(contact).toMatchObject({ uid: MEMBER, email: true, website: true, phone: false, phoneNumber: null, revision: 1 });
      // The account email is never copied into the registry.
      expect(JSON.stringify(await read(path(MEMBER, 'profile')))).not.toContain('@example.com');
      expect(JSON.stringify(contact)).not.toContain('@example.com');
    });

    it('refuses to activate a profile without consent', async () => {
      await expect(
        store(MEMBER).save(MEMBER, { input: sampleInput(), expectedRevision: 0, attemptId: 'attempt-noconsent', consent: false }),
      ).rejects.toBeInstanceOf(VolunteerSkillsConsentError);
      expect(await read(path(MEMBER, 'profile'))).toBeUndefined();
      // Written directly, an old or missing consent version is refused by the rules.
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1, { consentVersion: 'skills-old' }), contactDoc(MEMBER, 1)));
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1, { consentedAt: Timestamp.fromMillis(Date.now() - 3_600_000) }), contactDoc(MEMBER, 1)));
    });

    it('updates preferences, availability and contact choices, keeping the original consent', async () => {
      const created = await createSample();
      const updated = await store(MEMBER).save(MEMBER, {
        input: sampleInput({
          commitments: ['recurring'],
          availability: ['weekday-evenings', 'discuss'],
          availabilityNote: 'Not in January.',
          contact: { website: false, email: true, phone: true, phoneNumber: '(360) 555-0142', preferredChannel: 'phone' },
        }),
        expectedRevision: 1,
        attemptId: 'attempt-update-1',
        consent: false,
      });
      expect(updated.profile).toMatchObject({ revision: 2, commitments: ['recurring'], availability: ['weekday-evenings', 'discuss'], availabilityNote: 'Not in January.' });
      expect(updated.profile.consentedAt?.getTime()).toBe(created.profile.consentedAt?.getTime());
      expect(updated.contact).toMatchObject({ phone: true, phoneNumber: '(360) 555-0142', preferredChannel: 'phone' });
    });

    it('pauses and resumes without changing the profile, then withdraws and deletes everything private', async () => {
      await createSample();
      const paused = await store(MEMBER).setStatus(MEMBER, { status: 'paused', expectedRevision: 1, attemptId: 'attempt-pause-1' });
      expect(paused.profile).toMatchObject({ status: 'paused', revision: 2, skills: { carpentry: 'experienced' } });
      const resumed = await store(MEMBER).setStatus(MEMBER, { status: 'active', expectedRevision: 2, attemptId: 'attempt-resume-1' });
      expect(resumed.profile).toMatchObject({ status: 'active', revision: 3 });

      await store(MEMBER).withdraw(MEMBER);
      expect(await read(path(MEMBER, 'profile'))).toBeUndefined();
      expect(await read(path(MEMBER, 'contact'))).toBeUndefined();
      expect(await store(MEMBER).get(MEMBER)).toBeNull();
      expect(await store(MEMBER).status(MEMBER)).toBe('none');
      // Withdrawing again is harmless.
      await store(MEMBER).withdraw(MEMBER);
    });

    it('editing a paused profile keeps it paused', async () => {
      await createSample();
      await store(MEMBER).setStatus(MEMBER, { status: 'paused', expectedRevision: 1, attemptId: 'attempt-pause-2' });
      const saved = await store(MEMBER).save(MEMBER, { input: sampleInput({ otherSkills: 'Knife sharpening' }), expectedRevision: 2, attemptId: 'attempt-edit-paused', consent: false });
      expect(saved.profile).toMatchObject({ status: 'paused', otherSkills: 'Knife sharpening', revision: 3 });
    });

    it('a stale form is a conflict and writes nothing; a repeated attempt is not applied twice', async () => {
      await createSample();
      await expect(
        store(MEMBER).save(MEMBER, { input: sampleInput({ otherSkills: 'Stale' }), expectedRevision: 0, attemptId: 'attempt-stale', consent: true }),
      ).rejects.toBeInstanceOf(VolunteerSkillsConflictError);
      const first = await store(MEMBER).save(MEMBER, { input: sampleInput({ otherSkills: 'Welding' }), expectedRevision: 1, attemptId: 'attempt-retry-1', consent: false });
      const again = await store(MEMBER).save(MEMBER, { input: sampleInput({ otherSkills: 'Welding' }), expectedRevision: 1, attemptId: 'attempt-retry-1', consent: false });
      expect(first.profile.revision).toBe(2);
      expect(again.profile.revision).toBe(2);
      expect((await read(path(MEMBER, 'profile')))?.revision).toBe(2);
    });

    it('a profile with consent to an older notice may stay paused but cannot be resumed without fresh consent', async () => {
      const past = Timestamp.fromMillis(Date.now() - 86_400_000);
      await seed(path(MEMBER, 'profile'), { ...profileDoc(MEMBER, 1), status: 'paused', consentVersion: 'skills-2026-01-01', consentedAt: past, createdAt: past, updatedAt: past });
      await seed(path(MEMBER, 'contact'), { ...contactDoc(MEMBER, 1), updatedAt: past });
      await expect(
        store(MEMBER).setStatus(MEMBER, { status: 'active', expectedRevision: 1, attemptId: 'attempt-old-resume' }),
      ).rejects.toBeInstanceOf(VolunteerSkillsConsentError);
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, { consentVersion: 'skills-2026-01-01', consentedAt: past, createdAt: past }), contactDoc(MEMBER, 2)));
      await assertSucceeds(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, { status: 'paused', consentVersion: 'skills-2026-01-01', consentedAt: past, createdAt: past }), contactDoc(MEMBER, 2)));
      const renewed = await store(MEMBER).save(MEMBER, { input: sampleInput(), expectedRevision: 2, attemptId: 'attempt-renew', consent: true });
      expect(renewed.profile.consentVersion).toBe(SKILLS_CONSENT_VERSION);
    });
  });

  describe('access', () => {
    it('denies anonymous reads and writes', async () => {
      await createSample();
      await assertFails(getDoc(doc(anonymous(), path(MEMBER, 'profile'))));
      await assertFails(getDoc(doc(anonymous(), path(MEMBER, 'contact'))));
      await assertFails(pairedWrite(anonymous(), MEMBER, profileDoc(MEMBER, 2), contactDoc(MEMBER, 2)));
    });

    it('denies other members, organizers, coordinators and administrators', async () => {
      await createSample();
      for (const uid of [OTHER, ORGANIZER, COORD, ADMIN]) {
        await assertFails(getDoc(doc(as(uid), path(MEMBER, 'profile'))));
        await assertFails(getDoc(doc(as(uid), path(MEMBER, 'contact'))));
        await assertFails(pairedWrite(as(uid), MEMBER, profileDoc(MEMBER, 2), contactDoc(MEMBER, 2)));
        await assertFails(deleteDoc(doc(as(uid), path(MEMBER, 'contact'))));
      }
      await expect(store(OTHER).get(MEMBER)).rejects.toThrow();
      expect((await read(path(MEMBER, 'profile')))?.revision).toBe(1);
    });

    it('allows no list or collection-group query, even of your own profile', async () => {
      await createSample();
      await assertFails(getDocs(collection(as(MEMBER), 'users', MEMBER, 'volunteerSkills')));
      for (const uid of [MEMBER, ORGANIZER, ADMIN]) await assertFails(getDocs(collectionGroup(as(uid), 'volunteerSkills')));
    });

    it('requires a website account and allows the owner to read only the two documents', async () => {
      await assertFails(pairedWrite(as(NO_ACCOUNT), NO_ACCOUNT, profileDoc(NO_ACCOUNT, 1), contactDoc(NO_ACCOUNT, 1)));
      await createSample();
      await assertSucceeds(getDoc(doc(as(MEMBER), path(MEMBER, 'profile'))));
      await assertSucceeds(getDoc(doc(as(MEMBER), path(MEMBER, 'contact'))));
      await assertFails(setDoc(doc(as(MEMBER), path(MEMBER, 'notes')), { text: 'x' }));
      await assertFails(getDoc(doc(as(MEMBER), path(MEMBER, 'notes'))));
    });
  });

  describe('validation', () => {
    const rejectsProfile = async (overrides: Data) =>
      assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1, overrides), contactDoc(MEMBER, 1)));
    const rejectsContact = async (overrides: Data) =>
      assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1), contactDoc(MEMBER, 1, overrides)));

    it('accepts the valid shape written directly', async () => {
      await assertSucceeds(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1), contactDoc(MEMBER, 1)));
    });

    it('rejects unknown fields, states, levels and ids', async () => {
      await rejectsProfile({ email: 'sk-member@example.com' });
      await rejectsProfile({ licenseNumber: 'x' });
      await rejectsProfile({ status: 'withdrawn' });
      await rejectsProfile({ status: 'paused' });
      await rejectsProfile({ skills: { carpentry: 'expert' } });
      await rejectsProfile({ skills: { 'Bad Id': 'some' } });
      await rejectsProfile({ skills: {}, otherSkills: null });
      await rejectsProfile({ serviceScope: 'everywhere' });
      await rejectsProfile({ commitments: ['forever'] });
      await rejectsProfile({ availability: ['weekday-nights'] });
      await rejectsProfile({ activities: ['kitchen', 'kitchen'] });
      await rejectsProfile({ uid: OTHER });
      await rejectsProfile({ schemaVersion: 2 });
      await rejectsProfile({ revision: 2 });
    });

    it('rejects excessive lengths, empty strings and ID-like numbers', async () => {
      await rejectsProfile({ experience: 'x'.repeat(1001) });
      await rejectsProfile({ qualifications: 'x'.repeat(501) });
      await rejectsProfile({ otherSkills: 'x'.repeat(301) });
      await rejectsProfile({ availabilityNote: 'x'.repeat(201) });
      await rejectsProfile({ experience: '' });
      await rejectsProfile({ qualifications: 'License 1234567' });
      await rejectsProfile({ skills: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`skill-${i}`, 'some'])) });
      await assertSucceeds(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1, { experience: 'x'.repeat(1000) }), contactDoc(MEMBER, 1)));
    });

    it('rejects invalid contact choices', async () => {
      await rejectsContact({ phone: true, phoneNumber: null });
      await rejectsContact({ phone: false, phoneNumber: '360-555-0142' });
      await rejectsContact({ phone: true, phoneNumber: 'call me maybe' });
      await rejectsContact({ preferredChannel: 'phone' });
      await rejectsContact({ preferredChannel: 'pigeon' });
      await rejectsContact({ emailAddress: 'sk-member@example.com' });
      await rejectsContact({ uid: OTHER });
    });

    it('keeps the two documents paired and preserves created and consent times', async () => {
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1), null));
      await assertFails(pairedWrite(as(MEMBER), MEMBER, null, contactDoc(MEMBER, 1)));
      await createSample();
      const created = await read(path(MEMBER, 'profile'));
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, { consentedAt: created!.consentedAt }), contactDoc(MEMBER, 2)));
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 3, { createdAt: created!.createdAt, consentedAt: created!.consentedAt }), contactDoc(MEMBER, 3)));
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, { createdAt: created!.createdAt, consentedAt: created!.consentedAt }), contactDoc(MEMBER, 3)));
      await assertSucceeds(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, { createdAt: created!.createdAt, consentedAt: created!.consentedAt }), contactDoc(MEMBER, 2)));
    });

    it('deletes only both documents together', async () => {
      await createSample();
      await assertFails(deleteDoc(doc(as(MEMBER), path(MEMBER, 'profile'))));
      await assertFails(deleteDoc(doc(as(MEMBER), path(MEMBER, 'contact'))));
      const db = as(MEMBER);
      const batch = writeBatch(db);
      batch.delete(doc(db, path(MEMBER, 'profile')));
      batch.delete(doc(db, path(MEMBER, 'contact')));
      await assertSucceeds(batch.commit());
    });
  });
});
