import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OrganizationValidationError,
  createGroup,
  grantCoordinatorReview,
  grantGroupAccess,
  listCoordinatorGrants,
  recordEvidence,
  removeCoordinatorReview,
  renewCoordinatorReview,
  revokeGroupAccess,
  updateGroup,
  type GroupInput,
} from '../../src/lib/firebase/organization';
import {
  InterestRevisionConflictError,
  listCoordinatorInterests,
  listGroupInterests,
  listMyInterests,
  setInterestSharing,
  submitInterest,
  withdrawInterest,
} from '../../src/lib/firebase/organization-interest';
import { lodgeDateBounds } from '../../src/lib/organization/operations/interest';
import {
  ORGANIZATION_COLLECTIONS as C,
  grantIdFor,
  interestIdFor,
  type OrganizationGrantRecord,
  type OrganizationInterestRecord,
  type RecruitmentConfig,
} from '../../src/lib/organization/operations/types';

/** Milestone 1B: website coordinators review shared expressions of interest, against the real rules and adapters. */

const PROJECT_ID = 'demo-1907-fyi-coordinators';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

const ADMIN = 'co-admin';
const MEMBER = 'co-member';
const OTHER = 'co-other';
const LEGACY = 'co-legacy';
const COORD = 'co-coordinator';
const UNRELATED = 'co-unrelated';
const CONFIG = 'co-config';
const ORGANIZER = 'co-organizer';
const A = { uid: ADMIN };
const KITCHEN = 'local-kitchen';
const COMMS = 'communications';

