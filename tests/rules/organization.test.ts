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
  activateAssignment,
  closeVacancy,
  createGroup,
  createPosition,
  getOrganizationRecord,
  grantGroupAccess,
  listGroupAssignments,
  listPositionHistory,
  proposeAssignment,
  recordEvidence,
  recordVacancy,
  releaseAssignment,
  revokeGroupAccess,
  setAssignmentPublication,
  setTrusteeConfiguration,
  updateAssignment,
  updateGroup,
  updatePosition,
  voidProposedAssignment,
  type ProposedAssignmentInput,
} from '../../src/lib/firebase/organization';
import { changedFields } from '../../src/lib/organization/operations/lifecycle';
import {
  ORGANIZATION_COLLECTIONS as C,
  officePositionId,
  groupPositionId,
  type OrganizationAssignmentRecord,
  type OrganizationGroupRecord,
  type OrganizationPositionRecord,
  type LodgeSettingsRecord,
} from '../../src/lib/organization/operations/types';

const PROJECT_ID = 'demo-1907-fyi';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

const ADMIN = 'org-admin';
const ADMIN_TWO = 'org-admin-two';
const MEMBER = 'org-member';
const ORGANIZER = 'org-organizer';
const PUBLISHER = 'org-publisher';
const COORDINATOR = 'org-coordinator';
const OTHER_COORDINATOR = 'org-other-coordinator';

const PERSON_A = 'p_AAAAAAAAAA';
const PERSON_B = 'p_BBBBBBBBBB';
const PERSON_C = 'p_CCCCCCCCCC';

type Stored<T> = Omit<T, 'version' | 'lastAuditId' | 'createdAt' | 'updatedAt'>;

function standingGroup(groupId: string, overrides: Partial<Stored<OrganizationGroupRecord>> = {}): Stored<OrganizationGroupRecord> {
  return {
    groupId,
    classification: 'standing-committee',
    name: null,
    localSummary: null,
    recognition: 'established-by-general-laws',
    operatingStatus: 'active',
    recruitment: { status: 'not-configured', modes: [], opensOn: null, closesOn: null },
    verificationStatus: 'unverified',
    verifiedDate: null,
    reviewBy: null,
    evidenceIds: [],
    publication: 'private',
    ...overrides,
  };
}

function localGroup(groupId: string, overrides: Partial<Stored<OrganizationGroupRecord>> = {}): Stored<OrganizationGroupRecord> {
  return standingGroup(groupId, {
    classification: 'local-committee',
    name: 'Technology working group',
    recognition: 'proposed',
    operatingStatus: 'inactive',
    ...overrides,
  });
}

function groupPosition(
  groupId: string,
  roleKey: 'chair' | 'member' | 'coordinator',
  overrides: Partial<Stored<OrganizationPositionRecord>> = {},
): Stored<OrganizationPositionRecord> {
  return {
    positionId: groupPositionId(groupId, roleKey),
    scope: 'group',
    roleKey,
    groupId,
    capacity: roleKey === 'chair' ? 'single' : 'multiple',
    trusteeModel: null,
    trusteeDependent: groupId === 'loss-prevention',
    selectionMethod: groupId === 'loss-prevention' && roleKey === 'chair' ? 'by-virtue-of-office' : 'appointed-by-president',
    termRule: 'one-year',
    status: 'active',
    reviewBy: null,
    ...overrides,
  };
}

function officePosition(
  roleKey: OrganizationPositionRecord['roleKey'],
  overrides: Partial<Stored<OrganizationPositionRecord>> = {},
): Stored<OrganizationPositionRecord> {
  const trusteeModel = ['trustee-1', 'trustee-2', 'trustee-3'].includes(roleKey)
    ? 'three-trustees'
    : roleKey === 'trustee'
      ? 'one-trustee'
      : null;
  const appointed = ['sergeant-at-arms', 'inner-guard', 'outer-guard'].includes(roleKey);
  return {
    positionId: officePositionId(roleKey as never),
    scope: appointed ? 'appointed-office' : 'board',
    roleKey,
    groupId: null,
    capacity: 'single',
    trusteeModel,
    trusteeDependent: trusteeModel !== null,
    selectionMethod: appointed
      ? 'appointed-by-president'
      : roleKey === 'administrator'
        ? 'nominated-and-elected'
        : roleKey === 'junior-past-president'
          ? 'condition-of-service'
          : 'elected',
    termRule: trusteeModel === 'three-trustees' ? 'three-year-staggered' : 'one-year',
    status: 'active',
    reviewBy: null,
    ...overrides,
  };
}

function proposal(positionId: string, personRef: string, overrides: Partial<ProposedAssignmentInput> = {}): ProposedAssignmentInput {
  return {
    positionId,
    personRef,
    holderName: 'Synthetic Holder',
    selectionMethod: 'appointed-by-president',
    decisionDate: '2026-11-05',
    effectiveFrom: '2026-11-05',
    expectedEndDate: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    reviewBy: '2027-05-01',
    evidenceIds: [],
    supersedesId: null,
    ...overrides,
  };
}

function userProfile(uid: string, role: string) {
  const now = Timestamp.now();
  return { uid, email: `${uid}@example.com`, displayName: uid, photoURL: null, role, createdAt: now, updatedAt: now };
}

