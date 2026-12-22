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
  VolunteerSkillsUnconfirmedError,
  armVolunteerSkillsFaultForTests,
  newSkillsAttemptId,
  newSkillsProfileId,
  SKILLS_PROFILE_ID_PATTERN,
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

/** Two fixed profile identities, for direct writes. */
const P1 = `p${'a'.repeat(14)}1`;
const P2 = `p${'b'.repeat(14)}2`;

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
    profileId: P1,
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
    profileId: P1,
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

  /** Creates a profile through the store and returns the saved record. */
  const createSample = (uid = MEMBER, input = sampleInput(), profileId = newSkillsProfileId()) =>
    store(uid).save(uid, { input, profileId, expectedRevision: 0, attemptId: newSkillsAttemptId(), consent: true });

  /** Saves an edit through the store, as a page that loaded `profileId` at `revision` would. */
  const edit = (uid: string, profileId: string, revision: number, input: VolunteerSkillsInput, attemptId = newSkillsAttemptId()) =>
    store(uid).save(uid, { input, profileId, expectedRevision: revision, attemptId, consent: false });

  const conflictOf = async (work: Promise<unknown>) => {
    const error = await work.then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(VolunteerSkillsConflictError);
    return (error as VolunteerSkillsConflictError).kind;
  };

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
  }, 60_000);

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    armVolunteerSkillsFaultForTests(null);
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
    it('creates an active profile with several skills, optional fields empty, recorded consent and one identity', async () => {
      const saved = await createSample(MEMBER, sampleInput({ experience: null }));
      expect(saved.profile).toMatchObject({
        status: 'active',
        revision: 1,
        consentVersion: SKILLS_CONSENT_VERSION,
        skills: { carpentry: 'experienced', 'general-repairs': 'some', cooking: 'unstated' },
        experience: null,
        qualifications: null,
      });
      expect(saved.profile.profileId).toMatch(SKILLS_PROFILE_ID_PATTERN);
      expect(saved.profile.consentedAt).toBeInstanceOf(Date);
      const contact = await read(path(MEMBER, 'contact'));
      expect(contact).toMatchObject({ uid: MEMBER, profileId: saved.profile.profileId, email: true, website: true, phone: false, phoneNumber: null, revision: 1 });
      // The account email is never copied into the registry.
      expect(JSON.stringify(await read(path(MEMBER, 'profile')))).not.toContain('@example.com');
      expect(JSON.stringify(contact)).not.toContain('@example.com');
    });

    it('refuses to activate a profile without consent', async () => {
      await expect(
        store(MEMBER).save(MEMBER, { input: sampleInput(), profileId: P1, expectedRevision: 0, attemptId: newSkillsAttemptId(), consent: false }),
      ).rejects.toBeInstanceOf(VolunteerSkillsConsentError);
      expect(await read(path(MEMBER, 'profile'))).toBeUndefined();
      // Written directly, an old or missing consent version is refused by the rules.
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1, { consentVersion: 'skills-old' }), contactDoc(MEMBER, 1)));
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1, { consentedAt: Timestamp.fromMillis(Date.now() - 3_600_000) }), contactDoc(MEMBER, 1)));
    });

    it('updates preferences, availability and contact choices, keeping the original consent and identity', async () => {
      const created = await createSample();
      const updated = await edit(
        MEMBER,
        created.profile.profileId,
        1,
        sampleInput({
          commitments: ['recurring'],
          availability: ['weekday-evenings', 'discuss'],
          availabilityNote: 'Not in January.',
          contact: { website: false, email: true, phone: true, phoneNumber: '(360) 555-0142', preferredChannel: 'phone' },
        }),
      );
      expect(updated.profile).toMatchObject({ profileId: created.profile.profileId, revision: 2, commitments: ['recurring'], availability: ['weekday-evenings', 'discuss'], availabilityNote: 'Not in January.' });
      expect(updated.profile.consentedAt?.getTime()).toBe(created.profile.consentedAt?.getTime());
      expect(updated.contact).toMatchObject({ phone: true, phoneNumber: '(360) 555-0142', preferredChannel: 'phone' });
    });

    it('pauses and resumes without changing the profile, then withdraws and deletes everything private', async () => {
      const { profile } = await createSample();
      const id = profile.profileId;
      const paused = await store(MEMBER).setStatus(MEMBER, { status: 'paused', profileId: id, expectedRevision: 1, attemptId: newSkillsAttemptId() });
      expect(paused.profile).toMatchObject({ status: 'paused', revision: 2, skills: { carpentry: 'experienced' } });
      const resumed = await store(MEMBER).setStatus(MEMBER, { status: 'active', profileId: id, expectedRevision: 2, attemptId: newSkillsAttemptId() });
      expect(resumed.profile).toMatchObject({ status: 'active', revision: 3 });

      expect(await store(MEMBER).withdraw(MEMBER, id)).toBe('withdrawn');
      expect(await read(path(MEMBER, 'profile'))).toBeUndefined();
      expect(await read(path(MEMBER, 'contact'))).toBeUndefined();
      expect(await store(MEMBER).get(MEMBER)).toBeNull();
      expect(await store(MEMBER).status(MEMBER)).toBe('none');
      // Repeated withdrawal requests are harmless.
      expect(await store(MEMBER).withdraw(MEMBER, id)).toBe('withdrawn');
      expect(await store(MEMBER).withdraw(MEMBER, id)).toBe('withdrawn');
    });

    it('editing a paused profile keeps it paused', async () => {
      const { profile } = await createSample();
      await store(MEMBER).setStatus(MEMBER, { status: 'paused', profileId: profile.profileId, expectedRevision: 1, attemptId: newSkillsAttemptId() });
      const saved = await edit(MEMBER, profile.profileId, 2, sampleInput({ otherSkills: 'Knife sharpening' }));
      expect(saved.profile).toMatchObject({ status: 'paused', otherSkills: 'Knife sharpening', revision: 3 });
    });

    it('two sessions on the same profile: the later stale save is a conflict and writes nothing', async () => {
      const { profile } = await createSample();
      // Both windows loaded revision 1. The second saves first.
      await edit(MEMBER, profile.profileId, 1, sampleInput({ otherSkills: 'Sign painting' }));
      expect(await conflictOf(edit(MEMBER, profile.profileId, 1, sampleInput({ otherSkills: 'Knife sharpening' })))).toBe('changed');
      expect(await read(path(MEMBER, 'profile'))).toMatchObject({ revision: 2, otherSkills: 'Sign painting' });
      // A window that showed no profile cannot create over the existing one.
      expect(await conflictOf(createSample())).toBe('replaced');
      expect(await read(path(MEMBER, 'profile'))).toMatchObject({ profileId: profile.profileId, revision: 2 });
    });

    it('a repeated attempt is applied once, and an attempt id cannot be reused for a different change', async () => {
      const { profile } = await createSample();
      const attemptId = newSkillsAttemptId();
      const first = await edit(MEMBER, profile.profileId, 1, sampleInput({ otherSkills: 'Welding' }), attemptId);
      const again = await edit(MEMBER, profile.profileId, 1, sampleInput({ otherSkills: 'Welding' }), attemptId);
      expect(first.profile.revision).toBe(2);
      expect(again.profile.revision).toBe(2);
      await expect(edit(MEMBER, profile.profileId, 1, sampleInput({ otherSkills: 'Glazing' }), attemptId)).rejects.toThrow('reused for a different change');
      expect(await read(path(MEMBER, 'profile'))).toMatchObject({ revision: 2, otherSkills: 'Welding' });
    });

    it('after withdrawal and re-creation at the same revision, stale saves, pauses, resumes and creations change nothing', async () => {
      const first = await createSample(MEMBER, sampleInput({ otherSkills: 'First profile' }));
      const oldId = first.profile.profileId;
      expect(await store(MEMBER).withdraw(MEMBER, oldId)).toBe('withdrawn');
      const second = await createSample(MEMBER, sampleInput({ otherSkills: 'Second profile' }));
      expect(second.profile.revision).toBe(1);
      expect(second.profile.profileId).not.toBe(oldId);

      // A window still showing the first profile (also at revision 1).
      expect(await conflictOf(edit(MEMBER, oldId, 1, sampleInput({ otherSkills: 'Stale edit' })))).toBe('replaced');
      expect(
        await conflictOf(store(MEMBER).setStatus(MEMBER, { status: 'paused', profileId: oldId, expectedRevision: 1, attemptId: newSkillsAttemptId() })),
      ).toBe('replaced');
      expect(
        await conflictOf(store(MEMBER).setStatus(MEMBER, { status: 'active', profileId: oldId, expectedRevision: 1, attemptId: newSkillsAttemptId() })),
      ).toBe('replaced');
      // Retrying the first profile's creation is not counted as done, and does not overwrite the second.
      expect(await conflictOf(createSample(MEMBER, sampleInput(), oldId))).toBe('replaced');
      expect(await read(path(MEMBER, 'profile'))).toMatchObject({ profileId: second.profile.profileId, revision: 1, otherSkills: 'Second profile', status: 'active' });
      expect(await read(path(MEMBER, 'contact'))).toMatchObject({ profileId: second.profile.profileId, revision: 1 });

      // Stale pause and resume against a withdrawn profile are conflicts too.
      expect(await store(MEMBER).withdraw(MEMBER, second.profile.profileId)).toBe('withdrawn');
      expect(
        await conflictOf(store(MEMBER).setStatus(MEMBER, { status: 'paused', profileId: second.profile.profileId, expectedRevision: 1, attemptId: newSkillsAttemptId() })),
      ).toBe('removed');
      expect(await conflictOf(edit(MEMBER, second.profile.profileId, 1, sampleInput()))).toBe('removed');
      expect(await read(path(MEMBER, 'profile'))).toBeUndefined();
    });

    it('withdrawal never deletes a later profile, including a retry after an unconfirmed withdrawal', async () => {
      const first = await createSample();
      armVolunteerSkillsFaultForTests({ operation: 'withdraw', mode: 'after-write', reconcile: 'fail' });
      await expect(store(MEMBER).withdraw(MEMBER, first.profile.profileId)).rejects.toBeInstanceOf(VolunteerSkillsUnconfirmedError);
      expect(await read(path(MEMBER, 'profile'))).toBeUndefined();

      const second = await createSample(MEMBER, sampleInput({ otherSkills: 'Recreated' }));
      // The retry of the first withdrawal finds a different profile and leaves it alone.
      expect(await store(MEMBER).withdraw(MEMBER, first.profile.profileId)).toBe('replaced');
      expect(await read(path(MEMBER, 'profile'))).toMatchObject({ profileId: second.profile.profileId, otherSkills: 'Recreated' });

      // A lost response whose check succeeds reports the withdrawal once.
      armVolunteerSkillsFaultForTests({ operation: 'withdraw', mode: 'after-write' });
      expect(await store(MEMBER).withdraw(MEMBER, second.profile.profileId)).toBe('withdrawn');
      expect(await read(path(MEMBER, 'profile'))).toBeUndefined();
      expect(await read(path(MEMBER, 'contact'))).toBeUndefined();
    });

    it('a profile with consent to an older notice may stay paused but cannot be resumed without fresh consent', async () => {
      const past = Timestamp.fromMillis(Date.now() - 86_400_000);
      await seed(path(MEMBER, 'profile'), { ...profileDoc(MEMBER, 1), status: 'paused', consentVersion: 'skills-2026-01-01', consentedAt: past, createdAt: past, updatedAt: past });
      await seed(path(MEMBER, 'contact'), { ...contactDoc(MEMBER, 1), updatedAt: past });
      await expect(
        store(MEMBER).setStatus(MEMBER, { status: 'active', profileId: P1, expectedRevision: 1, attemptId: newSkillsAttemptId() }),
      ).rejects.toBeInstanceOf(VolunteerSkillsConsentError);
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, { consentVersion: 'skills-2026-01-01', consentedAt: past, createdAt: past }), contactDoc(MEMBER, 2)));
      await assertSucceeds(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, { status: 'paused', consentVersion: 'skills-2026-01-01', consentedAt: past, createdAt: past }), contactDoc(MEMBER, 2)));
      const renewed = await store(MEMBER).save(MEMBER, { input: sampleInput(), profileId: P1, expectedRevision: 2, attemptId: newSkillsAttemptId(), consent: true });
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
      const { profile } = await createSample();
      for (const uid of [OTHER, ORGANIZER, COORD, ADMIN]) {
        await assertFails(getDoc(doc(as(uid), path(MEMBER, 'profile'))));
        await assertFails(getDoc(doc(as(uid), path(MEMBER, 'contact'))));
        await assertFails(pairedWrite(as(uid), MEMBER, profileDoc(MEMBER, 2, { profileId: profile.profileId }), contactDoc(MEMBER, 2, { profileId: profile.profileId })));
        await assertFails(deleteDoc(doc(as(uid), path(MEMBER, 'contact'))));
      }
      await expect(store(OTHER).get(MEMBER)).rejects.toThrow();
      await expect(store(OTHER).withdraw(MEMBER, profile.profileId)).rejects.toThrow();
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

    it('rejects excessive lengths and empty strings, and refuses long digit runs as a limited safeguard', async () => {
      await rejectsProfile({ experience: 'x'.repeat(1001) });
      await rejectsProfile({ qualifications: 'x'.repeat(501) });
      await rejectsProfile({ otherSkills: 'x'.repeat(301) });
      await rejectsProfile({ availabilityNote: 'x'.repeat(201) });
      await rejectsProfile({ experience: '' });
      await rejectsProfile({ qualifications: 'License 1234567' });
      await rejectsProfile({ skills: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`skill-${i}`, 'some'])) });
      await assertSucceeds(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1, { experience: 'x'.repeat(1000) }), contactDoc(MEMBER, 1)));
    });

    it('accepts ordinary descriptions that contain numbers', async () => {
      await assertSucceeds(
        pairedWrite(
          as(MEMBER),
          MEMBER,
          profileDoc(MEMBER, 1, {
            experience: 'Cooked for 250 guests; helped raise $100,000 in 2019-2023.',
            qualifications: 'Food handler card (2024), CPR level 2, 30-hour OSHA course',
          }),
          contactDoc(MEMBER, 1),
        ),
      );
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
      await createSample(MEMBER, sampleInput(), P1);
      const created = await read(path(MEMBER, 'profile'));
      const kept = { createdAt: created!.createdAt, consentedAt: created!.consentedAt };
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, { consentedAt: created!.consentedAt }), contactDoc(MEMBER, 2)));
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 3, kept), contactDoc(MEMBER, 3)));
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, kept), contactDoc(MEMBER, 3)));
      await assertSucceeds(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, kept), contactDoc(MEMBER, 2)));
    });

    it('enforces one immutable identity shared by both documents', async () => {
      await rejectsProfile({ profileId: 'not-an-id' });
      await rejectsProfile({ profileId: P1.toUpperCase() });
      const { profileId: _omitted, ...contactWithoutId } = contactDoc(MEMBER, 1);
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1), contactWithoutId));
      // Created with mismatched identities.
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 1), contactDoc(MEMBER, 1, { profileId: P2 })));
      await createSample(MEMBER, sampleInput(), P1);
      const created = await read(path(MEMBER, 'profile'));
      const kept = { createdAt: created!.createdAt, consentedAt: created!.consentedAt };
      // An update may not change the identity, of either document or both.
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, { ...kept, profileId: P2 }), contactDoc(MEMBER, 2, { profileId: P2 })));
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, kept), contactDoc(MEMBER, 2, { profileId: P2 })));
      await assertFails(pairedWrite(as(MEMBER), MEMBER, profileDoc(MEMBER, 2, { ...kept, profileId: P2 }), contactDoc(MEMBER, 2)));
      expect(await read(path(MEMBER, 'contact'))).toMatchObject({ profileId: P1, revision: 1 });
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