function lodgeDay(offset: number): string {
  const base = new Date(`${lodgeDateBounds(new Date()).earliest}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + offset);
  return base.toISOString().slice(0, 10);
}

function openRecruitment(overrides: Partial<RecruitmentConfig> = {}): RecruitmentConfig {
  return { status: 'open', modes: ['serve', 'help-occasionally'], opensOn: lodgeDay(-1), closesOn: lodgeDay(30), ...overrides };
}

function group(groupId: string, overrides: Partial<GroupInput> = {}): GroupInput {
  return {
    groupId,
    classification: 'standing-committee',
    name: null,
    localSummary: 'Meets after the second regular meeting of each month.',
    recognition: 'established-by-general-laws',
    operatingStatus: 'active',
    recruitment: openRecruitment(),
    verificationStatus: 'unverified',
    verifiedDate: null,
    evidenceId: null,
    reviewBy: lodgeDay(180),
    publication: 'private',
    ...overrides,
  };
}

function userProfile(uid: string, role: string) {
  const now = Timestamp.now();
  return { uid, email: `${uid}@example.com`, displayName: `Fictional ${uid}`, photoURL: null, role, createdAt: now, updatedAt: now };
}

function contact(uid: string) {
  return { name: `Fictional ${uid}`, email: `${uid}@example.com` };
}

describe('milestone 1B: website coordinators and shared expressions of interest', () => {
  let testEnv: RulesTestEnvironment;

  function as(uid: string): Firestore {
    return testEnv.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore() as unknown as Firestore;
  }

  async function seed(path: string, data: Record<string, unknown>) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore() as unknown as Firestore, path), data);
    });
  }

  async function read<T>(path: string): Promise<T | undefined> {
    let value: T | undefined;
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const snap = await getDoc(doc(context.firestore() as unknown as Firestore, path));
      value = snap.exists() ? (snap.data() as T) : undefined;
    });
    return value;
  }

  async function auditCount(grantId: string): Promise<number> {
    let count = 0;
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore() as unknown as Firestore;
      const snap = await getDocs(query(collection(db, C.audits), where('targetType', '==', 'grant'), where('targetId', '==', grantId)));
      count = snap.size;
    });
    return count;
  }

  async function control(enabled: boolean) {
    await seed('organizationSettings/control', { enabled });
  }

  async function publish(groupId: string, overrides: Partial<GroupInput> = {}, verified: Partial<GroupInput> = {}) {
    await createGroup(as(ADMIN), A, group(groupId, overrides));
    const evidenceId = await recordEvidence(as(ADMIN), A, {
      groupId,
      targetType: 'group',
      targetId: groupId,
      kind: 'lodge-minutes-reference',
      locator: 'Board minutes binder, fictional emulator meeting',
      observedDate: '2026-11-05',
      reviewBy: '2027-05-01',
      supersedesEvidenceId: null,
    });
    await updateGroup(as(ADMIN), A, groupId, 1, { verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceId, ...verified }, 'verification');
    await updateGroup(as(ADMIN), A, groupId, 2, { publication: 'approved' }, 'publication-review');
  }

  async function publishKitchen() {
    await publish(KITCHEN, {
      classification: 'local-committee',
      name: 'Kitchen Committee',
      localSummary: 'Fictional example: helps plan and staff the lodge kitchen.',
      recognition: 'under-review',
      operatingStatus: 'inactive',
      recruitment: { status: 'closed', modes: [], opensOn: null, closesOn: null },
    }, { recognition: 'recognized', operatingStatus: 'active', recruitment: openRecruitment() });
  }

  /** A grant written directly, for states the adapter will not create (an expired grant). */
  async function seedGrant(uid: string, groupId: string, overrides: Record<string, unknown> = {}) {
    const at = Timestamp.now();
    await seed(`${C.grants}/${grantIdFor(uid, groupId)}`, {
      uid,
      groupId,
      capabilities: ['review-interest'],
      status: 'active',
      expiresAt: Timestamp.fromMillis(Date.now() - 60_000),
      revokedAt: null,
      version: 1,
      lastAuditId: 'oa_seeded_grant',
      createdAt: at,
      updatedAt: at,
      ...overrides,
    });
  }

  function interestPath(uid: string, groupId: string) {
    return `${C.interests}/${interestIdFor(uid, groupId)}`;
  }

  function queue(db: Firestore, groupId: string) {
    return query(
      collection(db, C.interests),
      where('groupId', '==', groupId),
      where('status', '==', 'submitted'),
      where('coordinatorSharing', '==', true),
    );
  }

  function grantOf(uid: string, groupId: string) {
    return read<OrganizationGrantRecord & { version: number }>(`${C.grants}/${grantIdFor(uid, groupId)}`);
  }

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
  }, 60_000);

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await seed(`users/${ADMIN}`, userProfile(ADMIN, 'administrator'));
    for (const uid of [MEMBER, OTHER, LEGACY, COORD, UNRELATED, CONFIG]) await seed(`users/${uid}`, userProfile(uid, 'member'));
    await seed(`users/${ORGANIZER}`, userProfile(ORGANIZER, 'volunteer-organizer'));
    await control(true);
    await publishKitchen();
    await publish(COMMS);
  });

  describe('administrator coordinator management', () => {
    it('creates coordinator review alone, with an audit, and treats a repeat as already done', async () => {
      expect(await grantCoordinatorReview(as(ADMIN), A, { uid: COORD, groupId: KITCHEN })).toBe('created');
      const grant = (await grantOf(COORD, KITCHEN))!;
      expect(grant).toMatchObject({ capabilities: ['review-interest'], status: 'active', version: 1 });
      expect(await auditCount(grantIdFor(COORD, KITCHEN))).toBe(1);
      expect(await read(`${C.audits}/${grant.lastAuditId}`)).toMatchObject({
        byUid: ADMIN, targetType: 'grant', targetId: grantIdFor(COORD, KITCHEN), groupId: KITCHEN,
      });
      expect(await grantCoordinatorReview(as(ADMIN), A, { uid: COORD, groupId: KITCHEN })).toBe('already');
      expect((await grantOf(COORD, KITCHEN))!.version).toBe(1);
      expect(await auditCount(grantIdFor(COORD, KITCHEN))).toBe(1);
      const listed = await listCoordinatorGrants(as(ADMIN), KITCHEN);
      expect(listed.items.map((row) => row.uid)).toEqual([COORD]);
      expect(listed.nextCursor).toBeNull();
    });

    it('pages through every coordinator grant, past unrelated grants and the first page', async () => {
      const at = Timestamp.now();
      const future = Timestamp.fromMillis(Date.now() + 86_400_000);
      // Unrelated grants sort first and would fill a page if the capability were filtered afterwards.
      for (let index = 0; index < 4; index += 1) {
        await seedGrant(`a-unrelated-${index}`, KITCHEN, { capabilities: ['read-group-config'], expiresAt: future });
      }
      for (let index = 0; index < 5; index += 1) {
        await seedGrant(`b-coordinator-${index}`, KITCHEN, { expiresAt: future, createdAt: at, updatedAt: at });
      }
      await seedGrant('b-coordinator-other-group', COMMS, { expiresAt: future });
      const seen: string[] = [];
      let cursor = null as Awaited<ReturnType<typeof listCoordinatorGrants>>['nextCursor'];
      let pages = 0;
      do {
        const page = await listCoordinatorGrants(as(ADMIN), KITCHEN, cursor, 2);
        seen.push(...page.items.map((row) => row.uid));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor && pages < 10);
      expect(seen).toEqual([0, 1, 2, 3, 4].map((index) => `b-coordinator-${index}`));
      // The last one can be managed like any other.
      expect(await removeCoordinatorReview(as(ADMIN), A, grantIdFor('b-coordinator-4', KITCHEN), 1)).toBe('revoked');
      await assertFails(getDocs(query(collection(as(COORD), C.grants), where('groupId', '==', KITCHEN), where('capabilities', 'array-contains', 'review-interest'))));
    });

    it('adds to an active grant and removes again without touching other capabilities or the expiry', async () => {
      await grantGroupAccess(as(ADMIN), A, { uid: CONFIG, groupId: KITCHEN, capabilities: ['read-group-config', 'read-evidence'], days: 30 });
      const before = (await grantOf(CONFIG, KITCHEN))!;
      expect(await grantCoordinatorReview(as(ADMIN), A, { uid: CONFIG, groupId: KITCHEN, days: 300 })).toBe('added');
      const added = (await grantOf(CONFIG, KITCHEN))!;
      expect(added.capabilities).toEqual(['read-group-config', 'read-evidence', 'review-interest']);
      expect((added.expiresAt as Timestamp).toMillis()).toBe((before.expiresAt as Timestamp).toMillis());

      expect(await removeCoordinatorReview(as(ADMIN), A, grantIdFor(CONFIG, KITCHEN), added.version)).toBe('removed');
      const removed = (await grantOf(CONFIG, KITCHEN))!;
      expect(removed).toMatchObject({ capabilities: ['read-group-config', 'read-evidence'], status: 'active', revokedAt: null });
      expect((removed.expiresAt as Timestamp).toMillis()).toBe((before.expiresAt as Timestamp).toMillis());
      expect(await auditCount(grantIdFor(CONFIG, KITCHEN))).toBe(3);
      // The other responsibilities still work.
      await assertSucceeds(getDoc(doc(as(CONFIG), `${C.groups}/${KITCHEN}`)));
    });

    it('revokes a coordinator-only grant, refuses a stale version, and renews it explicitly', async () => {
      await grantCoordinatorReview(as(ADMIN), A, { uid: COORD, groupId: KITCHEN });
      const id = grantIdFor(COORD, KITCHEN);
      await expect(removeCoordinatorReview(as(ADMIN), A, id, 7)).rejects.toThrow();
      expect(await removeCoordinatorReview(as(ADMIN), A, id, 1)).toBe('revoked');
      expect(await grantOf(COORD, KITCHEN)).toMatchObject({ status: 'revoked', version: 2 });
      await expect(removeCoordinatorReview(as(ADMIN), A, id, 2)).rejects.toBeInstanceOf(OrganizationValidationError);
      await renewCoordinatorReview(as(ADMIN), A, id, 2, 90);
      const renewed = (await grantOf(COORD, KITCHEN))!;
      expect(renewed).toMatchObject({ status: 'active', capabilities: ['review-interest'], revokedAt: null, version: 3 });
      await expect(renewCoordinatorReview(as(ADMIN), A, id, 3)).rejects.toBeInstanceOf(OrganizationValidationError);
    });

    it('renews a lapsed grant with coordinator review only, never restoring other lapsed capabilities', async () => {
      await grantGroupAccess(as(ADMIN), A, { uid: CONFIG, groupId: KITCHEN, capabilities: ['read-group-config', 'manage-group-config'] });
      await revokeGroupAccess(as(ADMIN), A, grantIdFor(CONFIG, KITCHEN), 1);
      expect(await grantCoordinatorReview(as(ADMIN), A, { uid: CONFIG, groupId: KITCHEN })).toBe('renewed');
      expect(await grantOf(CONFIG, KITCHEN)).toMatchObject({ status: 'active', capabilities: ['review-interest'] });
      await assertFails(getDoc(doc(as(CONFIG), `${C.groups}/${KITCHEN}`)));
    });

    it('leaves an expired grant with other capabilities unchanged on removal, and renews coordinator review only', async () => {
      await seedGrant(CONFIG, KITCHEN, { capabilities: ['read-group-config', 'review-interest'] });
      const id = grantIdFor(CONFIG, KITCHEN);
      await expect(removeCoordinatorReview(as(ADMIN), A, id, 1)).rejects.toBeInstanceOf(OrganizationValidationError);
      await renewCoordinatorReview(as(ADMIN), A, id, 1);
      expect(await grantOf(CONFIG, KITCHEN)).toMatchObject({ status: 'active', capabilities: ['review-interest'], version: 2 });
    });

    it('refuses self-grants, administrators, unknown accounts, non-administrators and disabled operations', async () => {
      await expect(grantCoordinatorReview(as(ADMIN), A, { uid: ADMIN, groupId: KITCHEN })).rejects.toBeInstanceOf(OrganizationValidationError);
      await seed(`users/co-admin-two`, userProfile('co-admin-two', 'administrator'));
      await expect(grantCoordinatorReview(as(ADMIN), A, { uid: 'co-admin-two', groupId: KITCHEN })).rejects.toThrow();
      await expect(grantCoordinatorReview(as(ADMIN), A, { uid: 'co-nobody', groupId: KITCHEN })).rejects.toThrow();
      await expect(grantCoordinatorReview(as(COORD), { uid: COORD }, { uid: OTHER, groupId: KITCHEN })).rejects.toThrow();
      await expect(grantCoordinatorReview(as(ADMIN), A, { uid: COORD, groupId: 'local-unknown' })).rejects.toThrow();
      await expect(grantCoordinatorReview(as(ADMIN), A, { uid: COORD, groupId: KITCHEN, days: 401 })).rejects.toBeInstanceOf(OrganizationValidationError);
      await control(false);
      await expect(grantCoordinatorReview(as(ADMIN), A, { uid: COORD, groupId: KITCHEN })).rejects.toThrow();
      expect(await grantOf(COORD, KITCHEN)).toBeUndefined();
    });

    it('keeps grant records private to administrators and the holder', async () => {
      await grantCoordinatorReview(as(ADMIN), A, { uid: COORD, groupId: KITCHEN });
      await assertSucceeds(getDoc(doc(as(COORD), `${C.grants}/${grantIdFor(COORD, KITCHEN)}`)));
      await assertFails(getDoc(doc(as(OTHER), `${C.grants}/${grantIdFor(COORD, KITCHEN)}`)));
      await assertFails(getDocs(query(collection(as(COORD), C.grants), where('groupId', '==', KITCHEN))));
    });
  });

  describe('coordinator queue', () => {
    beforeEach(async () => {
      await grantCoordinatorReview(as(ADMIN), A, { uid: COORD, groupId: KITCHEN });
      await grantCoordinatorReview(as(ADMIN), A, { uid: UNRELATED, groupId: COMMS });
      await grantGroupAccess(as(ADMIN), A, {
        uid: CONFIG,
        groupId: KITCHEN,
        capabilities: ['read-group-config', 'manage-group-config', 'read-assignments', 'read-evidence'],
      });
    });

    it('shows a shared request with its contact snapshot and preference, and nothing unshared', async () => {
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve', { contact: contact(MEMBER) });
      await submitInterest(as(OTHER), OTHER, KITCHEN, 'help-occasionally');
      const page = await listCoordinatorInterests(as(COORD), KITCHEN);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        uid: MEMBER,
        mode: 'serve',
        status: 'submitted',
        coordinatorSharing: true,
        contactName: `Fictional ${MEMBER}`,
        contactEmail: `${MEMBER}@example.com`,
      });
      await assertSucceeds(getDoc(doc(as(COORD), interestPath(MEMBER, KITCHEN))));
      await assertFails(getDoc(doc(as(COORD), interestPath(OTHER, KITCHEN))));
      // Administrators still see everything; members still see their own.
      expect((await listGroupInterests(as(ADMIN), KITCHEN)).items.map((row) => row.uid).sort()).toEqual([MEMBER, OTHER]);
      expect((await listMyInterests(as(OTHER), OTHER)).map((row) => row.groupId)).toEqual([KITCHEN]);
    });

    it('refuses queries that could return unshared, withdrawn or other groups’ requests', async () => {
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve', { contact: contact(MEMBER) });
      const interests = collection(as(COORD), C.interests);
      await assertFails(getDocs(query(interests, where('groupId', '==', KITCHEN))));
      await assertFails(getDocs(query(interests, where('groupId', '==', KITCHEN), where('status', '==', 'submitted'))));
      await assertFails(getDocs(query(interests, where('groupId', '==', KITCHEN), where('coordinatorSharing', '==', true))));
      await assertFails(getDocs(query(interests, where('coordinatorSharing', '==', true), where('status', '==', 'submitted'))));
      await assertFails(getDocs(queue(as(COORD), COMMS)));
      await assertFails(getDocs(interests));
      await assertSucceeds(getDocs(queue(as(COORD), KITCHEN)));
    });

    it('gives nothing to unrelated coordinators, configuration holders, organizers, members or visitors', async () => {
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve', { contact: contact(MEMBER) });
      for (const uid of [UNRELATED, CONFIG, ORGANIZER, OTHER]) {
        await assertFails(getDocs(queue(as(uid), KITCHEN)));
        await assertFails(getDoc(doc(as(uid), interestPath(MEMBER, KITCHEN))));
        await expect(listCoordinatorInterests(as(uid), KITCHEN)).rejects.toThrow();
      }
      const anon = testEnv.unauthenticatedContext().firestore() as unknown as Firestore;
      await assertFails(getDocs(queue(anon, KITCHEN)));
      await assertFails(getDoc(doc(anon, interestPath(MEMBER, KITCHEN))));
    });

    it('confers no access to account profiles, group records, evidence, audits, grants or settings', async () => {
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve', { contact: contact(MEMBER) });
      const db = as(COORD);
      await assertFails(getDoc(doc(db, `users/${MEMBER}`)));
      await assertFails(getDocs(query(collection(db, 'users'), limit(5))));
      await assertFails(getDocs(query(collection(db, 'users'), where('email', '==', `${MEMBER}@example.com`))));
      await assertFails(getDoc(doc(db, `${C.groups}/${KITCHEN}`)));
      await assertFails(getDocs(query(collection(db, C.evidence), where('groupId', '==', KITCHEN))));
      await assertFails(getDocs(query(collection(db, C.audits), where('groupId', '==', KITCHEN))));
      await assertFails(getDoc(doc(db, `${C.grants}/${grantIdFor(CONFIG, KITCHEN)}`)));
      await assertFails(getDoc(doc(db, 'organizationSettings/lodge')));
      await assertFails(getDoc(doc(db, 'organizationSettings/control')));
      await assertFails(getDocs(query(collection(db, C.assignments), where('groupId', '==', KITCHEN))));
      // Coordinators cannot write members' requests.
      await assertFails(updateDoc(doc(db, interestPath(MEMBER, KITCHEN)), {
        coordinatorSharing: false, contactName: null, contactEmail: null, version: 2, updatedAt: serverTimestamp(),
      }));
    });

    it('serves several groups to a coordinator with a grant for each', async () => {
      await grantCoordinatorReview(as(ADMIN), A, { uid: COORD, groupId: COMMS });
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'help-occasionally', { contact: contact(MEMBER) });
      await submitInterest(as(OTHER), OTHER, COMMS, 'serve', { contact: contact(OTHER) });
      expect((await listCoordinatorInterests(as(COORD), KITCHEN)).items.map((row) => row.uid)).toEqual([MEMBER]);
      expect((await listCoordinatorInterests(as(COORD), COMMS)).items.map((row) => row.uid)).toEqual([OTHER]);
      expect((await listCoordinatorInterests(as(UNRELATED), COMMS)).items.map((row) => row.uid)).toEqual([OTHER]);
      await expect(listCoordinatorInterests(as(UNRELATED), KITCHEN)).rejects.toThrow();
    });

    it('stops at expiry, revocation and while operations are off; administrators keep reading', async () => {
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve', { contact: contact(MEMBER) });
      await control(false);
      await expect(listCoordinatorInterests(as(COORD), KITCHEN)).rejects.toThrow();
      await assertFails(getDoc(doc(as(COORD), interestPath(MEMBER, KITCHEN))));
      expect((await listGroupInterests(as(ADMIN), KITCHEN)).items).toHaveLength(1);
      await control(true);
      expect((await listCoordinatorInterests(as(COORD), KITCHEN)).items).toHaveLength(1);

      await seedGrant(COORD, KITCHEN);
      await expect(listCoordinatorInterests(as(COORD), KITCHEN)).rejects.toThrow();
      await seedGrant(COORD, KITCHEN, { expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000) });
      expect((await listCoordinatorInterests(as(COORD), KITCHEN)).items).toHaveLength(1);
      await removeCoordinatorReview(as(ADMIN), A, grantIdFor(COORD, KITCHEN), 1);
      await expect(listCoordinatorInterests(as(COORD), KITCHEN)).rejects.toThrow();
      await assertFails(getDoc(doc(as(COORD), interestPath(MEMBER, KITCHEN))));
      // The account itself is untouched.
      expect(await read(`users/${COORD}`)).toMatchObject({ role: 'member' });
      await assertSucceeds(getDoc(doc(as(COORD), `users/${COORD}`)));
    });

    it('drops a request from the queue on withdrawal and clears its contact snapshot', async () => {
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve', { contact: contact(MEMBER) });
      await withdrawInterest(as(MEMBER), MEMBER, KITCHEN);
      expect(await read(interestPath(MEMBER, KITCHEN))).toMatchObject({
        status: 'withdrawn', coordinatorSharing: false, contactName: null, contactEmail: null,
      });
      expect((await listCoordinatorInterests(as(COORD), KITCHEN)).items).toEqual([]);
      await assertFails(getDoc(doc(as(COORD), interestPath(MEMBER, KITCHEN))));
      // Resubmitting asks again: without consent it stays unshared.
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'help-occasionally');
      expect((await listCoordinatorInterests(as(COORD), KITCHEN)).items).toEqual([]);
      await submitInterest(as(OTHER), OTHER, KITCHEN, 'serve');
      await withdrawInterest(as(OTHER), OTHER, KITCHEN);
      await submitInterest(as(OTHER), OTHER, KITCHEN, 'serve', { contact: contact(OTHER) });
      expect((await listCoordinatorInterests(as(COORD), KITCHEN)).items.map((row) => row.uid)).toEqual([OTHER]);
    });

    it('never exposes a legacy request until its member authorizes sharing, and stops when they revoke', async () => {
      await seed(interestPath(LEGACY, KITCHEN), {
        uid: LEGACY, groupId: KITCHEN, mode: 'serve', status: 'submitted', version: 1,
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(), submittedAt: Timestamp.now(), withdrawnAt: null,
      });
      expect((await listCoordinatorInterests(as(COORD), KITCHEN)).items).toEqual([]);
      await assertFails(getDoc(doc(as(COORD), interestPath(LEGACY, KITCHEN))));
      expect((await listGroupInterests(as(ADMIN), KITCHEN)).items.map((row) => row.uid)).toEqual([LEGACY]);

      expect((await setInterestSharing(as(LEGACY), LEGACY, KITCHEN, contact(LEGACY), 1)).outcome).toBe('shared');
      expect(await read(interestPath(LEGACY, KITCHEN))).toMatchObject({ mode: 'serve', status: 'submitted', version: 2, coordinatorSharing: true });
      expect((await listCoordinatorInterests(as(COORD), KITCHEN)).items.map((row) => row.uid)).toEqual([LEGACY]);

      expect((await setInterestSharing(as(LEGACY), LEGACY, KITCHEN, null, 2)).outcome).toBe('unshared');
      expect((await setInterestSharing(as(LEGACY), LEGACY, KITCHEN, null, 3)).outcome).toBe('unchanged');
      expect((await listCoordinatorInterests(as(COORD), KITCHEN)).items).toEqual([]);
      await assertFails(getDoc(doc(as(COORD), interestPath(LEGACY, KITCHEN))));
    });

    it('lets members stop sharing while operations are off, but not start', async () => {
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve', { contact: contact(MEMBER) });
      await submitInterest(as(OTHER), OTHER, KITCHEN, 'serve');
      await control(false);
      await expect(setInterestSharing(as(OTHER), OTHER, KITCHEN, contact(OTHER), 1)).rejects.toThrow();
      expect((await setInterestSharing(as(MEMBER), MEMBER, KITCHEN, null, 1)).outcome).toBe('unshared');
      expect(await read(interestPath(MEMBER, KITCHEN))).toMatchObject({ coordinatorSharing: false, contactName: null, contactEmail: null });
    });

    it('applies a sharing decision only to the revision the member reviewed', async () => {
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve');
      // Another tab withdraws and resubmits without sharing: the record is now at version 3.
      await withdrawInterest(as(MEMBER), MEMBER, KITCHEN);
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'help-occasionally');
      const before = (await read<OrganizationInterestRecord>(interestPath(MEMBER, KITCHEN)))!;
      expect(before).toMatchObject({ version: 3, coordinatorSharing: false });

      // The first tab still shows version 1; its decision is refused and nothing is written.
      await expect(setInterestSharing(as(MEMBER), MEMBER, KITCHEN, contact(MEMBER), 1)).rejects.toBeInstanceOf(InterestRevisionConflictError);
      expect(await read(interestPath(MEMBER, KITCHEN))).toMatchObject({ version: 3, coordinatorSharing: false, contactName: null, contactEmail: null });
      expect((await listCoordinatorInterests(as(COORD), KITCHEN)).items).toEqual([]);

      // A decision made on the current revision applies; repeating it is idempotent at any revision.
      expect((await setInterestSharing(as(MEMBER), MEMBER, KITCHEN, contact(MEMBER), 3)).outcome).toBe('shared');
      expect((await setInterestSharing(as(MEMBER), MEMBER, KITCHEN, contact(MEMBER), 3)).outcome).toBe('unchanged');
      expect(await read(interestPath(MEMBER, KITCHEN))).toMatchObject({ version: 4, coordinatorSharing: true });

      // A stale "stop sharing" is refused too, so it cannot undo a newer decision without review.
      await expect(setInterestSharing(as(MEMBER), MEMBER, KITCHEN, null, 3)).rejects.toBeInstanceOf(InterestRevisionConflictError);
      expect(await read(interestPath(MEMBER, KITCHEN))).toMatchObject({ version: 4, coordinatorSharing: true });

      // A stale decision on a withdrawn request is a conflict, not a silent no-op.
      await withdrawInterest(as(MEMBER), MEMBER, KITCHEN);
      await expect(setInterestSharing(as(MEMBER), MEMBER, KITCHEN, contact(MEMBER), 4)).rejects.toBeInstanceOf(InterestRevisionConflictError);
      await expect(setInterestSharing(as(MEMBER), MEMBER, KITCHEN, contact(MEMBER), 0)).rejects.toBeInstanceOf(OrganizationValidationError);
    });

    it('refuses consent from a submission review that is older than the record', async () => {
      await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve');
      await withdrawInterest(as(MEMBER), MEMBER, KITCHEN);
      // A tab reviewed the request when it did not exist yet (revision 0) and chose to share.
      await expect(
        submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve', { contact: contact(MEMBER), reviewedVersion: 0 }),
      ).rejects.toBeInstanceOf(InterestRevisionConflictError);
      expect(await read(interestPath(MEMBER, KITCHEN))).toMatchObject({ status: 'withdrawn', version: 2, coordinatorSharing: false });
      // Reviewed at the current revision, the same choice applies.
      expect((await submitInterest(as(MEMBER), MEMBER, KITCHEN, 'serve', { contact: contact(MEMBER), reviewedVersion: 2 })).outcome).toBe('resubmitted');
      expect(await read(interestPath(MEMBER, KITCHEN))).toMatchObject({ status: 'submitted', version: 3, coordinatorSharing: true });
      // Without consent, a stale review still resubmits as before (nothing is disclosed).
      await withdrawInterest(as(OTHER), OTHER, KITCHEN).catch(() => undefined);
      await submitInterest(as(OTHER), OTHER, KITCHEN, 'serve');
      await withdrawInterest(as(OTHER), OTHER, KITCHEN);
      expect((await submitInterest(as(OTHER), OTHER, KITCHEN, 'serve', { reviewedVersion: 0 })).outcome).toBe('resubmitted');
    });

    it('refuses forged, partial or oversized contact snapshots and sharing changes that edit anything else', async () => {
      const path = interestPath(MEMBER, KITCHEN);
      const base = {
        uid: MEMBER, groupId: KITCHEN, mode: 'serve', status: 'submitted', version: 1,
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(), submittedAt: serverTimestamp(), withdrawnAt: null,
      };
      const ref = doc(as(MEMBER), path);
      await assertFails(setDoc(ref, { ...base, coordinatorSharing: true, contactName: 'Fictional', contactEmail: 'someone-else@example.com' }));
      await assertFails(setDoc(ref, { ...base, coordinatorSharing: true, contactName: '', contactEmail: `${MEMBER}@example.com` }));
      await assertFails(setDoc(ref, { ...base, coordinatorSharing: true, contactName: 'x'.repeat(121), contactEmail: `${MEMBER}@example.com` }));
      await assertFails(setDoc(ref, { ...base, coordinatorSharing: false, contactName: 'Fictional', contactEmail: null }));
      await assertFails(setDoc(ref, { ...base, coordinatorSharing: 'yes', contactName: null, contactEmail: null }));
      await assertFails(setDoc(ref, { ...base, coordinatorSharing: true, contactName: 'Fictional', contactEmail: `${MEMBER}@example.com`, phone: '555-0100' }));
      await assertFails(setDoc(ref, base));
      await assertSucceeds(setDoc(ref, { ...base, coordinatorSharing: true, contactName: 'Fictional', contactEmail: `${MEMBER}@example.com` }));

      await assertFails(updateDoc(ref, { coordinatorSharing: false, contactName: null, contactEmail: null, mode: 'help-occasionally', version: 2, updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(ref, { contactEmail: 'someone-else@example.com', version: 2, updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(ref, { status: 'withdrawn', withdrawnAt: serverTimestamp(), version: 2, updatedAt: serverTimestamp() }));
      await assertSucceeds(updateDoc(ref, {
        status: 'withdrawn', withdrawnAt: serverTimestamp(), coordinatorSharing: false, contactName: null, contactEmail: null,
        version: 2, updatedAt: serverTimestamp(),
      }));
      const stored = (await read<OrganizationInterestRecord>(path))!;
      expect(stored).toMatchObject({ status: 'withdrawn', coordinatorSharing: false });
    });

    it('pages through a coordinator queue without skipping or repeating', async () => {
      for (let index = 0; index < 5; index += 1) {
        const uid = `co-paged-${index}`;
        const at = Timestamp.fromMillis(1_800_000_000_000 + index);
        await seed(interestPath(uid, KITCHEN), {
          uid, groupId: KITCHEN, mode: index % 2 === 0 ? 'serve' : 'help-occasionally', status: 'submitted', version: 1,
          createdAt: at, updatedAt: at, submittedAt: at, withdrawnAt: null,
          coordinatorSharing: true, contactName: `Fictional ${uid}`, contactEmail: `${uid}@example.com`,
        });
      }
      await seed(interestPath('co-paged-unshared', KITCHEN), {
        uid: 'co-paged-unshared', groupId: KITCHEN, mode: 'serve', status: 'submitted', version: 1,
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(), submittedAt: Timestamp.now(), withdrawnAt: null,
        coordinatorSharing: false, contactName: null, contactEmail: null,
      });
      const first = await listCoordinatorInterests(as(COORD), KITCHEN, null, 2);
      const second = await listCoordinatorInterests(as(COORD), KITCHEN, first.nextCursor, 2);
      const third = await listCoordinatorInterests(as(COORD), KITCHEN, second.nextCursor, 2);
      expect(first.nextCursor).not.toBeNull();
      expect(third.nextCursor).toBeNull();
      expect([...first.items, ...second.items, ...third.items].map((row) => row.uid)).toEqual(
        [4, 3, 2, 1, 0].map((index) => `co-paged-${index}`),
      );
    });
  });
});