describe('organization operations security rules', () => {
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

  async function read<T>(path: string): Promise<T> {
    let value: T | undefined;
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const snap = await getDoc(doc(context.firestore() as unknown as Firestore, path));
      value = snap.data() as T;
    });
    return value as T;
  }

  async function enable() {
    await seed('organizationSettings/control', { enabled: true });
  }

  async function evidence(groupId: string | null = null): Promise<string> {
    return recordEvidence(as(ADMIN), { uid: ADMIN }, {
      groupId,
      kind: 'lodge-minutes-reference',
      locator: 'Board minutes binder, November 2026 regular meeting',
      observedDate: '2026-11-05',
      reviewBy: '2027-05-01',
      supersedesEvidenceId: null,
    });
  }

  async function verifiedTrustees(model: 'three-trustees' | 'one-trustee', expectedVersion: number | null = null) {
    const ev = await evidence();
    await setTrusteeConfiguration(as(ADMIN), { uid: ADMIN }, {
      trusteeModel: model,
      verificationStatus: 'verified',
      verifiedDate: '2026-11-05',
      reviewBy: '2027-11-05',
      evidenceIds: [ev],
    }, expectedVersion);
  }

  async function verifiedProposal(positionId: string, personRef: string, overrides: Partial<ProposedAssignmentInput> = {}) {
    const ev = await evidence();
    return proposeAssignment(as(ADMIN), { uid: ADMIN }, proposal(positionId, personRef, {
      verificationStatus: 'verified',
      verifiedDate: '2026-11-06',
      evidenceIds: [ev],
      ...overrides,
    }));
  }

  /** Writes a record plus a matching audit without the adapter's TypeScript checks. */
  async function rawCreate(
    db: Firestore,
    input: {
      targetType: string;
      collectionName: string;
      id: string;
      data: Record<string, unknown>;
      groupId: string | null;
      afterStatus: string | null;
      audit?: Record<string, unknown>;
      skipAudit?: boolean;
    },
  ) {
    const auditId = `oa_raw_${Math.random().toString(36).slice(2, 12)}`;
    const batch = writeBatch(db);
    if (!input.skipAudit) {
      batch.set(doc(db, C.audits, auditId), {
        action: 'create',
        targetType: input.targetType,
        targetId: input.id,
        groupId: input.groupId,
        byUid: 'placeholder',
        at: serverTimestamp(),
        beforeVersion: null,
        afterVersion: 1,
        beforeStatus: null,
        afterStatus: input.afterStatus,
        changedFields: [],
        reasonCode: 'initial-record',
        ...input.audit,
      });
    }
    batch.set(doc(db, input.collectionName, input.id), {
      ...input.data,
      version: 1,
      lastAuditId: auditId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return batch.commit();
  }

  async function rawUpdate(
    db: Firestore,
    actor: string,
    input: {
      targetType: string;
      collectionName: string;
      id: string;
      patch: Record<string, unknown>;
      statusKey: string | null;
      audit?: Record<string, unknown>;
    },
  ) {
    const before = await read<Record<string, unknown>>(`${input.collectionName}/${input.id}`);
    const after = { ...before, ...input.patch };
    const auditId = `oa_raw_${Math.random().toString(36).slice(2, 12)}`;
    const batch = writeBatch(db);
    batch.set(doc(db, C.audits, auditId), {
      action: 'update',
      targetType: input.targetType,
      targetId: input.id,
      groupId: input.targetType === 'settings' ? null : (before.groupId ?? null),
      byUid: actor,
      at: serverTimestamp(),
      beforeVersion: before.version,
      afterVersion: Number(before.version) + 1,
      beforeStatus: input.statusKey ? before[input.statusKey] : null,
      afterStatus: input.statusKey ? after[input.statusKey] : null,
      changedFields: changedFields(before, after),
      reasonCode: 'correction',
      ...input.audit,
    });
    batch.update(doc(db, input.collectionName, input.id), {
      ...input.patch,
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
    await seed(`users/${ADMIN_TWO}`, userProfile(ADMIN_TWO, 'administrator'));
    await seed(`users/${MEMBER}`, userProfile(MEMBER, 'member'));
    await seed(`users/${ORGANIZER}`, userProfile(ORGANIZER, 'volunteer-organizer'));
    await seed(`users/${PUBLISHER}`, userProfile(PUBLISHER, 'event-publisher'));
    await seed(`users/${COORDINATOR}`, userProfile(COORDINATOR, 'member'));
    await seed(`users/${OTHER_COORDINATOR}`, userProfile(OTHER_COORDINATOR, 'member'));
  });

  describe('default-off configuration', () => {
    it('refuses every organization write until the Admin SDK control flag is on', async () => {
      await assertFails(createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('activities')));
      await seed('organizationSettings/control', { enabled: false });
      await assertFails(createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('activities')));
      await enable();
      await assertSucceeds(createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('activities')));
    });

    it('never lets a browser client write the control flag', async () => {
      await assertFails(setDoc(doc(as(ADMIN), 'organizationSettings/control'), { enabled: true }));
      await enable();
      await assertFails(updateDoc(doc(as(ADMIN), 'organizationSettings/control'), { enabled: false }));
    });
  });

  describe('authorization and privacy', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('activities'));
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('membership'));
      await createPosition(as(ADMIN), { uid: ADMIN }, groupPosition('activities', 'chair'));
      await createPosition(as(ADMIN), { uid: ADMIN }, groupPosition('membership', 'chair'));
      await proposeAssignment(as(ADMIN), { uid: ADMIN }, proposal('activities--chair', PERSON_A));
      await proposeAssignment(as(ADMIN), { uid: ADMIN }, proposal('membership--chair', PERSON_B));
      await grantGroupAccess(as(ADMIN), { uid: ADMIN }, {
        uid: COORDINATOR,
        groupId: 'activities',
        capabilities: ['manage-group-config', 'manage-group-assignments', 'record-evidence'],
        days: 90,
      });
    });

    it('denies anonymous visitors, members, organizers and publishers every organization read', async () => {
      for (const db of [anon(), as(MEMBER), as(ORGANIZER), as(PUBLISHER)]) {
        await assertFails(getDoc(doc(db, C.groups, 'activities')));
        await assertFails(getDoc(doc(db, C.positions, 'activities--chair')));
        await assertFails(getDocs(query(collection(db, C.assignments), where('groupId', '==', 'activities'))));
        await assertFails(getDocs(query(collection(db, C.audits), where('groupId', '==', 'activities'))));
        await assertFails(getDoc(doc(db, 'organizationSettings/lodge')));
      }
    });

    it('lets existing site roles write nothing in this domain', async () => {
      for (const uid of [MEMBER, ORGANIZER, PUBLISHER]) {
        await assertFails(createGroup(as(uid), { uid }, standingGroup('ritual')));
        await assertFails(createPosition(as(uid), { uid }, groupPosition('activities', 'member')));
        await assertFails(proposeAssignment(as(uid), { uid }, proposal('activities--chair', PERSON_C)));
      }
    });

    it('scopes a grant holder to their own group for direct reads and queries', async () => {
      const db = as(COORDINATOR);
      await assertSucceeds(getDoc(doc(db, C.groups, 'activities')));
      await assertSucceeds(getDoc(doc(db, C.positions, 'activities--chair')));
      await assertSucceeds(listGroupAssignments(db, 'activities', 'proposed'));
      await assertSucceeds(getDocs(query(collection(db, C.audits), where('groupId', '==', 'activities'))));

      await assertFails(getDoc(doc(db, C.groups, 'membership')));
      await assertFails(getDoc(doc(db, C.positions, 'membership--chair')));
      await assertFails(listGroupAssignments(db, 'membership', 'proposed'));
      await assertFails(getDocs(collection(db, C.assignments)));
      await assertFails(getDocs(query(collection(db, C.audits), where('groupId', '==', 'membership'))));
      await assertFails(getDocs(collection(db, C.seats)));
      await assertFails(getDoc(doc(db, 'organizationSettings/lodge')));
    });

    it('lets a grant holder see only their own grants', async () => {
      await assertSucceeds(getDocs(query(collection(as(COORDINATOR), C.grants), where('uid', '==', COORDINATOR))));
      await assertFails(getDocs(collection(as(COORDINATOR), C.grants)));
      await assertFails(getDocs(query(collection(as(OTHER_COORDINATOR), C.grants), where('uid', '==', COORDINATOR))));
    });

    it('stops reads as soon as a grant expires or is revoked', async () => {
      const grantId = `${COORDINATOR}__activities`;
      const grant = await read<Record<string, unknown>>(`${C.grants}/${grantId}`);
      await seed(`${C.grants}/${grantId}`, { ...grant, expiresAt: Timestamp.fromMillis(Date.now() - 60_000) });
      await assertFails(getDoc(doc(as(COORDINATOR), C.groups, 'activities')));

      await seed(`${C.grants}/${grantId}`, grant);
      await assertSucceeds(getDoc(doc(as(COORDINATOR), C.groups, 'activities')));
      await revokeGroupAccess(as(ADMIN), { uid: ADMIN }, grantId, Number(grant.version));
      await assertFails(getDoc(doc(as(COORDINATOR), C.groups, 'activities')));
    });

    it('keeps audits to field names, never holder names or values', async () => {
      const audits = await getDocs(query(collection(as(ADMIN), C.audits), where('targetType', '==', 'assignment')));
      expect(audits.size).toBeGreaterThan(0);
      for (const row of audits.docs) {
        const serialized = JSON.stringify(row.data());
        expect(serialized).not.toContain('Synthetic Holder');
        expect(Object.keys(row.data()).sort()).toEqual([
          'action', 'afterStatus', 'afterVersion', 'at', 'beforeStatus', 'beforeVersion', 'byUid',
          'changedFields', 'groupId', 'reasonCode', 'targetId', 'targetType',
        ]);
      }
    });

    it('refuses contact details in names, summaries and evidence locators', async () => {
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'assignment',
        collectionName: C.assignments,
        id: 'as_contact',
        groupId: 'activities',
        afterStatus: 'proposed',
        audit: { byUid: ADMIN },
        data: {
          ...proposal('activities--chair', PERSON_C, { holderName: 'Reach me at someone@example.com' }),
          groupId: 'activities', seatId: 'activities--chair', accountUid: null, trusteeDependent: false,
          effectiveTo: null, status: 'proposed', endReason: null, publication: 'private',
        },
      }));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition',
        patch: { localSummary: 'Call 360-555-0100 to help' },
      }));
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'evidence', collectionName: C.evidence, id: 'ev_contact', groupId: null, afterStatus: null,
        audit: { byUid: ADMIN },
        data: { groupId: null, kind: 'other', locator: 'Phone 360 555 0100', observedDate: '2026-11-05', reviewBy: null, supersedesEvidenceId: null },
      }));
    });
  });

  describe('audit integrity', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('activities'));
    });

    it('records one matching audit per change', async () => {
      const group = await read<OrganizationGroupRecord>(`${C.groups}/activities`);
      const created = await read<Record<string, unknown>>(`${C.audits}/${group.lastAuditId}`);
      expect(created).toMatchObject({ action: 'create', targetType: 'group', targetId: 'activities', byUid: ADMIN, afterVersion: 1 });

      await updateGroup(as(ADMIN), { uid: ADMIN }, 'activities', 1, { localSummary: 'Plans lodge social events.' }, 'routine-review');
      const updated = await read<OrganizationGroupRecord>(`${C.groups}/activities`);
      const audit = await read<Record<string, unknown>>(`${C.audits}/${updated.lastAuditId}`);
      expect(updated.version).toBe(2);
      expect(audit).toMatchObject({ action: 'update', beforeVersion: 1, afterVersion: 2, changedFields: ['localSummary'] });
    });

    it('rejects a change without an audit, with a mismatched audit, or with understated fields', async () => {
      const before = await read<Record<string, unknown>>(`${C.groups}/activities`);
      await assertFails(updateDoc(doc(as(ADMIN), C.groups, 'activities'), {
        localSummary: 'No audit', version: Number(before.version) + 1, lastAuditId: 'oa_missing', updatedAt: serverTimestamp(),
      }));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition',
        patch: { localSummary: 'Wrong field list' }, audit: { changedFields: ['reviewBy'] },
      }));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition',
        patch: { localSummary: 'Someone else signed this' }, audit: { byUid: ADMIN_TWO },
      }));
      await assertSucceeds(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition',
        patch: { localSummary: 'Matching audit' },
      }));
    });

    it('rejects stale versions and keeps audits append-only', async () => {
      await expect(updateGroup(as(ADMIN), { uid: ADMIN }, 'activities', 7, { localSummary: 'Stale' }, 'routine-review'))
        .rejects.toThrow(/changed since/);
      const group = await read<OrganizationGroupRecord>(`${C.groups}/activities`);
      await assertFails(updateDoc(doc(as(ADMIN), C.audits, group.lastAuditId), { reasonCode: 'correction' }));
      await assertFails(deleteDoc(doc(as(ADMIN), C.audits, group.lastAuditId)));
      await assertFails(deleteDoc(doc(as(ADMIN), C.groups, 'activities')));
    });

    it('refuses an orphan audit that is not paired with a record change', async () => {
      await assertFails(setDoc(doc(as(ADMIN), C.audits, 'oa_orphan'), {
        action: 'update', targetType: 'group', targetId: 'activities', groupId: 'activities', byUid: ADMIN,
        at: serverTimestamp(), beforeVersion: 1, afterVersion: 2, beforeStatus: 'established-by-general-laws',
        afterStatus: 'established-by-general-laws', changedFields: [], reasonCode: 'correction',
      }));
    });
  });

  describe('groups, classification and recognition', () => {
    beforeEach(enable);

    it('keeps standing committee definitions fixed to the eleven ids', async () => {
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'group', collectionName: C.groups, id: 'fellowship', groupId: 'fellowship',
        afterStatus: 'established-by-general-laws', audit: { byUid: ADMIN }, data: standingGroup('fellowship'),
      }));
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'group', collectionName: C.groups, id: 'ritual', groupId: 'ritual',
        afterStatus: 'established-by-general-laws', audit: { byUid: ADMIN },
        data: standingGroup('ritual', { name: 'Ritual Committee' }),
      }));
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'group', collectionName: C.groups, id: 'ritual', groupId: 'ritual', afterStatus: 'proposed',
        audit: { byUid: ADMIN }, data: localGroup('ritual'),
      }));
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('ritual'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'ritual', statusKey: 'recognition', patch: { operatingStatus: 'archived' },
      }));
    });

    it('never turns a proposal into a standing committee', async () => {
      await createGroup(as(ADMIN), { uid: ADMIN }, localGroup('local-technology'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'local-technology', statusKey: 'recognition',
        patch: { classification: 'standing-committee', recognition: 'established-by-general-laws', name: null },
      }));
    });

    it('moves recognition only through documented review', async () => {
      await createGroup(as(ADMIN), { uid: ADMIN }, localGroup('local-technology'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'local-technology', statusKey: 'recognition', patch: { recognition: 'recognized' },
      }));
      await updateGroup(as(ADMIN), { uid: ADMIN }, 'local-technology', 1, { recognition: 'under-review' }, 'recognition-change');
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'local-technology', statusKey: 'recognition', patch: { recognition: 'recognized' },
      }));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'local-technology', statusKey: 'recognition', patch: { operatingStatus: 'active' },
      }));
      const ev = await evidence('local-technology');
      await assertSucceeds(updateGroup(as(ADMIN), { uid: ADMIN }, 'local-technology', 2, {
        recognition: 'recognized', verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceIds: [ev], operatingStatus: 'active',
      }, 'recognition-change'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'local-technology', statusKey: 'recognition', patch: { recognition: 'proposed' },
      }));
    });

    it('lets an independent initiative operate without lodge recognition', async () => {
      await assertSucceeds(createGroup(as(ADMIN), { uid: ADMIN }, localGroup('local-community-volunteers', {
        classification: 'member-initiative', name: 'Community Volunteer initiative', recognition: 'not-sought', operatingStatus: 'active',
        recruitment: { status: 'open', modes: ['help-occasionally'], opensOn: null, closesOn: null },
      })));
      await assertSucceeds(updateGroup(as(ADMIN), { uid: ADMIN }, 'local-community-volunteers', 1, { recognition: 'proposed' }, 'recognition-change'));
      await assertSucceeds(updateGroup(as(ADMIN), { uid: ADMIN }, 'local-community-volunteers', 2, { recognition: 'under-review' }, 'recognition-change'));
      await assertSucceeds(updateGroup(as(ADMIN), { uid: ADMIN }, 'local-community-volunteers', 3, { recognition: 'declined' }, 'recognition-change'));
      const group = await read<OrganizationGroupRecord>(`${C.groups}/local-community-volunteers`);
      expect(group.operatingStatus).toBe('active');
      expect(group.recruitment.status).toBe('open');
    });

    it('configures recruitment, verification and publication independently', async () => {
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('activities'));
      await assertSucceeds(updateGroup(as(ADMIN), { uid: ADMIN }, 'activities', 1, {
        recruitment: { status: 'open', modes: ['serve', 'help-occasionally'], opensOn: '2027-01-01', closesOn: null },
      }, 'recruitment-change'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition', patch: { publication: 'approved' },
      }));
      const ev = await evidence('activities');
      await assertSucceeds(updateGroup(as(ADMIN), { uid: ADMIN }, 'activities', 2, {
        verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceIds: [ev],
      }, 'verification'));
      await assertSucceeds(updateGroup(as(ADMIN), { uid: ADMIN }, 'activities', 3, { publication: 'approved' }, 'publication-review'));
      const group = await read<OrganizationGroupRecord>(`${C.groups}/activities`);
      expect(group.recruitment.status).toBe('open');
    });

    it('refuses general chair recruitment for Loss Prevention', async () => {
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('loss-prevention'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'loss-prevention', statusKey: 'recognition',
        patch: { recruitment: { status: 'open', modes: ['chair'], opensOn: null, closesOn: null } },
      }));
      await assertSucceeds(updateGroup(as(ADMIN), { uid: ADMIN }, 'loss-prevention', 1, {
        recruitment: { status: 'open', modes: ['serve'], opensOn: null, closesOn: null },
      }, 'recruitment-change'));
    });
  });

  describe('scoped coordinator permissions', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('activities'));
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('membership'));
      await createPosition(as(ADMIN), { uid: ADMIN }, groupPosition('activities', 'member'));
      await createPosition(as(ADMIN), { uid: ADMIN }, groupPosition('membership', 'member'));
      await grantGroupAccess(as(ADMIN), { uid: ADMIN }, {
        uid: COORDINATOR, groupId: 'activities', capabilities: ['manage-group-config', 'manage-group-assignments', 'record-evidence'], days: 30,
      });
      await grantGroupAccess(as(ADMIN), { uid: ADMIN }, { uid: OTHER_COORDINATOR, groupId: 'activities', capabilities: [], days: 30 });
    });

    it('lets a coordinator manage recruitment and proposals for their own group only', async () => {
      const db = as(COORDINATOR);
      const actor = { uid: COORDINATOR };
      await assertSucceeds(updateGroup(db, actor, 'activities', 1, {
        recruitment: { status: 'open', modes: ['serve'], opensOn: null, closesOn: null },
      }, 'recruitment-change'));
      await assertSucceeds(proposeAssignment(db, actor, proposal('activities--member', PERSON_A)));
      await assertSucceeds(recordEvidence(db, actor, {
        groupId: 'activities', kind: 'lodge-notice', locator: 'Lodge bulletin board notice, December 2026',
        observedDate: '2026-12-01', reviewBy: null, supersedesEvidenceId: null,
      }));

      await assertFails(updateGroup(db, actor, 'membership', 1, { localSummary: 'Not mine' }, 'routine-review'));
      await assertFails(proposeAssignment(db, actor, proposal('membership--member', PERSON_A)));
      await assertFails(recordEvidence(db, actor, {
        groupId: 'membership', kind: 'lodge-notice', locator: 'Some other group notice',
        observedDate: '2026-12-01', reviewBy: null, supersedesEvidenceId: null,
      }));
    });

    it('keeps recognition, verification, publication and positions with administrators', async () => {
      const db = as(COORDINATOR);
      await assertFails(rawUpdate(db, COORDINATOR, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition', patch: { publication: 'withdrawn' },
      }));
      await assertFails(rawUpdate(db, COORDINATOR, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition', patch: { verificationStatus: 'needs-review' },
      }));
      await assertFails(createPosition(db, { uid: COORDINATOR }, groupPosition('activities', 'coordinator')));

      const id = await proposeAssignment(db, { uid: COORDINATOR }, proposal('activities--member', PERSON_A));
      await assertFails(rawUpdate(db, COORDINATOR, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status',
        patch: { verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceIds: ['ev_anything'] },
      }));
      await assertFails(activateAssignment(db, { uid: COORDINATOR }, id, 1));
      await assertSucceeds(voidProposedAssignment(db, { uid: COORDINATOR }, id, 1, 'not-confirmed'));
    });

    it('gives a read-only grant no write capability', async () => {
      const db = as(OTHER_COORDINATOR);
      await assertSucceeds(getDoc(doc(db, C.groups, 'activities')));
      await assertFails(updateGroup(db, { uid: OTHER_COORDINATOR }, 'activities', 1, { localSummary: 'Read only' }, 'routine-review'));
      await assertFails(proposeAssignment(db, { uid: OTHER_COORDINATOR }, proposal('activities--member', PERSON_B)));
    });

    it('prevents privilege escalation through grants', async () => {
      const grantId = `${COORDINATOR}__activities`;
      const grant = await read<Record<string, unknown>>(`${C.grants}/${grantId}`);
      await assertFails(rawUpdate(as(COORDINATOR), COORDINATOR, {
        targetType: 'grant', collectionName: C.grants, id: grantId, statusKey: 'status',
        patch: { expiresAt: Timestamp.fromMillis(Date.now() + 300 * 86_400_000) },
      }));
      await assertFails(grantGroupAccess(as(COORDINATOR), { uid: COORDINATOR }, {
        uid: OTHER_COORDINATOR, groupId: 'activities', capabilities: ['manage-group-config'], days: 30,
      }));
      await assertFails(rawCreate(as(COORDINATOR), {
        targetType: 'grant', collectionName: C.grants, id: `${COORDINATOR}__membership`, groupId: 'membership', afterStatus: 'active',
        audit: { byUid: COORDINATOR },
        data: { uid: COORDINATOR, groupId: 'membership', capabilities: ['manage-group-config'], status: 'active',
          expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000), revokedAt: null },
      }));
      await expect(grantGroupAccess(as(ADMIN), { uid: ADMIN }, { uid: ADMIN, groupId: 'activities', capabilities: [], days: 30 }))
        .rejects.toThrow(OrganizationValidationError);
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'grant', collectionName: C.grants, id: `${ADMIN}__membership`, groupId: 'membership', afterStatus: 'active',
        audit: { byUid: ADMIN },
        data: { uid: ADMIN, groupId: 'membership', capabilities: [], status: 'active',
          expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000), revokedAt: null },
      }));
      await assertFails(grantGroupAccess(as(ADMIN), { uid: ADMIN }, { uid: ADMIN_TWO, groupId: 'membership', capabilities: [], days: 30 }));
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'grant', collectionName: C.grants, id: `${MEMBER}__membership`, groupId: 'membership', afterStatus: 'active',
        audit: { byUid: ADMIN },
        data: { uid: MEMBER, groupId: 'membership', capabilities: [], status: 'active',
          expiresAt: Timestamp.fromMillis(Date.now() + 500 * 86_400_000), revokedAt: null },
      }));
      expect(grant.status).toBe('active');
      const profile = await read<Record<string, unknown>>(`users/${COORDINATOR}`);
      expect(profile.role).toBe('member');
    });
  });

  describe('positions', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('loss-prevention'));
    });

    it('follows the General Laws selection method for each office', async () => {
      await assertSucceeds(createPosition(as(ADMIN), { uid: ADMIN }, officePosition('president')));
      await assertSucceeds(createPosition(as(ADMIN), { uid: ADMIN }, officePosition('sergeant-at-arms')));
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'position', collectionName: C.positions, id: 'office--vice-president', groupId: null, afterStatus: 'active',
        audit: { byUid: ADMIN }, data: officePosition('vice-president', { selectionMethod: 'appointed-by-president' }),
      }));
    });

    it('ties Trustee seats and the Loss Prevention chair to the Trustee rules', async () => {
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'position', collectionName: C.positions, id: 'office--trustee-1', groupId: null, afterStatus: 'active',
        audit: { byUid: ADMIN }, data: officePosition('trustee-1', { trusteeModel: 'one-trustee' }),
      }));
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'position', collectionName: C.positions, id: 'loss-prevention--chair', groupId: 'loss-prevention', afterStatus: 'active',
        audit: { byUid: ADMIN }, data: groupPosition('loss-prevention', 'chair', { selectionMethod: 'appointed-by-president' }),
      }));
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'position', collectionName: C.positions, id: 'loss-prevention--member', groupId: 'loss-prevention', afterStatus: 'active',
        audit: { byUid: ADMIN }, data: groupPosition('loss-prevention', 'member', { trusteeDependent: false }),
      }));
      await assertSucceeds(createPosition(as(ADMIN), { uid: ADMIN }, officePosition('trustee-1')));
      await assertSucceeds(createPosition(as(ADMIN), { uid: ADMIN }, officePosition('trustee')));
      await assertSucceeds(createPosition(as(ADMIN), { uid: ADMIN }, groupPosition('loss-prevention', 'chair')));
    });

    it('keeps a position structure fixed and refuses to retire a held seat', async () => {
      await createPosition(as(ADMIN), { uid: ADMIN }, officePosition('president'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'position', collectionName: C.positions, id: 'office--president', statusKey: 'status', patch: { capacity: 'multiple' },
      }));
      const id = await verifiedProposal('office--president', PERSON_A, { selectionMethod: 'elected' });
      await activateAssignment(as(ADMIN), { uid: ADMIN }, id, 1);
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'position', collectionName: C.positions, id: 'office--president', statusKey: 'status', patch: { status: 'retired' },
      }));
      await releaseAssignment(as(ADMIN), { uid: ADMIN }, id, 2, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'term-completed' });
      await assertSucceeds(updatePosition(as(ADMIN), { uid: ADMIN }, 'office--president', 1, { status: 'retired' }, 'correction'));
    });
  });

  describe('assignments, conflicts and history', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('activities'));
      await createPosition(as(ADMIN), { uid: ADMIN }, groupPosition('activities', 'chair'));
      await createPosition(as(ADMIN), { uid: ADMIN }, groupPosition('activities', 'member'));
    });

    /** Takes a single seat without the adapter's checks, so only the rules decide. */
    async function rawActivate(id: string) {
      const db = as(ADMIN);
      const before = await read<Record<string, unknown>>(`${C.assignments}/${id}`);
      const auditId = `oa_raw_${Math.random().toString(36).slice(2, 12)}`;
      const batch = writeBatch(db);
      batch.set(doc(db, C.audits, auditId), {
        action: 'update', targetType: 'assignment', targetId: id, groupId: before.groupId, byUid: ADMIN, at: serverTimestamp(),
        beforeVersion: before.version, afterVersion: Number(before.version) + 1, beforeStatus: 'proposed', afterStatus: 'current',
        changedFields: ['status'], reasonCode: 'lodge-decision',
      });
      batch.update(doc(db, C.assignments, id), {
        status: 'current', version: Number(before.version) + 1, lastAuditId: auditId, updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, C.seats, String(before.seatId)), {
        positionId: before.positionId, personRef: null, currentAssignmentId: id, openVacancyId: null, updatedAt: serverTimestamp(),
      });
      return batch.commit();
    }

    it('keeps proposals private and unable to hold a seat until verified', async () => {
      const id = await proposeAssignment(as(ADMIN), { uid: ADMIN }, proposal('activities--chair', PERSON_A));
      const record = await read<OrganizationAssignmentRecord>(`${C.assignments}/${id}`);
      expect(record).toMatchObject({ status: 'proposed', publication: 'private', accountUid: null });
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status', patch: { publication: 'approved' },
      }));
      await expect(activateAssignment(as(ADMIN), { uid: ADMIN }, id, 1)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawActivate(id));
    });

    it('refuses a second current holder for a single seat', async () => {
      const first = await verifiedProposal('activities--chair', PERSON_A);
      const second = await verifiedProposal('activities--chair', PERSON_B);
      await assertSucceeds(activateAssignment(as(ADMIN), { uid: ADMIN }, first, 1));
      await expect(activateAssignment(as(ADMIN), { uid: ADMIN }, second, 1)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawActivate(second));
    });

    it('allows several members but only one current record per person', async () => {
      const a = await verifiedProposal('activities--member', PERSON_A);
      const b = await verifiedProposal('activities--member', PERSON_B);
      const duplicate = await verifiedProposal('activities--member', PERSON_A);
      await assertSucceeds(activateAssignment(as(ADMIN), { uid: ADMIN }, a, 1));
      await assertSucceeds(activateAssignment(as(ADMIN), { uid: ADMIN }, b, 1));
      await expect(activateAssignment(as(ADMIN), { uid: ADMIN }, duplicate, 1)).rejects.toThrow(OrganizationValidationError);
    });

    it('keeps terms as history: ending releases the seat for a successor without overwriting', async () => {
      const first = await verifiedProposal('activities--chair', PERSON_A);
      await activateAssignment(as(ADMIN), { uid: ADMIN }, first, 1);
      await releaseAssignment(as(ADMIN), { uid: ADMIN }, first, 2, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'term-completed' });
      const second = await verifiedProposal('activities--chair', PERSON_B, { effectiveFrom: '2027-05-01', supersedesId: first });
      await assertSucceeds(activateAssignment(as(ADMIN), { uid: ADMIN }, second, 1));

      const history = await listPositionHistory(as(ADMIN), 'activities--chair');
      expect(history.items.map((row) => [row.id, row.status])).toEqual([
        [second, 'current'],
        [first, 'ended'],
      ]);
      const ended = await read<OrganizationAssignmentRecord>(`${C.assignments}/${first}`);
      expect(ended).toMatchObject({ effectiveFrom: '2026-11-05', effectiveTo: '2027-04-30', endReason: 'term-completed' });
    });

    it('treats an ended term as immutable except for withdrawing publication', async () => {
      const id = await verifiedProposal('activities--chair', PERSON_A);
      await activateAssignment(as(ADMIN), { uid: ADMIN }, id, 1);
      await setAssignmentPublication(as(ADMIN), { uid: ADMIN }, id, 2, 'approved');
      await releaseAssignment(as(ADMIN), { uid: ADMIN }, id, 3, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'resigned' });
      for (const patch of [{ holderName: 'Rewritten' }, { effectiveTo: '2027-06-30' }, { status: 'current', effectiveTo: null, endReason: null }]) {
        await assertFails(rawUpdate(as(ADMIN), ADMIN, {
          targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status', patch,
        }));
      }
      await assertSucceeds(setAssignmentPublication(as(ADMIN), { uid: ADMIN }, id, 4, 'withdrawn'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status', patch: { publication: 'approved' },
      }));
      await assertFails(deleteDoc(doc(as(ADMIN), C.assignments, id)));
    });

    it('fixes holder and term fields once current; corrections void and supersede', async () => {
      const id = await verifiedProposal('activities--chair', PERSON_A);
      await activateAssignment(as(ADMIN), { uid: ADMIN }, id, 1);
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status', patch: { effectiveFrom: '2026-10-01' },
      }));
      await assertSucceeds(releaseAssignment(as(ADMIN), { uid: ADMIN }, id, 2, { status: 'voided', endReason: 'entered-in-error' }));
      const corrected = await verifiedProposal('activities--chair', PERSON_A, { effectiveFrom: '2026-10-01', supersedesId: id });
      await assertSucceeds(activateAssignment(as(ADMIN), { uid: ADMIN }, corrected, 1));
    });

    it('requires an independent verifier for an assignment linked to the actor', async () => {
      const id = await proposeAssignment(as(ADMIN), { uid: ADMIN }, proposal('activities--chair', PERSON_A));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status',
        patch: { accountUid: ADMIN, verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceIds: ['ev_x00001'] },
      }));
      await assertSucceeds(updateAssignment(as(ADMIN), { uid: ADMIN }, id, 1, { accountUid: ADMIN }, 'correction'));
      const ev = await evidence();
      await assertSucceeds(updateAssignment(as(ADMIN_TWO), { uid: ADMIN_TWO }, id, 2, {
        verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceIds: [ev],
      }, 'verification'));
      await assertFails(rawActivate(id));
      await assertSucceeds(activateAssignment(as(ADMIN_TWO), { uid: ADMIN_TWO }, id, 3));
    });

    it('never lets the linked member read their own assignment yet', async () => {
      const id = await proposeAssignment(as(ADMIN), { uid: ADMIN }, proposal('activities--chair', PERSON_A));
      await updateAssignment(as(ADMIN), { uid: ADMIN }, id, 1, { accountUid: MEMBER }, 'correction');
      await assertFails(getDoc(doc(as(MEMBER), C.assignments, id)));
    });
  });

  describe('vacancies', () => {
    beforeEach(async () => {
      await enable();
      await createPosition(as(ADMIN), { uid: ADMIN }, officePosition('sergeant-at-arms'));
    });

    it('opens a vacancy only when explicitly verified', async () => {
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'vacancy', collectionName: C.vacancies, id: 'vc_unverified', groupId: null, afterStatus: 'open',
        audit: { byUid: ADMIN },
        data: {
          positionId: 'office--sergeant-at-arms', groupId: null, seatId: 'office--sergeant-at-arms', status: 'open',
          observedDate: '2026-12-01', closedReason: null, verificationStatus: 'unverified', verifiedDate: null, reviewBy: '2027-01-15', evidenceIds: [],
        },
      }));
      const recorded = await recordVacancy(as(ADMIN), { uid: ADMIN }, {
        positionId: 'office--sergeant-at-arms', observedDate: '2026-12-01', verificationStatus: 'unverified', verifiedDate: null, reviewBy: null, evidenceIds: [],
      }, { open: false });
      const seat = await getOrganizationRecord(as(ADMIN), C.seats, 'office--sergeant-at-arms');
      expect(seat).toBeNull();
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'vacancy', collectionName: C.vacancies, id: recorded, statusKey: 'status', patch: { status: 'open' },
      }));
    });

    it('blocks an appointment while a verified vacancy is open, and blocks a vacancy while the seat is held', async () => {
      const ev = await evidence();
      const vacancy = await recordVacancy(as(ADMIN), { uid: ADMIN }, {
        positionId: 'office--sergeant-at-arms', observedDate: '2026-12-01', verificationStatus: 'verified',
        verifiedDate: '2026-12-02', reviewBy: '2027-01-15', evidenceIds: [ev],
      }, { open: true });
      const id = await verifiedProposal('office--sergeant-at-arms', PERSON_A);
      await expect(activateAssignment(as(ADMIN), { uid: ADMIN }, id, 1)).rejects.toThrow(OrganizationValidationError);

      await closeVacancy(as(ADMIN), { uid: ADMIN }, vacancy, 1, { status: 'closed', closedReason: 'filled' });
      await assertSucceeds(activateAssignment(as(ADMIN), { uid: ADMIN }, id, 1));
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'vacancy', collectionName: C.vacancies, id: 'vc_held', groupId: null, afterStatus: 'open',
        audit: { byUid: ADMIN },
        data: {
          positionId: 'office--sergeant-at-arms', groupId: null, seatId: 'office--sergeant-at-arms', status: 'open',
          observedDate: '2026-12-05', closedReason: null, verificationStatus: 'verified', verifiedDate: '2026-12-05', reviewBy: '2027-01-15', evidenceIds: [ev],
        },
      }));
    });

    it('records vacancies only for single-holder seats', async () => {
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('activities'));
      await createPosition(as(ADMIN), { uid: ADMIN }, groupPosition('activities', 'member'));
      await assertFails(rawCreate(as(ADMIN), {
        targetType: 'vacancy', collectionName: C.vacancies, id: 'vc_multi', groupId: 'activities', afterStatus: 'recorded',
        audit: { byUid: ADMIN },
        data: {
          positionId: 'activities--member', groupId: 'activities', seatId: 'activities--member', status: 'recorded',
          observedDate: '2026-12-01', closedReason: null, verificationStatus: 'unverified', verifiedDate: null, reviewBy: null, evidenceIds: [],
        },
      }));
    });
  });

  describe('Trustee-dependent restrictions', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup('loss-prevention'));
      await createPosition(as(ADMIN), { uid: ADMIN }, officePosition('trustee-1'));
      await createPosition(as(ADMIN), { uid: ADMIN }, officePosition('trustee'));
      await createPosition(as(ADMIN), { uid: ADMIN }, groupPosition('loss-prevention', 'chair'));
    });

    it('blocks every dependent assignment while the structure is unknown', async () => {
      const trustee = await verifiedProposal('office--trustee-1', PERSON_A, { selectionMethod: 'elected' });
      const chair = await verifiedProposal('loss-prevention--chair', PERSON_A, { selectionMethod: 'by-virtue-of-office' });
      await expect(activateAssignment(as(ADMIN), { uid: ADMIN }, trustee, 1)).rejects.toThrow(OrganizationValidationError);
      await expect(activateAssignment(as(ADMIN), { uid: ADMIN }, chair, 1)).rejects.toThrow(OrganizationValidationError);

      await setTrusteeConfiguration(as(ADMIN), { uid: ADMIN }, {
        trusteeModel: 'unknown', verificationStatus: 'unverified', verifiedDate: null, reviewBy: '2027-01-01', evidenceIds: [],
      }, null);
      await expect(activateAssignment(as(ADMIN), { uid: ADMIN }, trustee, 1)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'settings', collectionName: C.settings, id: 'lodge', statusKey: 'trusteeModel', patch: { trusteeModel: 'three-trustees' },
      }));
    });

    it('allows only the seats that match the verified structure', async () => {
      await verifiedTrustees('three-trustees');
      const threeSeat = await verifiedProposal('office--trustee-1', PERSON_A, { selectionMethod: 'elected' });
      const oneSeat = await verifiedProposal('office--trustee', PERSON_B, { selectionMethod: 'elected' });
      const chair = await verifiedProposal('loss-prevention--chair', PERSON_A, { selectionMethod: 'by-virtue-of-office' });
      await assertSucceeds(activateAssignment(as(ADMIN), { uid: ADMIN }, threeSeat, 1));
      await expect(activateAssignment(as(ADMIN), { uid: ADMIN }, oneSeat, 1)).rejects.toThrow(OrganizationValidationError);
      await assertSucceeds(activateAssignment(as(ADMIN), { uid: ADMIN }, chair, 1));
      const lodge = await read<LodgeSettingsRecord>('organizationSettings/lodge');
      expect(lodge.activeDependentAssignments).toBe(2);
    });

    it('refuses a structure change while dependent assignments are current', async () => {
      await verifiedTrustees('three-trustees');
      const trustee = await verifiedProposal('office--trustee-1', PERSON_A, { selectionMethod: 'elected' });
      await activateAssignment(as(ADMIN), { uid: ADMIN }, trustee, 1);
      const ev = await evidence();
      await expect(setTrusteeConfiguration(as(ADMIN), { uid: ADMIN }, {
        trusteeModel: 'one-trustee', verificationStatus: 'verified', verifiedDate: '2026-12-10', reviewBy: null, evidenceIds: [ev],
      }, 1)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'settings', collectionName: C.settings, id: 'lodge', statusKey: 'trusteeModel', patch: { trusteeModel: 'one-trustee' },
      }));

      await releaseAssignment(as(ADMIN), { uid: ADMIN }, trustee, 2, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'term-completed' });
      await assertSucceeds(setTrusteeConfiguration(as(ADMIN), { uid: ADMIN }, {
        trusteeModel: 'one-trustee', verificationStatus: 'verified', verifiedDate: '2027-05-01', reviewBy: null, evidenceIds: [ev],
      }, 1));
      const oneSeat = await verifiedProposal('office--trustee', PERSON_B, { selectionMethod: 'elected' });
      await assertSucceeds(activateAssignment(as(ADMIN), { uid: ADMIN }, oneSeat, 1));
    });

    it('refuses forged counter changes', async () => {
      await verifiedTrustees('three-trustees');
      await assertFails(updateDoc(doc(as(ADMIN), 'organizationSettings/lodge'), {
        activeDependentAssignments: 0, lastDependentAssignmentId: 'as_forged', lastDependentAction: 'release', updatedAt: serverTimestamp(),
      }));
      const trustee = await verifiedProposal('office--trustee-1', PERSON_A, { selectionMethod: 'elected' });
      await assertFails(updateDoc(doc(as(ADMIN), 'organizationSettings/lodge'), {
        activeDependentAssignments: 1, lastDependentAssignmentId: trustee, lastDependentAction: 'activate', updatedAt: serverTimestamp(),
      }));
    });
  });
});
