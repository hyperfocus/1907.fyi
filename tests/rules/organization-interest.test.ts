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
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OrganizationValidationError,
  createGroup,
  getPublicGroup,
  grantGroupAccess,
  listPublicGroups,
  recordEvidence,
  updateGroup,
  type GroupInput,
} from '../../src/lib/firebase/organization';
import {
  getMyInterest,
  listGroupInterests,
  listMyInterests,
  submitInterest,
  withdrawInterest,
} from '../../src/lib/firebase/organization-interest';
import { lodgeDateBounds } from '../../src/lib/organization/operations/interest';
import { changedFields } from '../../src/lib/organization/operations/lifecycle';
import {
  ORGANIZATION_COLLECTIONS as C,
  grantCapabilities,
  interestIdFor,
  type OrganizationInterestRecord,
  type OrganizationPublicGroupRecord,
  type RecruitmentConfig,
} from '../../src/lib/organization/operations/types';

/** Milestone 1A: public group display and expressions of interest, against the real rules and adapters. */

const PROJECT_ID = 'demo-1907-fyi-interest';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

const ADMIN = 'int-admin';
const MEMBER = 'int-member';
const OTHER = 'int-other';
const COORDINATOR = 'int-coordinator';
const ORGANIZER = 'int-organizer';
const A = { uid: ADMIN };

function lodgeDay(offset: number): string {
  const base = new Date(`${lodgeDateBounds(new Date()).earliest}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + offset);
  return base.toISOString().slice(0, 10);
}

function openRecruitment(overrides: Partial<RecruitmentConfig> = {}): RecruitmentConfig {
  return {
    status: 'open',
    modes: ['serve', 'chair', 'help-occasionally'],
    opensOn: lodgeDay(-1),
    closesOn: lodgeDay(30),
    ...overrides,
  };
}

function standingGroup(groupId: string, overrides: Partial<GroupInput> = {}): GroupInput {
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
  return { uid, email: `${uid}@example.com`, displayName: uid, photoURL: null, role, createdAt: now, updatedAt: now };
}

describe('milestone 1A: public group display and expressions of interest', () => {
  let testEnv: RulesTestEnvironment;

  function as(uid: string): Firestore {
    return testEnv.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore() as unknown as Firestore;
  }

  function anon(): Firestore {
    return testEnv.unauthenticatedContext().firestore() as unknown as Firestore;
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

  async function control(enabled: boolean) {
    await seed('organizationSettings/control', { enabled });
  }

  async function evidence(groupId: string): Promise<string> {
    return recordEvidence(as(ADMIN), A, {
      groupId,
      targetType: 'group',
      targetId: groupId,
      kind: 'lodge-minutes-reference',
      locator: 'Board minutes binder, fictional emulator meeting',
      observedDate: '2026-11-05',
      reviewBy: '2027-05-01',
      supersedesEvidenceId: null,
    });
  }

  /** Creates a standing group, verifies it and approves it. Leaves it at version 3. */
  async function publishStanding(groupId: string, overrides: Partial<GroupInput> = {}) {
    await createGroup(as(ADMIN), A, standingGroup(groupId, overrides));
    const ev = await evidence(groupId);
    await updateGroup(as(ADMIN), A, groupId, 1, { verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceId: ev }, 'verification');
    await updateGroup(as(ADMIN), A, groupId, 2, { publication: 'approved' }, 'publication-review');
  }

  /** The fictional Kitchen Committee: a recognized local committee. Leaves it at version 3. */
  async function publishKitchen(patch: Partial<GroupInput> = {}) {
    await createGroup(as(ADMIN), A, standingGroup('local-kitchen', {
      classification: 'local-committee',
      name: 'Kitchen Committee',
      localSummary: 'Fictional example: helps plan and staff the lodge kitchen.',
      recognition: 'under-review',
      operatingStatus: 'inactive',
      recruitment: { status: 'closed', modes: [], opensOn: null, closesOn: null },
    }));
    const ev = await evidence('local-kitchen');
    await updateGroup(as(ADMIN), A, 'local-kitchen', 1, {
      verificationStatus: 'verified',
      verifiedDate: '2026-12-01',
      evidenceId: ev,
      recognition: 'recognized',
      operatingStatus: 'active',
      recruitment: openRecruitment({ modes: ['help-occasionally'] }),
      ...patch,
    }, 'verification');
    await updateGroup(as(ADMIN), A, 'local-kitchen', 2, { publication: 'approved' }, 'publication-review');
  }

  /** Pauses the Kitchen Committee with fresh verification, as recognition requires, and re-approves it. */
  async function pauseKitchen() {
    await updateGroup(as(ADMIN), A, 'local-kitchen', 3, {
      operatingStatus: 'paused',
      recruitment: { status: 'paused', modes: ['help-occasionally'], opensOn: null, closesOn: null },
      verifiedDate: '2026-12-02',
    }, 'correction', { verify: true });
    await updateGroup(as(ADMIN), A, 'local-kitchen', 4, { publication: 'approved' }, 'publication-review');
  }

  /** Changes a group and approves the result again, as an administrator would. */
  async function reapprove(groupId: string, version: number, patch: Partial<GroupInput>) {
    await updateGroup(as(ADMIN), A, groupId, version, patch, 'correction');
    await updateGroup(as(ADMIN), A, groupId, version + 1, { publication: 'approved' }, 'publication-review');
  }

  function interestPath(uid: string, groupId: string) {
    return `${C.interests}/${interestIdFor(uid, groupId)}`;
  }

  function rawInterest(uid: string, groupId: string, overrides: Record<string, unknown> = {}) {
    return {
      uid,
      groupId,
      mode: 'serve',
      status: 'submitted',
      version: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      submittedAt: serverTimestamp(),
      withdrawnAt: null,
      coordinatorSharing: false,
      contactName: null,
      contactEmail: null,
      ...overrides,
    };
  }

  /** A raw admin group save with its audit, without updating the public display. */
  async function rawGroupUpdate(groupId: string, patch: Record<string, unknown>) {
    const db = as(ADMIN);
    const before = (await read<Record<string, unknown>>(`${C.groups}/${groupId}`))!;
    const after = { ...before, ...patch };
    const auditId = `oa_raw_${Math.random().toString(36).slice(2, 12)}`;
    const batch = writeBatch(db);
    batch.set(doc(db, C.audits, auditId), {
      action: 'update',
      targetType: 'group',
      targetId: groupId,
      groupId,
      byUid: ADMIN,
      at: serverTimestamp(),
      beforeVersion: before.version,
      afterVersion: Number(before.version) + 1,
      beforeStatus: before.recognition,
      afterStatus: after.recognition,
      changedFields: changedFields(before, after),
      reasonCode: 'correction',
    });
    batch.update(doc(db, C.groups, groupId), {
      ...patch,
      version: Number(before.version) + 1,
      lastAuditId: auditId,
      updatedAt: serverTimestamp(),
    });
    return batch.commit();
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
    await seed(`users/${MEMBER}`, userProfile(MEMBER, 'member'));
    await seed(`users/${OTHER}`, userProfile(OTHER, 'member'));
    await seed(`users/${COORDINATOR}`, userProfile(COORDINATOR, 'member'));
    await seed(`users/${ORGANIZER}`, userProfile(ORGANIZER, 'volunteer-organizer'));
    await control(true);
  });

  describe('public group display', () => {
    it('is created on approval with only approved fields, no chair recruitment and the review date', async () => {
      await publishStanding('communications');
      const display = await getPublicGroup(anon(), 'communications');
      expect(display).not.toBeNull();
      expect(Object.keys(display!).sort()).toEqual([
        'approvedVersion', 'classification', 'groupId', 'localSummary', 'name', 'operatingStatus',
        'recognition', 'recruitment', 'updatedAt', 'visibleUntil',
      ]);
      expect(display!.recruitment.modes).toEqual(['serve', 'help-occasionally']);
      expect(display!.approvedVersion).toBe(3);
      expect(display!.visibleUntil).toBe(lodgeDay(180));
      expect(JSON.stringify(display)).not.toMatch(/evidence|audit|uid/i);
      const listed = await listPublicGroups(anon());
      expect(listed.map((row) => row.groupId)).toEqual(['communications']);
    });

    it('is not created for an approved group without a review date', async () => {
      await publishStanding('communications', { reviewBy: null });
      expect(await getPublicGroup(anon(), 'communications')).toBeNull();
    });

    it('is not created for an unrecognized or inactive local group even when approved', async () => {
      await createGroup(as(ADMIN), A, standingGroup('local-garden', {
        classification: 'local-committee', name: 'Garden Committee', recognition: 'proposed',
        operatingStatus: 'inactive', recruitment: { status: 'closed', modes: [], opensOn: null, closesOn: null },
      }));
      const ev = await evidence('local-garden');
      await updateGroup(as(ADMIN), A, 'local-garden', 1, { verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceId: ev }, 'verification');
      await updateGroup(as(ADMIN), A, 'local-garden', 2, { publication: 'approved' }, 'publication-review');
      expect((await read<Record<string, unknown>>(`${C.groups}/local-garden`))!.publication).toBe('approved');
      expect(await getPublicGroup(anon(), 'local-garden')).toBeNull();
    });

    it('is removed when a coordinator change withdraws approval, and restored by re-approval', async () => {
      await publishStanding('communications');
      await grantGroupAccess(as(ADMIN), A, { uid: COORDINATOR, groupId: 'communications', capabilities: ['manage-group-config', 'read-group-config'] });
      await updateGroup(as(COORDINATOR), { uid: COORDINATOR }, 'communications', 3, {
        recruitment: openRecruitment({ status: 'closed' }),
      }, 'correction');
      expect(await getPublicGroup(anon(), 'communications')).toBeNull();
      await updateGroup(as(ADMIN), A, 'communications', 4, { publication: 'approved' }, 'publication-review');
      expect((await getPublicGroup(anon(), 'communications'))!.recruitment.status).toBe('closed');
    });

    it('follows a review-date change that keeps approval', async () => {
      await publishStanding('communications');
      await updateGroup(as(ADMIN), A, 'communications', 3, { reviewBy: lodgeDay(200) }, 'correction');
      expect((await getPublicGroup(anon(), 'communications'))!.visibleUntil).toBe(lodgeDay(200));
    });

    it('shows a paused local committee as paused', async () => {
      await publishKitchen();
      await pauseKitchen();
      expect((await getPublicGroup(anon(), 'local-kitchen'))!.operatingStatus).toBe('paused');
    });

    it('refuses a group save that leaves a stale display behind', async () => {
      await publishStanding('communications');
      await assertFails(rawGroupUpdate('communications', { reviewBy: lodgeDay(220) }));
      await assertFails(rawGroupUpdate('communications', { publication: 'withdrawn', approvedVersion: null }));
    });

    it('refuses direct writes that do not exactly derive from the approved group', async () => {
      await publishStanding('communications');
      const current = (await read<OrganizationPublicGroupRecord>(`${C.publicGroups}/communications`))!;
      const base = { ...current, updatedAt: serverTimestamp() };
      const path = `${C.publicGroups}/communications`;
      await assertFails(setDoc(doc(as(ADMIN), path), { ...base, localSummary: 'Changed without approval.' }));
      await assertFails(setDoc(doc(as(ADMIN), path), { ...base, recruitment: { ...base.recruitment, modes: ['serve', 'chair', 'help-occasionally'] } }));
      await assertFails(setDoc(doc(as(ADMIN), path), { ...base, evidenceId: 'ev_123456' }));
      await assertFails(setDoc(doc(as(ADMIN), path), { ...base, visibleUntil: lodgeDay(400) }));
      await assertFails(setDoc(doc(as(MEMBER), path), base));
      await assertFails(setDoc(doc(anon(), path), base));
      await assertFails(deleteDoc(doc(as(ADMIN), path)));
      await assertFails(setDoc(doc(as(ADMIN), `${C.publicGroups}/membership`), { ...base, groupId: 'membership' }));
      await assertSucceeds(setDoc(doc(as(ADMIN), path), base));
    });

    it('accepts no display writes while organization operations are off', async () => {
      await publishStanding('communications');
      const current = (await read<OrganizationPublicGroupRecord>(`${C.publicGroups}/communications`))!;
      await control(false);
      await assertFails(setDoc(doc(as(ADMIN), `${C.publicGroups}/communications`), { ...current, updatedAt: serverTimestamp() }));
    });

    it('keeps private group records private', async () => {
      await publishStanding('communications');
      await assertFails(getDoc(doc(anon(), `${C.groups}/communications`)));
      await assertFails(getDoc(doc(as(MEMBER), `${C.groups}/communications`)));
    });
  });

  describe('publication expiry, enforced by the rules', () => {
    const expire = (groupId: string, version: number) =>
      updateGroup(as(ADMIN), A, groupId, version, { reviewBy: lodgeDay(-2) }, 'correction');

    it('refuses direct anonymous and member reads of an expired display', async () => {
      await publishStanding('communications');
      await expire('communications', 3);
      expect((await read<OrganizationPublicGroupRecord>(`${C.publicGroups}/communications`))!.visibleUntil).toBe(lodgeDay(-2));
      const path = `${C.publicGroups}/communications`;
      await assertFails(getDoc(doc(anon(), path)));
      await assertFails(getDoc(doc(as(MEMBER), path)));
      expect(await getPublicGroup(anon(), 'communications')).toBeNull();
      expect(await getPublicGroup(as(MEMBER), 'communications')).toBeNull();
    });

    it('lists only current displays, and refuses queries that could return expired ones', async () => {
      await publishStanding('communications');
      await publishStanding('membership');
      await expire('membership', 3);
      expect((await listPublicGroups(anon())).map((row) => row.groupId)).toEqual(['communications']);
      expect((await listPublicGroups(as(MEMBER))).map((row) => row.groupId)).toEqual(['communications']);

      const groups = collection(anon(), C.publicGroups);
      await assertFails(getDocs(groups));
      await assertFails(getDocs(query(groups, where('visibleUntil', '>=', lodgeDay(-10)))));
      await assertFails(getDocs(query(groups, where('groupId', '==', 'membership'))));
      const today = lodgeDateBounds(new Date()).latest;
      const current = await getDocs(query(groups, where('visibleUntil', '>=', today)));
      expect(current.docs.map((row) => row.id)).toEqual(['communications']);

      const all = await getDocs(collection(as(ADMIN), C.publicGroups));
      expect(all.docs.map((row) => row.id).sort()).toEqual(['communications', 'membership']);
    });

    it('still lists current displays when this device’s clock trails the server by a day', async () => {
      await publishStanding('communications');
      const behind = () => new Date(Date.now() - 86_400_000);
      expect((await listPublicGroups(anon(), 50, behind)).map((row) => row.groupId)).toEqual(['communications']);
    });

    it('reads the server, not an earlier answer, after approval is withdrawn', async () => {
      await publishStanding('communications');
      const reader = anon();
      expect(await getPublicGroup(reader, 'communications')).not.toBeNull();
      expect((await listPublicGroups(reader)).map((row) => row.groupId)).toEqual(['communications']);
      await updateGroup(as(ADMIN), A, 'communications', 3, { localSummary: 'Changed and not yet approved.' }, 'correction');
      expect(await read(`${C.publicGroups}/communications`)).toBeUndefined();
      expect(await getPublicGroup(reader, 'communications')).toBeNull();
      expect(await listPublicGroups(reader)).toEqual([]);
    });

    it('lets administrators and configuration managers maintain an expired display', async () => {
      await publishStanding('communications');
      await grantGroupAccess(as(ADMIN), A, { uid: COORDINATOR, groupId: 'communications', capabilities: ['manage-group-config', 'read-group-config'] });
      await grantGroupAccess(as(ADMIN), A, { uid: OTHER, groupId: 'communications', capabilities: ['read-group-config'] });
      await expire('communications', 3);
      const path = `${C.publicGroups}/communications`;
      await assertSucceeds(getDoc(doc(as(ADMIN), path)));
      await assertSucceeds(getDoc(doc(as(COORDINATOR), path)));
      await assertFails(getDoc(doc(as(OTHER), path)));

      // A new review date keeps approval, so the coordinator's save replaces the expired display in place.
      await updateGroup(as(COORDINATOR), { uid: COORDINATOR }, 'communications', 4, { reviewBy: lodgeDay(90) }, 'correction');
      expect((await getPublicGroup(anon(), 'communications'))!.visibleUntil).toBe(lodgeDay(90));

      // Expired again, a recruitment change withdraws approval and removes the display in the same write.
      await expire('communications', 5);
      await updateGroup(as(COORDINATOR), { uid: COORDINATOR }, 'communications', 6, {
        recruitment: openRecruitment({ status: 'closed' }),
      }, 'correction');
      expect(await read(path)).toBeUndefined();
      expect((await read<Record<string, unknown>>(`${C.groups}/communications`))!.publication).toBe('withdrawn');
    });

    it('lets an administrator extend an expired display in place', async () => {
      await publishStanding('communications');
      await expire('communications', 3);
      await updateGroup(as(ADMIN), A, 'communications', 4, { reviewBy: lodgeDay(120) }, 'correction');
      expect((await getPublicGroup(anon(), 'communications'))!.visibleUntil).toBe(lodgeDay(120));
    });

    it('refuses submissions to an expired display and still lets members withdraw', async () => {
      await publishStanding('communications');
      await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      await expire('communications', 3);
      await expect(submitInterest(as(OTHER), OTHER, 'communications', 'serve')).rejects.toBeInstanceOf(OrganizationValidationError);
      expect(await read(interestPath(OTHER, 'communications'))).toBeUndefined();
      expect((await withdrawInterest(as(MEMBER), MEMBER, 'communications')).outcome).toBe('withdrawn');
      expect((await read<OrganizationInterestRecord>(interestPath(MEMBER, 'communications')))!.status).toBe('withdrawn');
    });

    it('lets members withdraw after publication is withdrawn', async () => {
      await publishStanding('communications');
      await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      await updateGroup(as(ADMIN), A, 'communications', 3, { localSummary: 'Changed and not yet approved.' }, 'correction');
      expect(await read(`${C.publicGroups}/communications`)).toBeUndefined();
      expect((await withdrawInterest(as(MEMBER), MEMBER, 'communications')).outcome).toBe('withdrawn');
      expect((await listMyInterests(as(MEMBER), MEMBER))[0]).toMatchObject({ groupId: 'communications', status: 'withdrawn', version: 2 });
    });
  });

  describe('administrator review paging', () => {
    it('returns every request across pages instead of silently stopping at the limit', async () => {
      await publishStanding('communications');
      for (let index = 0; index < 5; index += 1) {
        await seed(interestPath(`int-paged-${index}`, 'communications'), {
          ...rawInterest(`int-paged-${index}`, 'communications'),
          createdAt: Timestamp.fromMillis(1_800_000_000_000 + index),
          updatedAt: Timestamp.fromMillis(1_800_000_000_000 + index),
          submittedAt: Timestamp.fromMillis(1_800_000_000_000 + index),
        });
      }
      const first = await listGroupInterests(as(ADMIN), 'communications', null, 2);
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = await listGroupInterests(as(ADMIN), 'communications', first.nextCursor, 2);
      const third = await listGroupInterests(as(ADMIN), 'communications', second.nextCursor, 2);
      expect(third.nextCursor).toBeNull();
      const uids = [...first.items, ...second.items, ...third.items].map((row) => row.uid);
      expect(uids).toEqual([4, 3, 2, 1, 0].map((index) => `int-paged-${index}`));
      await assertFails(getDocs(query(collection(as(MEMBER), C.interests), where('groupId', '==', 'communications'))));
    });
  });

  describe('expressions of interest', () => {
    beforeEach(async () => {
      await publishStanding('communications');
      await publishKitchen();
    });

    it('lets a signed-in member submit, see, withdraw and resubmit', async () => {
      const first = await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      expect(first.outcome).toBe('submitted');
      const stored = await getMyInterest(as(MEMBER), MEMBER, 'communications');
      expect(stored).toMatchObject({ uid: MEMBER, groupId: 'communications', mode: 'serve', status: 'submitted', version: 1, withdrawnAt: null });
      expect(Object.keys(stored!).sort()).toEqual([
        'contactEmail', 'contactName', 'coordinatorSharing', 'createdAt', 'groupId', 'id', 'mode', 'status', 'submittedAt',
        'uid', 'updatedAt', 'version', 'withdrawnAt',
      ]);
      expect(stored).toMatchObject({ coordinatorSharing: false, contactName: null, contactEmail: null });
      expect((await listMyInterests(as(MEMBER), MEMBER)).map((row) => row.groupId)).toEqual(['communications']);

      expect((await withdrawInterest(as(MEMBER), MEMBER, 'communications')).outcome).toBe('withdrawn');
      expect((await withdrawInterest(as(MEMBER), MEMBER, 'communications')).outcome).toBe('already-withdrawn');
      expect((await getMyInterest(as(MEMBER), MEMBER, 'communications'))!.status).toBe('withdrawn');

      expect((await submitInterest(as(MEMBER), MEMBER, 'communications', 'help-occasionally')).outcome).toBe('resubmitted');
      expect(await getMyInterest(as(MEMBER), MEMBER, 'communications')).toMatchObject({ status: 'submitted', mode: 'help-occasionally', version: 3, withdrawnAt: null });
    });

    it('accepts the approved example Kitchen Committee in its permitted mode only', async () => {
      await expect(submitInterest(as(MEMBER), MEMBER, 'local-kitchen', 'serve')).rejects.toBeInstanceOf(OrganizationValidationError);
      await assertFails(setDoc(doc(as(MEMBER), interestPath(MEMBER, 'local-kitchen')), rawInterest(MEMBER, 'local-kitchen', { mode: 'serve' })));
      expect((await submitInterest(as(MEMBER), MEMBER, 'local-kitchen', 'help-occasionally')).outcome).toBe('submitted');
    });

    it('treats repeated and concurrent submissions as one record', async () => {
      await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      expect((await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve')).outcome).toBe('already-submitted');
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () => submitInterest(as(OTHER), OTHER, 'communications', 'help-occasionally')),
      );
      expect(results.filter((row) => row.status === 'fulfilled').length).toBeGreaterThan(0);
      const outcomes = results.flatMap((row) => (row.status === 'fulfilled' ? [row.value.outcome] : []));
      expect(outcomes.filter((outcome) => outcome === 'submitted').length).toBeLessThanOrEqual(1);
      const other = (await read<OrganizationInterestRecord>(interestPath(OTHER, 'communications')))!;
      expect(other.version).toBe(1);
      const all = await listGroupInterests(as(ADMIN), 'communications');
      expect(all.items.map((row) => row.uid).sort()).toEqual([MEMBER, OTHER]);
      expect(all.nextCursor).toBeNull();
    });

    it('refuses a duplicate create over an existing record', async () => {
      await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      await assertFails(setDoc(doc(as(MEMBER), interestPath(MEMBER, 'communications')), rawInterest(MEMBER, 'communications')));
    });

    it('allows withdrawal after recruitment closes, but not resubmission', async () => {
      await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      await reapprove('communications', 3, { recruitment: openRecruitment({ status: 'closed' }) });
      expect((await withdrawInterest(as(MEMBER), MEMBER, 'communications')).outcome).toBe('withdrawn');
      await expect(submitInterest(as(MEMBER), MEMBER, 'communications', 'serve')).rejects.toBeInstanceOf(OrganizationValidationError);
      const before = (await read<OrganizationInterestRecord>(interestPath(MEMBER, 'communications')))!;
      await assertFails(setDoc(doc(as(MEMBER), interestPath(MEMBER, 'communications')), {
        ...before, status: 'submitted', version: before.version + 1, updatedAt: serverTimestamp(), submittedAt: serverTimestamp(), withdrawnAt: null,
      }));
    });

    const refusals: Array<[string, (version: number) => Promise<void>]> = [
      ['closed recruitment', (v) => reapprove('communications', v, { recruitment: openRecruitment({ status: 'closed' }) })],
      ['paused recruitment', (v) => reapprove('communications', v, { recruitment: openRecruitment({ status: 'paused' }) })],
      ['unconfigured recruitment', (v) => reapprove('communications', v, { recruitment: { status: 'not-configured', modes: [], opensOn: null, closesOn: null } })],
      ['a window that has not opened', (v) => reapprove('communications', v, { recruitment: openRecruitment({ opensOn: lodgeDay(3) }) })],
      ['a window that has ended', (v) => reapprove('communications', v, { recruitment: openRecruitment({ opensOn: null, closesOn: lodgeDay(-2) }) })],
      ['a listing past its review date', (v) => updateGroup(as(ADMIN), A, 'communications', v, { reviewBy: lodgeDay(-2) }, 'correction')],
      ['withdrawn approval', (v) => updateGroup(as(ADMIN), A, 'communications', v, { localSummary: 'Changed and not yet approved.' }, 'correction')],
      ['chair-only recruitment', (v) => reapprove('communications', v, { recruitment: openRecruitment({ modes: ['chair'] }) })],
    ];

    for (const [label, change] of refusals) {
      it(`refuses submissions for ${label}`, async () => {
        await change(3);
        await expect(submitInterest(as(MEMBER), MEMBER, 'communications', 'serve')).rejects.toBeInstanceOf(OrganizationValidationError);
        await assertFails(setDoc(doc(as(MEMBER), interestPath(MEMBER, 'communications')), rawInterest(MEMBER, 'communications')));
      });
    }

    it('refuses submissions for a paused local committee', async () => {
      await pauseKitchen();
      expect((await getPublicGroup(anon(), 'local-kitchen'))!.operatingStatus).toBe('paused');
      await assertFails(setDoc(doc(as(MEMBER), interestPath(MEMBER, 'local-kitchen')), rawInterest(MEMBER, 'local-kitchen', { mode: 'help-occasionally' })));
    });

    it('refuses groups with no public display at all', async () => {
      await createGroup(as(ADMIN), A, standingGroup('membership'));
      await expect(submitInterest(as(MEMBER), MEMBER, 'membership', 'serve')).rejects.toBeInstanceOf(OrganizationValidationError);
      await assertFails(setDoc(doc(as(MEMBER), interestPath(MEMBER, 'membership')), rawInterest(MEMBER, 'membership')));
      await assertFails(setDoc(doc(as(MEMBER), interestPath(MEMBER, 'lodge-officers')), rawInterest(MEMBER, 'lodge-officers')));
    });

    it('refuses chair interest and malformed records written directly', async () => {
      const path = interestPath(MEMBER, 'communications');
      await assertFails(setDoc(doc(as(MEMBER), path), rawInterest(MEMBER, 'communications', { mode: 'chair' })));
      await assertFails(setDoc(doc(as(MEMBER), path), rawInterest(MEMBER, 'communications', { status: 'withdrawn' })));
      await assertFails(setDoc(doc(as(MEMBER), path), rawInterest(MEMBER, 'communications', { version: 2 })));
      await assertFails(setDoc(doc(as(MEMBER), path), rawInterest(MEMBER, 'communications', { phone: '555-0100' })));
      await assertFails(setDoc(doc(as(MEMBER), path), rawInterest(MEMBER, 'communications', { createdAt: Timestamp.fromMillis(0) })));
      await assertFails(setDoc(doc(as(MEMBER), `${C.interests}/${MEMBER}__membership`), rawInterest(MEMBER, 'communications')));
      await assertSucceeds(setDoc(doc(as(MEMBER), path), rawInterest(MEMBER, 'communications')));
    });

    it('refuses withdrawals that change anything else', async () => {
      await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      const ref = doc(as(MEMBER), interestPath(MEMBER, 'communications'));
      const withdraw = { status: 'withdrawn', version: 2, updatedAt: serverTimestamp(), withdrawnAt: serverTimestamp() };
      await assertFails(updateDoc(ref, { ...withdraw, mode: 'help-occasionally' }));
      await assertFails(updateDoc(ref, { ...withdraw, version: 5 }));
      await assertFails(updateDoc(ref, { ...withdraw, createdAt: serverTimestamp() }));
      await assertFails(updateDoc(ref, { mode: 'help-occasionally', version: 2, updatedAt: serverTimestamp() }));
      await assertFails(deleteDoc(ref));
      await assertSucceeds(updateDoc(ref, withdraw));
    });

    it('keeps each account’s records private from other members, organizers and grant holders', async () => {
      await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      await grantGroupAccess(as(ADMIN), A, { uid: COORDINATOR, groupId: 'communications', capabilities: [...grantCapabilities] });
      const path = interestPath(MEMBER, 'communications');
      for (const uid of [OTHER, ORGANIZER, COORDINATOR]) {
        await assertFails(getDoc(doc(as(uid), path)));
        await assertFails(getDocs(query(collection(as(uid), C.interests), where('groupId', '==', 'communications'))));
        await assertFails(getDocs(query(collection(as(uid), C.interests), where('uid', '==', MEMBER))));
        await assertFails(updateDoc(doc(as(uid), path), { status: 'withdrawn', version: 2, updatedAt: serverTimestamp(), withdrawnAt: serverTimestamp() }));
        await assertFails(deleteDoc(doc(as(uid), path)));
      }
      await assertFails(getDoc(doc(anon(), path)));
      await assertFails(getDocs(collection(anon(), C.interests)));
      await assertFails(getDocs(collection(as(OTHER), C.interests)));
    });

    it('refuses impersonation and ownership changes', async () => {
      await assertFails(setDoc(doc(as(OTHER), interestPath(MEMBER, 'communications')), rawInterest(MEMBER, 'communications')));
      await assertFails(setDoc(doc(as(OTHER), interestPath(MEMBER, 'communications')), rawInterest(OTHER, 'communications')));
      await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      await assertFails(updateDoc(doc(as(MEMBER), interestPath(MEMBER, 'communications')), {
        uid: OTHER, status: 'withdrawn', version: 2, updatedAt: serverTimestamp(), withdrawnAt: serverTimestamp(),
      }));
      await assertFails(updateDoc(doc(as(ADMIN), interestPath(MEMBER, 'communications')), {
        status: 'withdrawn', version: 2, updatedAt: serverTimestamp(), withdrawnAt: serverTimestamp(),
      }));
      await assertFails(setDoc(doc(as(ADMIN), interestPath(ADMIN, 'communications')), rawInterest(MEMBER, 'communications')));
    });

    it('lets administrators review a group and an account’s own record be read without exposing others', async () => {
      await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      await submitInterest(as(OTHER), OTHER, 'local-kitchen', 'help-occasionally');
      const reviewed = await listGroupInterests(as(ADMIN), 'communications');
      expect(reviewed.items.map((row) => row.uid)).toEqual([MEMBER]);
      await assertSucceeds(getDoc(doc(as(ADMIN), interestPath(OTHER, 'local-kitchen'))));
      expect((await listMyInterests(as(MEMBER), MEMBER)).map((row) => row.groupId)).toEqual(['communications']);
      await assertSucceeds(getDoc(doc(as(MEMBER), interestPath(MEMBER, 'membership'))));
      await assertFails(getDoc(doc(as(MEMBER), interestPath(OTHER, 'membership'))));
    });

    it('blocks every interest write while organization operations are off', async () => {
      await submitInterest(as(MEMBER), MEMBER, 'communications', 'serve');
      await control(false);
      await expect(withdrawInterest(as(MEMBER), MEMBER, 'communications')).rejects.toThrow();
      await expect(submitInterest(as(OTHER), OTHER, 'communications', 'serve')).rejects.toThrow();
      await assertFails(setDoc(doc(as(OTHER), interestPath(OTHER, 'local-kitchen')), rawInterest(OTHER, 'local-kitchen', { mode: 'help-occasionally' })));
      expect((await read<OrganizationInterestRecord>(interestPath(MEMBER, 'communications')))!.status).toBe('submitted');
    });
  });
});
