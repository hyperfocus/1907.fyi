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
  type WriteBatch,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OrganizationValidationError,
  StaleOrganizationRecordError,
  activateAssignment,
  closeVacancy,
  createGroup,
  createPosition,
  getOrganizationRecord,
  grantGroupAccess,
  listGroupAssignments,
  listPersonAssignments,
  listPositionHistory,
  listTargetEvidence,
  openVacancy,
  proposeAssignment,
  recordEvidence,
  recordVacancy,
  releaseAssignment,
  renewGroupAccess,
  revokeGroupAccess,
  setAssignmentPublication,
  setTrusteeConfiguration,
  updateAssignment,
  updateGroup,
  updateGroupCapabilities,
  updatePosition,
  verifyAssignment,
  voidProposedAssignment,
  type GroupInput,
  type PositionInput,
  type ProposedAssignmentInput,
} from '../../src/lib/firebase/organization';
import { changedFields, defaultSeatLimit } from '../../src/lib/organization/operations/lifecycle';
import {
  ORGANIZATION_COLLECTIONS as C,
  grantCapabilities,
  groupPositionId,
  officePositionId,
  type EvidenceTargetType,
  type GrantCapability,
  type LodgeSettingsRecord,
  type OrganizationAssignmentRecord,
  type OrganizationGrantRecord,
  type OrganizationGroupRecord,
  type OrganizationPositionRecord,
  type OrganizationSeatRecord,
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
const CONFIG_READER = 'org-config-reader';
const ASSIGNMENT_READER = 'org-assignment-reader';
const EVIDENCE_READER = 'org-evidence-reader';
const A = { uid: ADMIN };

const PERSON_A = 'p_AAAAAAAAAA';
const PERSON_B = 'p_BBBBBBBBBB';
const PERSON_C = 'p_CCCCCCCCCC';
const ALL_CAPS: GrantCapability[] = [...grantCapabilities];
const DAY = 86_400_000;

function standingGroup(groupId: string, overrides: Partial<GroupInput> = {}): GroupInput {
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
    evidenceId: null,
    reviewBy: null,
    publication: 'private',
    ...overrides,
  };
}

function localGroup(groupId: string, overrides: Partial<GroupInput> = {}): GroupInput {
  return standingGroup(groupId, {
    classification: 'local-committee',
    name: 'Technology working group',
    recognition: 'proposed',
    operatingStatus: 'inactive',
    ...overrides,
  });
}

function groupDoc(input: GroupInput, overrides: Record<string, unknown> = {}) {
  return { ...input, verifiedVersion: null, approvedVersion: null, ...overrides };
}

function groupPosition(
  groupId: string,
  roleKey: 'chair' | 'member' | 'coordinator',
  overrides: Partial<PositionInput> = {},
): PositionInput {
  const positionId = groupPositionId(groupId, roleKey);
  const capacity = roleKey === 'chair' ? 'single' : 'multiple';
  return {
    positionId,
    scope: 'group',
    roleKey,
    groupId,
    capacity,
    maxHolders: defaultSeatLimit(positionId, capacity),
    trusteeModel: null,
    trusteeDependent: groupId === 'loss-prevention',
    selectionMethod: groupId === 'loss-prevention' && roleKey === 'chair' ? 'by-virtue-of-office' : 'appointed-by-president',
    termRule: 'one-year',
    status: 'active',
    reviewBy: null,
    ...overrides,
  };
}

function officePosition(roleKey: OrganizationPositionRecord['roleKey'], overrides: Partial<PositionInput> = {}): PositionInput {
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
    maxHolders: 1,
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

function positionDoc(input: PositionInput) {
  return { ...input, currentHolders: 0, openVacancies: 0, lastSeatChangeId: null, lastSeatChange: null };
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
    reviewBy: '2027-05-01',
    supersedesId: null,
    ...overrides,
  };
}

function assignmentDoc(positionId: string, personRef: string, groupId: string | null, overrides: Record<string, unknown> = {}) {
  return {
    ...proposal(positionId, personRef),
    groupId,
    seatId: positionId,
    accountUid: null,
    trusteeDependent: false,
    effectiveTo: null,
    status: 'proposed',
    endReason: null,
    verificationStatus: 'unverified',
    verifiedDate: null,
    verifiedVersion: null,
    evidenceId: null,
    publication: 'private',
    approvedVersion: null,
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

  async function disable() {
    await seed('organizationSettings/control', { enabled: false });
  }

  async function evidenceFor(
    targetType: EvidenceTargetType,
    targetId: string,
    groupId: string | null,
    options: { actor?: string; observedDate?: string; supersedes?: string | null } = {},
  ): Promise<string> {
    const actor = options.actor ?? ADMIN;
    return recordEvidence(as(actor), { uid: actor }, {
      groupId,
      targetType,
      targetId,
      kind: 'lodge-minutes-reference',
      locator: 'Board minutes binder, November 2026 regular meeting',
      observedDate: options.observedDate ?? '2026-11-05',
      reviewBy: '2027-05-01',
      supersedesEvidenceId: options.supersedes ?? null,
    });
  }

  async function verifiedTrustees(model: 'three-trustees' | 'one-trustee', expectedVersion: number | null = null, verifiedDate = '2026-11-05') {
    const ev = await evidenceFor('settings', 'lodge', null);
    await setTrusteeConfiguration(as(ADMIN), A, {
      trusteeModel: model,
      verificationStatus: 'verified',
      verifiedDate,
      reviewBy: '2027-11-05',
      evidenceId: ev,
    }, expectedVersion);
  }

  /** Records evidence for the assignment and verifies it. Leaves the assignment at version + 1. */
  async function verify(id: string, version = 1, verifiedDate = '2026-11-06'): Promise<string> {
    const record = await read<OrganizationAssignmentRecord>(`${C.assignments}/${id}`);
    const ev = await evidenceFor('assignment', id, record.groupId);
    await verifyAssignment(as(ADMIN), A, id, version, { evidenceId: ev, verifiedDate });
    return ev;
  }

  /** A proposal verified by an administrator, at version 2. */
  async function verifiedProposal(positionId: string, personRef: string, overrides: Partial<ProposedAssignmentInput> = {}) {
    const id = await proposeAssignment(as(ADMIN), A, proposal(positionId, personRef, overrides));
    await verify(id);
    return id;
  }

  async function currentAssignment(positionId: string, personRef: string, overrides: Partial<ProposedAssignmentInput> = {}) {
    const id = await verifiedProposal(positionId, personRef, overrides);
    await activateAssignment(as(ADMIN), A, id, 2);
    return id;
  }

  async function verifyGroup(groupId: string, version: number, approve = false) {
    const ev = await evidenceFor('group', groupId, groupId);
    await updateGroup(as(ADMIN), A, groupId, version, {
      verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceId: ev,
    }, 'verification');
    if (approve) await updateGroup(as(ADMIN), A, groupId, version + 1, { publication: 'approved' }, 'publication-review');
    return ev;
  }

  /** Writes a record plus a matching audit without the adapter's TypeScript checks. */
  async function rawCreate(
    db: Firestore,
    actor: string,
    input: {
      targetType: string;
      collectionName: string;
      id: string;
      data: Record<string, unknown>;
      groupId: string | null;
      afterStatus: string | null;
      audit?: Record<string, unknown>;
      withUpdatedAt?: boolean;
    },
  ) {
    const auditId = `oa_raw_${Math.random().toString(36).slice(2, 12)}`;
    const batch = writeBatch(db);
    batch.set(doc(db, C.audits, auditId), {
      action: 'create',
      targetType: input.targetType,
      targetId: input.id,
      groupId: input.groupId,
      byUid: actor,
      at: serverTimestamp(),
      beforeVersion: null,
      afterVersion: 1,
      beforeStatus: null,
      afterStatus: input.afterStatus,
      changedFields: [],
      reasonCode: 'initial-record',
      ...input.audit,
    });
    batch.set(doc(db, input.collectionName, input.id), {
      ...input.data,
      version: 1,
      lastAuditId: auditId,
      createdAt: serverTimestamp(),
      ...(input.withUpdatedAt === false ? {} : { updatedAt: serverTimestamp() }),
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
      extra?: (batch: WriteBatch, before: Record<string, unknown>) => void;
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
    input.extra?.(batch, before);
    return batch.commit();
  }

  /** Takes a seat and a holder slot without the adapter's checks, so only the rules decide. */
  async function rawActivate(id: string) {
    const db = as(ADMIN);
    const before = await read<Record<string, unknown>>(`${C.assignments}/${id}`);
    const position = await read<OrganizationPositionRecord>(`${C.positions}/${String(before.positionId)}`);
    const lodge = before.trusteeDependent ? await read<LodgeSettingsRecord>('organizationSettings/lodge') : null;
    return rawUpdate(db, ADMIN, {
      targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status', patch: { status: 'current' },
      extra: (batch) => {
        batch.set(doc(db, C.seats, String(before.seatId)), {
          positionId: before.positionId,
          personRef: position.capacity === 'single' ? null : before.personRef,
          currentAssignmentId: id,
          openVacancyId: null,
          updatedAt: serverTimestamp(),
        });
        batch.update(doc(db, C.positions, position.positionId), {
          currentHolders: position.currentHolders + 1, lastSeatChangeId: id, lastSeatChange: 'activate', updatedAt: serverTimestamp(),
        });
        if (lodge) {
          batch.update(doc(db, C.settings, 'lodge'), {
            activeDependentAssignments: lodge.activeDependentAssignments + 1,
            lastDependentAssignmentId: id,
            lastDependentAction: 'activate',
            updatedAt: serverTimestamp(),
          });
        }
      },
    });
  }

  function rawRetire(db: Firestore, actor: string, positionId: string) {
    return rawUpdate(db, actor, {
      targetType: 'position', collectionName: C.positions, id: positionId, statusKey: 'status', patch: { status: 'retired' },
    });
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
    for (const uid of [COORDINATOR, OTHER_COORDINATOR, CONFIG_READER, ASSIGNMENT_READER, EVIDENCE_READER]) {
      await seed(`users/${uid}`, userProfile(uid, 'member'));
    }
  });

  describe('release controls', () => {
    it('refuses every organization write until the Admin SDK control flag is on', async () => {
      await assertFails(createGroup(as(ADMIN), A, standingGroup('activities')));
      await disable();
      await assertFails(createGroup(as(ADMIN), A, standingGroup('activities')));
      await enable();
      await assertSucceeds(createGroup(as(ADMIN), A, standingGroup('activities')));
    });

    it('never lets a browser client write the control flag', async () => {
      await assertFails(setDoc(doc(as(ADMIN), 'organizationSettings/control'), { enabled: true }));
      await enable();
      await assertFails(updateDoc(doc(as(ADMIN), 'organizationSettings/control'), { enabled: false }));
    });

    it('stops every mutation and every delegated read when switched off; administrators keep reads', async () => {
      await enable();
      await createGroup(as(ADMIN), A, standingGroup('activities'));
      await createPosition(as(ADMIN), A, groupPosition('activities', 'member'));
      await createPosition(as(ADMIN), A, officePosition('sergeant-at-arms'));
      const proposalId = await proposeAssignment(as(ADMIN), A, proposal('activities--member', PERSON_A));
      const current = await currentAssignment('office--sergeant-at-arms', PERSON_B);
      const grantId = await grantGroupAccess(as(ADMIN), A, { uid: COORDINATOR, groupId: 'activities', capabilities: ALL_CAPS });
      await assertSucceeds(getDoc(doc(as(COORDINATOR), C.groups, 'activities')));

      await disable();
      await assertFails(updateGroup(as(ADMIN), A, 'activities', 1, { localSummary: 'Off' }, 'routine-review'));
      await assertFails(createPosition(as(ADMIN), A, groupPosition('activities', 'coordinator')));
      await assertFails(proposeAssignment(as(ADMIN), A, proposal('activities--member', PERSON_B)));
      await assertFails(voidProposedAssignment(as(ADMIN), A, proposalId, 1, 'not-confirmed'));
      await assertFails(releaseAssignment(as(ADMIN), A, current, 3, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'term-completed' }));
      await assertFails(evidenceFor('group', 'activities', 'activities'));
      await assertFails(recordVacancy(as(ADMIN), A, { positionId: 'office--sergeant-at-arms', observedDate: '2026-12-01', reviewBy: null }));
      await assertFails(setTrusteeConfiguration(as(ADMIN), A, {
        trusteeModel: 'unknown', verificationStatus: 'unverified', verifiedDate: null, reviewBy: null, evidenceId: null,
      }, null));
      await assertFails(revokeGroupAccess(as(ADMIN), A, grantId, 1));
      await assertFails(updateGroup(as(COORDINATOR), { uid: COORDINATOR }, 'activities', 1, { localSummary: 'Off' }, 'routine-review'));

      await assertFails(getDoc(doc(as(COORDINATOR), C.groups, 'activities')));
      await assertFails(listGroupAssignments(as(COORDINATOR), 'activities', 'proposed'));
      await assertSucceeds(getDoc(doc(as(ADMIN), C.groups, 'activities')));
      await assertSucceeds(listGroupAssignments(as(ADMIN), 'activities', 'proposed'));
      await assertSucceeds(getDocs(query(collection(as(ADMIN), C.audits), where('groupId', '==', 'activities'))));

      await enable();
      await assertSucceeds(getDoc(doc(as(COORDINATOR), C.groups, 'activities')));
    });
  });

  describe('least-privilege grants', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), A, standingGroup('activities'));
      await createGroup(as(ADMIN), A, standingGroup('membership'));
      await createPosition(as(ADMIN), A, groupPosition('activities', 'chair'));
      await createPosition(as(ADMIN), A, groupPosition('membership', 'chair'));
      await createPosition(as(ADMIN), A, officePosition('sergeant-at-arms'));
      await proposeAssignment(as(ADMIN), A, proposal('activities--chair', PERSON_A));
      await proposeAssignment(as(ADMIN), A, proposal('membership--chair', PERSON_B));
      await evidenceFor('group', 'activities', 'activities');
      await evidenceFor('group', 'membership', 'membership');
      await recordVacancy(as(ADMIN), A, { positionId: 'office--sergeant-at-arms', observedDate: '2026-12-01', reviewBy: null }, 'vc_reported');
      await grantGroupAccess(as(ADMIN), A, { uid: COORDINATOR, groupId: 'activities', capabilities: ALL_CAPS, days: 90 });
      await grantGroupAccess(as(ADMIN), A, { uid: CONFIG_READER, groupId: 'activities', capabilities: ['read-group-config'] });
      await grantGroupAccess(as(ADMIN), A, { uid: ASSIGNMENT_READER, groupId: 'activities', capabilities: ['read-assignments'] });
      await grantGroupAccess(as(ADMIN), A, { uid: EVIDENCE_READER, groupId: 'activities', capabilities: ['read-evidence'] });
    });

    const groupAudits = (db: Firestore, groupId: string) =>
      getDocs(query(collection(db, C.audits), where('groupId', '==', groupId)));

    it('denies anonymous visitors, members, organizers and publishers every organization read', async () => {
      for (const db of [anon(), as(MEMBER), as(ORGANIZER), as(PUBLISHER)]) {
        await assertFails(getDoc(doc(db, C.groups, 'activities')));
        await assertFails(getDoc(doc(db, C.positions, 'activities--chair')));
        await assertFails(listGroupAssignments(db, 'activities', 'proposed'));
        await assertFails(listTargetEvidence(db, 'group', 'activities', 'activities'));
        await assertFails(groupAudits(db, 'activities'));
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

    it('gives each read capability exactly one kind of record', async () => {
      const config = as(CONFIG_READER);
      await assertSucceeds(getDoc(doc(config, C.groups, 'activities')));
      await assertSucceeds(getDoc(doc(config, C.positions, 'activities--chair')));
      await assertFails(listGroupAssignments(config, 'activities', 'proposed'));
      await assertFails(listTargetEvidence(config, 'group', 'activities', 'activities'));

      const assignments = as(ASSIGNMENT_READER);
      await assertSucceeds(listGroupAssignments(assignments, 'activities', 'proposed'));
      await assertSucceeds(getDoc(doc(assignments, C.positions, 'activities--chair')));
      await assertFails(getDoc(doc(assignments, C.groups, 'activities')));
      await assertFails(listTargetEvidence(assignments, 'group', 'activities', 'activities'));

      const evidence = as(EVIDENCE_READER);
      await assertSucceeds(listTargetEvidence(evidence, 'group', 'activities', 'activities'));
      await assertFails(getDoc(doc(evidence, C.groups, 'activities')));
      await assertFails(listGroupAssignments(evidence, 'activities', 'proposed'));
      await assertFails(getDoc(doc(evidence, C.positions, 'activities--chair')));
    });

    it('limits delegated assignment reads to proposed and current terms; history stays with administrators', async () => {
      const proposed = (await listGroupAssignments(as(ADMIN), 'activities', 'proposed')).items[0]!.id;
      await createPosition(as(ADMIN), A, groupPosition('activities', 'member'));
      const current = await currentAssignment('activities--member', PERSON_A);
      const ended = await currentAssignment('activities--member', PERSON_B);
      await releaseAssignment(as(ADMIN), A, ended, 3, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'resigned' });
      const voided = await proposeAssignment(as(ADMIN), A, proposal('activities--member', PERSON_C));
      await voidProposedAssignment(as(ADMIN), A, voided, 1, 'not-confirmed');

      for (const uid of [ASSIGNMENT_READER, COORDINATOR]) {
        const db = as(uid);
        await assertSucceeds(getDoc(doc(db, C.assignments, proposed)));
        await assertSucceeds(getDoc(doc(db, C.assignments, current)));
        await assertFails(getDoc(doc(db, C.assignments, ended)));
        await assertFails(getDoc(doc(db, C.assignments, voided)));
        await assertSucceeds(listGroupAssignments(db, 'activities', 'proposed'));
        await assertSucceeds(listGroupAssignments(db, 'activities', 'current'));
        await assertFails(listGroupAssignments(db, 'activities', 'ended'));
        await assertFails(listGroupAssignments(db, 'activities', 'voided'));
        await assertSucceeds(getDocs(query(collection(db, C.assignments),
          where('groupId', '==', 'activities'), where('status', 'in', ['proposed', 'current']))));
        await assertFails(getDocs(query(collection(db, C.assignments), where('groupId', '==', 'activities'))));
        await assertFails(listPositionHistory(db, 'activities--member'));
        await assertFails(listPersonAssignments(db, PERSON_B));
      }

      const admin = as(ADMIN);
      await assertSucceeds(getDoc(doc(admin, C.assignments, ended)));
      await assertSucceeds(getDoc(doc(admin, C.assignments, voided)));
      expect((await listGroupAssignments(admin, 'activities', 'ended')).items.map((row) => row.id)).toEqual([ended]);
      expect((await listPositionHistory(admin, 'activities--member')).items).toHaveLength(3);
    });

    it('limits delegated evidence reads to group evidence; assignment, vacancy and settings evidence stay with administrators', async () => {
      const proposed = (await listGroupAssignments(as(ADMIN), 'activities', 'proposed')).items[0]!.id;
      await createPosition(as(ADMIN), A, groupPosition('activities', 'member'));
      const current = await currentAssignment('activities--member', PERSON_A);
      const ended = await currentAssignment('activities--member', PERSON_B);
      await releaseAssignment(as(ADMIN), A, ended, 3, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'resigned' });
      const voided = await proposeAssignment(as(ADMIN), A, proposal('activities--member', PERSON_C));
      await voidProposedAssignment(as(ADMIN), A, voided, 1, 'not-confirmed');
      const groupVacancy = await recordVacancy(as(ADMIN), A, { positionId: 'activities--chair', observedDate: '2026-12-01', reviewBy: null });

      const groupEvidence = (await listTargetEvidence(as(ADMIN), 'group', 'activities', 'activities')).items[0]!.id;
      const assignmentEvidence: [string, string][] = [];
      for (const id of [proposed, current, ended, voided]) {
        assignmentEvidence.push([id, await evidenceFor('assignment', id, 'activities')]);
      }
      const vacancyEvidence = await evidenceFor('vacancy', groupVacancy, 'activities');
      const settingsEvidence = await evidenceFor('settings', 'lodge', null);

      for (const uid of [EVIDENCE_READER, COORDINATOR]) {
        const db = as(uid);
        await assertSucceeds(getDoc(doc(db, C.evidence, groupEvidence)));
        await assertSucceeds(listTargetEvidence(db, 'group', 'activities', 'activities'));
        for (const [id, evidenceId] of assignmentEvidence) {
          await assertFails(getDoc(doc(db, C.evidence, evidenceId)));
          await assertFails(listTargetEvidence(db, 'assignment', id, 'activities'));
        }
        await assertFails(getDoc(doc(db, C.evidence, vacancyEvidence)));
        await assertFails(listTargetEvidence(db, 'vacancy', groupVacancy, 'activities'));
        await assertFails(getDoc(doc(db, C.evidence, settingsEvidence)));
        await assertFails(getDocs(query(collection(db, C.evidence), where('groupId', '==', 'activities'))));
      }
      await assertSucceeds(evidenceFor('assignment', proposed, 'activities', { actor: COORDINATOR }));

      const admin = as(ADMIN);
      for (const [id, evidenceId] of assignmentEvidence) {
        await assertSucceeds(getDoc(doc(admin, C.evidence, evidenceId)));
        await assertSucceeds(listTargetEvidence(admin, 'assignment', id, 'activities'));
      }
      await assertSucceeds(getDoc(doc(admin, C.evidence, vacancyEvidence)));
    });

    it('keeps audits, vacancies, seats and lodge settings with administrators, even for a full grant', async () => {
      const db = as(COORDINATOR);
      await assertFails(groupAudits(db, 'activities'));
      await assertFails(getDocs(query(collection(db, C.audits), where('targetType', '==', 'group'), where('targetId', '==', 'activities'))));
      await assertFails(getDoc(doc(db, C.vacancies, 'vc_reported')));
      await assertFails(getDocs(collection(db, C.seats)));
      await assertFails(getDoc(doc(db, 'organizationSettings/lodge')));
      await assertSucceeds(groupAudits(as(ADMIN), 'activities'));
    });

    it('isolates groups for every capability', async () => {
      const db = as(COORDINATOR);
      await assertFails(getDoc(doc(db, C.groups, 'membership')));
      await assertFails(getDoc(doc(db, C.positions, 'membership--chair')));
      await assertFails(listGroupAssignments(db, 'membership', 'proposed'));
      await assertFails(listTargetEvidence(db, 'group', 'membership', 'membership'));
      await assertFails(getDocs(collection(db, C.assignments)));
      await assertFails(getDocs(collection(db, C.evidence)));
      await assertFails(updateGroup(db, { uid: COORDINATOR }, 'membership', 1, { localSummary: 'Not mine' }, 'routine-review'));
      await assertFails(proposeAssignment(db, { uid: COORDINATOR }, proposal('membership--chair', PERSON_C)));
      await assertFails(evidenceFor('group', 'membership', 'membership', { actor: COORDINATOR }));
    });

    it('gives a read capability no write', async () => {
      await assertFails(updateGroup(as(CONFIG_READER), { uid: CONFIG_READER }, 'activities', 1, { localSummary: 'Read only' }, 'routine-review'));
      await assertFails(proposeAssignment(as(ASSIGNMENT_READER), { uid: ASSIGNMENT_READER }, proposal('activities--chair', PERSON_C)));
      await assertFails(evidenceFor('group', 'activities', 'activities', { actor: EVIDENCE_READER }));
    });

    it('requires each write capability to carry its read capability', async () => {
      await expect(grantGroupAccess(as(ADMIN), A, { uid: OTHER_COORDINATOR, groupId: 'membership', capabilities: ['manage-group-config'] }))
        .rejects.toThrow(OrganizationValidationError);
      for (const capabilities of [['propose-assignments'], ['record-evidence'], ['manage-group-config'], [], ['read-audits']]) {
        await assertFails(rawCreate(as(ADMIN), ADMIN, {
          targetType: 'grant', collectionName: C.grants, id: `${OTHER_COORDINATOR}__membership`, groupId: 'membership', afterStatus: 'active',
          data: { uid: OTHER_COORDINATOR, groupId: 'membership', capabilities, status: 'active',
            expiresAt: Timestamp.fromMillis(Date.now() + DAY), revokedAt: null },
        }));
      }
      await assertSucceeds(grantGroupAccess(as(ADMIN), A, {
        uid: OTHER_COORDINATOR, groupId: 'membership', capabilities: ['read-assignments', 'propose-assignments'],
      }));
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
      await revokeGroupAccess(as(ADMIN), A, grantId, Number(grant.version));
      await assertFails(getDoc(doc(as(COORDINATOR), C.groups, 'activities')));
    });

    it('defaults grants to 365 days, caps them at 400, and requires explicit renewal', async () => {
      const grantId = `${CONFIG_READER}__activities`;
      const grant = await read<OrganizationGrantRecord & { expiresAt: Timestamp }>(`${C.grants}/${grantId}`);
      expect(Math.round((grant.expiresAt.toMillis() - Date.now()) / DAY)).toBe(365);

      await expect(grantGroupAccess(as(ADMIN), A, { uid: CONFIG_READER, groupId: 'activities', capabilities: ['read-group-config'] }))
        .rejects.toThrow(OrganizationValidationError);
      await expect(renewGroupAccess(as(ADMIN), A, grantId, 1, 401)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'grant', collectionName: C.grants, id: `${MEMBER}__membership`, groupId: 'membership', afterStatus: 'active',
        data: { uid: MEMBER, groupId: 'membership', capabilities: ['read-group-config'], status: 'active',
          expiresAt: Timestamp.fromMillis(Date.now() + 401 * DAY), revokedAt: null },
      }));

      await updateGroupCapabilities(as(ADMIN), A, grantId, 1, ['read-group-config', 'read-evidence']);
      const changed = await read<OrganizationGrantRecord & { expiresAt: Timestamp }>(`${C.grants}/${grantId}`);
      expect(changed.expiresAt.toMillis()).toBe(grant.expiresAt.toMillis());

      await revokeGroupAccess(as(ADMIN), A, grantId, 2);
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'grant', collectionName: C.grants, id: grantId, statusKey: 'status', patch: { status: 'active', revokedAt: null },
      }));
      await assertSucceeds(renewGroupAccess(as(ADMIN), A, grantId, 3, 30));
      await assertSucceeds(getDoc(doc(as(CONFIG_READER), C.groups, 'activities')));
    });

    it('prevents privilege escalation through grants', async () => {
      const grantId = `${COORDINATOR}__activities`;
      await assertFails(rawUpdate(as(COORDINATOR), COORDINATOR, {
        targetType: 'grant', collectionName: C.grants, id: grantId, statusKey: 'status',
        patch: { expiresAt: Timestamp.fromMillis(Date.now() + 300 * DAY) },
      }));
      await assertFails(grantGroupAccess(as(COORDINATOR), { uid: COORDINATOR }, {
        uid: OTHER_COORDINATOR, groupId: 'activities', capabilities: ['read-group-config'],
      }));
      await assertFails(rawCreate(as(COORDINATOR), COORDINATOR, {
        targetType: 'grant', collectionName: C.grants, id: `${COORDINATOR}__membership`, groupId: 'membership', afterStatus: 'active',
        data: { uid: COORDINATOR, groupId: 'membership', capabilities: ['read-group-config'], status: 'active',
          expiresAt: Timestamp.fromMillis(Date.now() + DAY), revokedAt: null },
      }));
      await expect(grantGroupAccess(as(ADMIN), A, { uid: ADMIN, groupId: 'activities', capabilities: ['read-group-config'] }))
        .rejects.toThrow(OrganizationValidationError);
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'grant', collectionName: C.grants, id: `${ADMIN}__membership`, groupId: 'membership', afterStatus: 'active',
        data: { uid: ADMIN, groupId: 'membership', capabilities: ['read-group-config'], status: 'active',
          expiresAt: Timestamp.fromMillis(Date.now() + DAY), revokedAt: null },
      }));
      await assertFails(grantGroupAccess(as(ADMIN), A, { uid: ADMIN_TWO, groupId: 'membership', capabilities: ['read-group-config'] }));
      const profile = await read<Record<string, unknown>>(`users/${COORDINATOR}`);
      expect(profile.role).toBe('member');
    });

    it('keeps audits to field names, never holder names or values', async () => {
      const audits = await getDocs(query(collection(as(ADMIN), C.audits), where('targetType', '==', 'assignment')));
      expect(audits.size).toBeGreaterThan(0);
      for (const row of audits.docs) {
        expect(JSON.stringify(row.data())).not.toContain('Synthetic Holder');
        expect(Object.keys(row.data()).sort()).toEqual([
          'action', 'afterStatus', 'afterVersion', 'at', 'beforeStatus', 'beforeVersion', 'byUid',
          'changedFields', 'groupId', 'reasonCode', 'targetId', 'targetType',
        ]);
      }
    });

    it('refuses contact details in names, summaries and evidence locators', async () => {
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id: 'as_contact', groupId: 'activities', afterStatus: 'proposed',
        data: assignmentDoc('activities--chair', PERSON_C, 'activities', { holderName: 'Reach me at someone@example.com' }),
      }));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition',
        patch: { localSummary: 'Call 360-555-0100 to help' },
      }));
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'evidence', collectionName: C.evidence, id: 'ev_contact', groupId: null, afterStatus: null, withUpdatedAt: false,
        data: { groupId: null, targetType: 'settings', targetId: 'lodge', kind: 'other', locator: 'Phone 360 555 0100',
          observedDate: '2026-11-05', reviewBy: null, supersedesEvidenceId: null },
      }));
    });
  });

  describe('evidence integrity', () => {
    let proposalId: string;
    let otherId: string;

    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), A, standingGroup('activities'));
      await createGroup(as(ADMIN), A, standingGroup('membership'));
      await createPosition(as(ADMIN), A, groupPosition('activities', 'chair'));
      await createPosition(as(ADMIN), A, groupPosition('membership', 'chair'));
      await createPosition(as(ADMIN), A, officePosition('sergeant-at-arms'));
      proposalId = await proposeAssignment(as(ADMIN), A, proposal('activities--chair', PERSON_A));
      otherId = await proposeAssignment(as(ADMIN), A, proposal('membership--chair', PERSON_B));
      await grantGroupAccess(as(ADMIN), A, { uid: COORDINATOR, groupId: 'activities', capabilities: ALL_CAPS });
    });

    const verifyPatch = (evidenceId: string, verifiedDate = '2026-11-06') => ({
      verificationStatus: 'verified', verifiedDate, verifiedVersion: 2, evidenceId,
    });

    it('refuses verification that cites missing evidence', async () => {
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id: proposalId, statusKey: 'status', patch: verifyPatch('ev_missing000'),
      }));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id: proposalId, statusKey: 'status',
        patch: { verificationStatus: 'verified', verifiedDate: '2026-11-06', verifiedVersion: 2, evidenceId: null },
      }));
    });

    it('refuses evidence recorded for another record, another group or another kind of record', async () => {
      const otherAssignment = await evidenceFor('assignment', otherId, 'membership');
      const groupEvidence = await evidenceFor('group', 'activities', 'activities');
      for (const evidenceId of [otherAssignment, groupEvidence]) {
        await assertFails(rawUpdate(as(ADMIN), ADMIN, {
          targetType: 'assignment', collectionName: C.assignments, id: proposalId, statusKey: 'status', patch: verifyPatch(evidenceId),
        }));
        await assertFails(verifyAssignment(as(ADMIN), A, proposalId, 1, { evidenceId, verifiedDate: '2026-11-06' }));
      }
      const rawEvidence = (id: string, targetType: string, targetId: string, groupId: string | null) =>
        rawCreate(as(ADMIN), ADMIN, {
          targetType: 'evidence', collectionName: C.evidence, id, groupId, afterStatus: null, withUpdatedAt: false,
          data: { groupId, targetType, targetId, kind: 'other', locator: 'Board minutes binder',
            observedDate: '2026-11-05', reviewBy: null, supersedesEvidenceId: null },
        });
      await assertFails(rawEvidence('ev_wronggroup1', 'assignment', proposalId, 'membership'));
      await assertFails(rawEvidence('ev_wronggroup2', 'group', 'activities', 'membership'));
      await assertFails(rawEvidence('ev_wronggroup3', 'settings', 'lodge', 'activities'));
      await assertSucceeds(rawEvidence('ev_rightgroup1', 'assignment', proposalId, 'activities'));
      const matching = await evidenceFor('assignment', proposalId, 'activities');
      await assertSucceeds(verifyAssignment(as(ADMIN), A, proposalId, 1, { evidenceId: matching, verifiedDate: '2026-11-06' }));
    });

    it('refuses evidence observed after the verification date', async () => {
      const later = await evidenceFor('assignment', proposalId, 'activities', { observedDate: '2026-12-15' });
      await assertFails(verifyAssignment(as(ADMIN), A, proposalId, 1, { evidenceId: later, verifiedDate: '2026-12-01' }));
      await assertSucceeds(verifyAssignment(as(ADMIN), A, proposalId, 1, { evidenceId: later, verifiedDate: '2026-12-15' }));
    });

    it('checks evidence references on unverified records too', async () => {
      const unrelated = await evidenceFor('assignment', otherId, 'membership');
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id: proposalId, statusKey: 'status', patch: { evidenceId: unrelated },
      }));
      const groupUnrelated = await evidenceFor('group', 'membership', 'membership');
      await assertFails(updateGroup(as(COORDINATOR), { uid: COORDINATOR }, 'activities', 1, { evidenceId: groupUnrelated }, 'routine-review'));
    });

    it('lets a coordinator record evidence only for their own group and its assignments', async () => {
      await assertSucceeds(evidenceFor('group', 'activities', 'activities', { actor: COORDINATOR }));
      await assertSucceeds(evidenceFor('assignment', proposalId, 'activities', { actor: COORDINATOR }));
      await assertFails(evidenceFor('assignment', otherId, 'membership', { actor: COORDINATOR }));
      await assertFails(evidenceFor('settings', 'lodge', null, { actor: COORDINATOR }));
      await assertFails(evidenceFor('vacancy', 'vc_anything01', null, { actor: COORDINATOR }));
    });

    it('keeps evidence append-only and supersession within one record', async () => {
      const first = await evidenceFor('assignment', proposalId, 'activities');
      await assertFails(updateDoc(doc(as(ADMIN), C.evidence, first), { locator: 'Rewritten locator text' }));
      await assertFails(deleteDoc(doc(as(ADMIN), C.evidence, first)));
      await assertFails(evidenceFor('assignment', otherId, 'membership', { supersedes: first }));
      await assertSucceeds(evidenceFor('assignment', proposalId, 'activities', { supersedes: first }));
    });
  });

  describe('verification and publication integrity', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), A, standingGroup('activities'));
      await verifyGroup('activities', 1, true);
      await grantGroupAccess(as(ADMIN), A, { uid: COORDINATOR, groupId: 'activities', capabilities: ALL_CAPS });
    });

    const group = () => read<OrganizationGroupRecord>(`${C.groups}/activities`);

    it('stamps verification and approval with the version they apply to', async () => {
      expect(await group()).toMatchObject({ version: 3, verificationStatus: 'verified', verifiedVersion: 2, publication: 'approved', approvedVersion: 3 });
    });

    it('stops a coordinator from swapping evidence while keeping verification', async () => {
      const replacement = await evidenceFor('group', 'activities', 'activities', { actor: COORDINATOR });
      await assertFails(rawUpdate(as(COORDINATOR), COORDINATOR, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition', patch: { evidenceId: replacement },
      }));
      await assertFails(rawUpdate(as(COORDINATOR), COORDINATOR, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition',
        patch: { evidenceId: replacement, verifiedVersion: 4, approvedVersion: 4 },
      }));
      await assertSucceeds(updateGroup(as(COORDINATOR), { uid: COORDINATOR }, 'activities', 3, { evidenceId: replacement }, 'routine-review'));
      expect(await group()).toMatchObject({
        evidenceId: replacement, verificationStatus: 'needs-review', verifiedDate: null, verifiedVersion: null,
        publication: 'withdrawn', approvedVersion: null,
      });
    });

    it('withdraws approval when published content changes, while operational changes keep verification', async () => {
      const recruitment = { status: 'open', modes: ['serve'], opensOn: null, closesOn: null };
      await assertFails(rawUpdate(as(COORDINATOR), COORDINATOR, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition', patch: { recruitment },
      }));
      await assertSucceeds(updateGroup(as(COORDINATOR), { uid: COORDINATOR }, 'activities', 3, { recruitment: recruitment as never }, 'recruitment-change'));
      expect(await group()).toMatchObject({ verificationStatus: 'verified', verifiedVersion: 2, publication: 'withdrawn', approvedVersion: null });
      await assertSucceeds(updateGroup(as(COORDINATOR), { uid: COORDINATOR }, 'activities', 4, { reviewBy: '2027-06-01' }, 'routine-review'));
      expect(await group()).toMatchObject({ verificationStatus: 'verified', verifiedVersion: 2 });
    });

    it('never lets a coordinator raise a review state', async () => {
      await updateGroup(as(COORDINATOR), { uid: COORDINATOR }, 'activities', 3, { localSummary: 'Plans lodge social events.' }, 'routine-review');
      await assertFails(rawUpdate(as(COORDINATOR), COORDINATOR, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition', patch: { publication: 'approved', approvedVersion: 5 },
      }));
      const current = await group();
      await assertFails(rawUpdate(as(COORDINATOR), COORDINATOR, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition',
        patch: { verificationStatus: 'verified', verifiedDate: '2026-12-02', verifiedVersion: 5, evidenceId: current.evidenceId },
      }));
      await assertFails(updateGroup(as(COORDINATOR), { uid: COORDINATOR }, 'activities', 4, {
        verificationStatus: 'verified', verifiedDate: '2026-12-02',
      }, 'verification'));
    });

    it('refuses a stale stamp from an administrator too, and accepts an explicit re-verification', async () => {
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition', patch: { localSummary: 'Changed quietly' },
      }));
      await updateGroup(as(ADMIN), A, 'activities', 3, { localSummary: 'Changed openly' }, 'routine-review');
      expect(await group()).toMatchObject({ verificationStatus: 'needs-review', publication: 'withdrawn' });
      const ev = await evidenceFor('group', 'activities', 'activities', { observedDate: '2026-12-03' });
      await updateGroup(as(ADMIN), A, 'activities', 4, {
        verificationStatus: 'verified', verifiedDate: '2026-12-03', evidenceId: ev, publication: 'approved',
      }, 'verification', { verify: true, approve: true });
      expect(await group()).toMatchObject({ version: 5, verifiedVersion: 5, approvedVersion: 5, publication: 'approved' });
    });

    it('keeps a current assignment verified: material edits need a fresh administrator verification', async () => {
      await createPosition(as(ADMIN), A, groupPosition('activities', 'chair'));
      const id = await currentAssignment('activities--chair', PERSON_A);
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status', patch: { expectedEndDate: '2027-04-30' },
      }));
      await expect(updateAssignment(as(ADMIN), A, id, 3, { expectedEndDate: '2027-04-30' }, 'term-change'))
        .rejects.toThrow(OrganizationValidationError);
      await assertSucceeds(updateAssignment(as(ADMIN), A, id, 3, { expectedEndDate: '2027-04-30' }, 'term-change', { verify: true }));
      const record = await read<OrganizationAssignmentRecord>(`${C.assignments}/${id}`);
      expect(record).toMatchObject({ version: 4, verifiedVersion: 4, verificationStatus: 'verified' });
    });

    it('lets a coordinator edit a verified proposal only by lowering its review state', async () => {
      await createPosition(as(ADMIN), A, groupPosition('activities', 'member'));
      const id = await verifiedProposal('activities--member', PERSON_A);
      await assertFails(rawUpdate(as(COORDINATOR), COORDINATOR, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status', patch: { holderName: 'Renamed Holder' },
      }));
      await assertSucceeds(updateAssignment(as(COORDINATOR), { uid: COORDINATOR }, id, 2, { reviewBy: '2027-06-01' }, 'routine-review'));
      expect(await read<OrganizationAssignmentRecord>(`${C.assignments}/${id}`)).toMatchObject({ verificationStatus: 'verified', verifiedVersion: 2 });
      await assertSucceeds(updateAssignment(as(COORDINATOR), { uid: COORDINATOR }, id, 3, { holderName: 'Renamed Holder' }, 'correction'));
      expect(await read<OrganizationAssignmentRecord>(`${C.assignments}/${id}`)).toMatchObject({ verificationStatus: 'needs-review', verifiedVersion: null });
      await expect(activateAssignment(as(ADMIN), A, id, 4)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawActivate(id));
    });

    it('withdraws publication when a term ends; only an administrator approves the past term again', async () => {
      await createPosition(as(ADMIN), A, groupPosition('activities', 'chair'));
      const id = await currentAssignment('activities--chair', PERSON_A);
      await setAssignmentPublication(as(ADMIN), A, id, 3, 'approved');
      await releaseAssignment(as(ADMIN), A, id, 4, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'term-completed' });
      expect(await read<OrganizationAssignmentRecord>(`${C.assignments}/${id}`)).toMatchObject({
        status: 'ended', verificationStatus: 'needs-review', publication: 'withdrawn', approvedVersion: null,
      });
      const ending = await evidenceFor('assignment', id, 'activities', { observedDate: '2027-05-01' });
      await assertFails(rawUpdate(as(COORDINATOR), COORDINATOR, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status',
        patch: { verificationStatus: 'verified', verifiedDate: '2027-05-01', verifiedVersion: 6, evidenceId: ending },
      }));
      await assertSucceeds(updateAssignment(as(ADMIN), A, id, 5, {
        verificationStatus: 'verified', verifiedDate: '2027-05-01', evidenceId: ending,
      }, 'verification', { verify: true }));
      await assertSucceeds(setAssignmentPublication(as(ADMIN), A, id, 6, 'approved'));
    });
  });

  describe('audit integrity', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), A, standingGroup('activities'));
    });

    it('records one matching audit per change', async () => {
      const group = await read<OrganizationGroupRecord>(`${C.groups}/activities`);
      const created = await read<Record<string, unknown>>(`${C.audits}/${group.lastAuditId}`);
      expect(created).toMatchObject({ action: 'create', targetType: 'group', targetId: 'activities', byUid: ADMIN, afterVersion: 1 });

      await updateGroup(as(ADMIN), A, 'activities', 1, { localSummary: 'Plans lodge social events.' }, 'routine-review');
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
      await expect(updateGroup(as(ADMIN), A, 'activities', 7, { localSummary: 'Stale' }, 'routine-review'))
        .rejects.toThrow(StaleOrganizationRecordError);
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

  describe('concurrent updates', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), A, standingGroup('activities'));
      await createGroup(as(ADMIN), A, standingGroup('financial-review'));
      await createPosition(as(ADMIN), A, groupPosition('activities', 'chair'));
      await createPosition(as(ADMIN), A, groupPosition('financial-review', 'member'));
    });

    it('lets exactly one of two simultaneous activations take a single seat', async () => {
      const first = await verifiedProposal('activities--chair', PERSON_A);
      const second = await verifiedProposal('activities--chair', PERSON_B);
      const results = await Promise.allSettled([
        activateAssignment(as(ADMIN), A, first, 2),
        activateAssignment(as(ADMIN_TWO), { uid: ADMIN_TWO }, second, 2),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const position = await read<OrganizationPositionRecord>(`${C.positions}/activities--chair`);
      const seat = await read<OrganizationSeatRecord>(`${C.seats}/activities--chair`);
      expect(position.currentHolders).toBe(1);
      expect([first, second]).toContain(seat.currentAssignmentId);
    });

    it('lets exactly one of two simultaneous members take the last limited seat', async () => {
      const first = await verifiedProposal('financial-review--member', PERSON_A);
      const second = await verifiedProposal('financial-review--member', PERSON_B);
      const results = await Promise.allSettled([
        activateAssignment(as(ADMIN), A, first, 2),
        activateAssignment(as(ADMIN_TWO), { uid: ADMIN_TWO }, second, 2),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect((await read<OrganizationPositionRecord>(`${C.positions}/financial-review--member`)).currentHolders).toBe(1);
    });

    it('rejects the slower of two edits made from the same version', async () => {
      const results = await Promise.allSettled([
        updateGroup(as(ADMIN), A, 'activities', 1, { localSummary: 'First editor' }, 'routine-review'),
        updateGroup(as(ADMIN_TWO), { uid: ADMIN_TWO }, 'activities', 1, { localSummary: 'Second editor' }, 'routine-review'),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
      const reason = rejected.reason as { code?: string };
      expect(reason instanceof StaleOrganizationRecordError || reason.code === 'permission-denied').toBe(true);
      const group = await read<OrganizationGroupRecord>(`${C.groups}/activities`);
      expect(group.version).toBe(2);
      const audits = await getDocs(query(collection(as(ADMIN), C.audits), where('targetId', '==', 'activities')));
      expect(audits.size).toBe(2);
    });

    it('never retires a position while an activation lands at the same time', async () => {
      const id = await verifiedProposal('activities--chair', PERSON_A);
      const results = await Promise.allSettled([
        activateAssignment(as(ADMIN), A, id, 2),
        updatePosition(as(ADMIN_TWO), { uid: ADMIN_TWO }, 'activities--chair', 1, { status: 'retired' }, 'correction'),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const position = await read<OrganizationPositionRecord>(`${C.positions}/activities--chair`);
      expect(position.status === 'retired' && position.currentHolders > 0).toBe(false);
    });
  });

  describe('groups, classification and recognition', () => {
    beforeEach(enable);

    it('keeps standing committee definitions fixed to the eleven ids', async () => {
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'fellowship', groupId: 'fellowship',
        afterStatus: 'established-by-general-laws', data: groupDoc(standingGroup('fellowship')),
      }));
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'ritual', groupId: 'ritual',
        afterStatus: 'established-by-general-laws', data: groupDoc(standingGroup('ritual', { name: 'Ritual Committee' })),
      }));
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'ritual', groupId: 'ritual', afterStatus: 'proposed',
        data: groupDoc(localGroup('ritual')),
      }));
      await createGroup(as(ADMIN), A, standingGroup('ritual'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'ritual', statusKey: 'recognition', patch: { operatingStatus: 'archived' },
      }));
    });

    it('never turns a proposal into a standing committee', async () => {
      await createGroup(as(ADMIN), A, localGroup('local-technology'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'local-technology', statusKey: 'recognition',
        patch: { classification: 'standing-committee', recognition: 'established-by-general-laws', name: null },
      }));
    });

    it('moves recognition only through documented review', async () => {
      await createGroup(as(ADMIN), A, localGroup('local-technology'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'local-technology', statusKey: 'recognition', patch: { recognition: 'recognized' },
      }));
      await updateGroup(as(ADMIN), A, 'local-technology', 1, { recognition: 'under-review' }, 'recognition-change');
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'local-technology', statusKey: 'recognition', patch: { recognition: 'recognized' },
      }));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'local-technology', statusKey: 'recognition', patch: { operatingStatus: 'active' },
      }));
      const ev = await evidenceFor('group', 'local-technology', 'local-technology');
      await assertSucceeds(updateGroup(as(ADMIN), A, 'local-technology', 2, {
        recognition: 'recognized', verificationStatus: 'verified', verifiedDate: '2026-12-01', evidenceId: ev, operatingStatus: 'active',
      }, 'recognition-change'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'local-technology', statusKey: 'recognition', patch: { recognition: 'proposed' },
      }));
    });

    it('lets an independent initiative operate without lodge recognition', async () => {
      await assertSucceeds(createGroup(as(ADMIN), A, localGroup('local-community-volunteers', {
        classification: 'member-initiative', name: 'Community Volunteer initiative', recognition: 'not-sought', operatingStatus: 'active',
        recruitment: { status: 'open', modes: ['help-occasionally'], opensOn: null, closesOn: null },
      })));
      await assertSucceeds(updateGroup(as(ADMIN), A, 'local-community-volunteers', 1, { recognition: 'proposed' }, 'recognition-change'));
      await assertSucceeds(updateGroup(as(ADMIN), A, 'local-community-volunteers', 2, { recognition: 'under-review' }, 'recognition-change'));
      await assertSucceeds(updateGroup(as(ADMIN), A, 'local-community-volunteers', 3, { recognition: 'declined' }, 'recognition-change'));
      const group = await read<OrganizationGroupRecord>(`${C.groups}/local-community-volunteers`);
      expect(group.operatingStatus).toBe('active');
      expect(group.recruitment.status).toBe('open');
    });

    it('configures recruitment, verification and publication independently', async () => {
      await createGroup(as(ADMIN), A, standingGroup('activities'));
      await assertSucceeds(updateGroup(as(ADMIN), A, 'activities', 1, {
        recruitment: { status: 'open', modes: ['serve', 'help-occasionally'], opensOn: '2027-01-01', closesOn: null },
      }, 'recruitment-change'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'activities', statusKey: 'recognition', patch: { publication: 'approved', approvedVersion: 3 },
      }));
      await verifyGroup('activities', 2, true);
      const group = await read<OrganizationGroupRecord>(`${C.groups}/activities`);
      expect(group).toMatchObject({ publication: 'approved', verificationStatus: 'verified' });
      expect(group.recruitment.status).toBe('open');
    });

    it('refuses general chair recruitment for Loss Prevention', async () => {
      await createGroup(as(ADMIN), A, standingGroup('loss-prevention'));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'group', collectionName: C.groups, id: 'loss-prevention', statusKey: 'recognition',
        patch: { recruitment: { status: 'open', modes: ['chair'], opensOn: null, closesOn: null } },
      }));
      await assertSucceeds(updateGroup(as(ADMIN), A, 'loss-prevention', 1, {
        recruitment: { status: 'open', modes: ['serve'], opensOn: null, closesOn: null },
      }, 'recruitment-change'));
    });
  });

  describe('structural qualifications', () => {
    beforeEach(async () => {
      await enable();
      for (const id of ['activities', 'financial-review', 'loss-prevention', 'application-review']) {
        await createGroup(as(ADMIN), A, standingGroup(id));
      }
      await createGroup(as(ADMIN), A, localGroup('local-technology'));
      await createGroup(as(ADMIN), A, localGroup('local-helpers', {
        classification: 'member-initiative', name: 'Helping Hands initiative', recognition: 'not-sought', operatingStatus: 'active',
      }));
    });

    const rawPosition = (input: PositionInput, overrides: Partial<PositionInput> = {}) =>
      rawCreate(as(ADMIN), ADMIN, {
        targetType: 'position', collectionName: C.positions, id: input.positionId, groupId: input.groupId, afterStatus: 'active',
        data: positionDoc({ ...input, ...overrides }),
      });

    it('follows the General Laws selection method for each office', async () => {
      await assertSucceeds(createPosition(as(ADMIN), A, officePosition('president')));
      await assertSucceeds(createPosition(as(ADMIN), A, officePosition('sergeant-at-arms')));
      await assertFails(rawPosition(officePosition('vice-president'), { selectionMethod: 'appointed-by-president' }));
    });

    it('requires the President’s appointment for standing committee chairs, except Loss Prevention', async () => {
      await assertFails(rawPosition(groupPosition('activities', 'chair'), { selectionMethod: 'elected' }));
      await assertFails(rawPosition(groupPosition('activities', 'chair'), { selectionMethod: 'other-documented' }));
      await assertFails(rawPosition(groupPosition('loss-prevention', 'chair'), { selectionMethod: 'appointed-by-president' }));
      await assertFails(rawPosition(groupPosition('financial-review', 'member'), { selectionMethod: 'by-virtue-of-office' }));
      await assertSucceeds(rawPosition(groupPosition('activities', 'chair')));
      await assertSucceeds(rawPosition(groupPosition('loss-prevention', 'chair')));
      await assertSucceeds(rawPosition(groupPosition('financial-review', 'chair')));
    });

    it('requires the President’s appointment for Application Review members (§28.3)', async () => {
      await assertFails(rawPosition(groupPosition('application-review', 'member'), { selectionMethod: 'other-documented' }));
      await assertFails(rawPosition(groupPosition('application-review', 'member'), { selectionMethod: 'by-virtue-of-office' }));
      await assertFails(rawPosition(groupPosition('application-review', 'chair'), { selectionMethod: 'other-documented' }));
      await assertSucceeds(rawPosition(groupPosition('application-review', 'member')));
      await assertSucceeds(rawPosition(groupPosition('application-review', 'chair')));

      const rawMember = (id: string, method: string) =>
        rawCreate(as(ADMIN), ADMIN, {
          targetType: 'assignment', collectionName: C.assignments, id, groupId: 'application-review', afterStatus: 'proposed',
          data: assignmentDoc('application-review--member', PERSON_A, 'application-review', {
            selectionMethod: method, seatId: `application-review--member__${PERSON_A}`,
          }),
        });
      await assertFails(rawMember('as_armember1', 'other-documented'));
      await assertFails(rawMember('as_armember2', 'by-virtue-of-office'));
      await expect(proposeAssignment(as(ADMIN), A, proposal('application-review--member', PERSON_B, { selectionMethod: 'other-documented' })))
        .rejects.toThrow(OrganizationValidationError);
      await assertSucceeds(rawMember('as_armember3', 'appointed-by-president'));
      await assertSucceeds(currentAssignment('application-review--member', PERSON_C));
    });

    it('fixes the General Laws seat limits for Financial Review and Loss Prevention', async () => {
      await assertFails(rawPosition(groupPosition('financial-review', 'member'), { maxHolders: 2 }));
      await assertFails(rawPosition(groupPosition('financial-review', 'member'), { maxHolders: null }));
      await assertFails(rawPosition(groupPosition('loss-prevention', 'member'), { maxHolders: 3 }));
      await assertFails(rawPosition(groupPosition('activities', 'chair'), { maxHolders: 2 }));
      await assertSucceeds(rawPosition(groupPosition('financial-review', 'member')));
      await assertSucceeds(rawPosition(groupPosition('loss-prevention', 'member')));

      const first = await verifiedProposal('financial-review--member', PERSON_A);
      const second = await verifiedProposal('financial-review--member', PERSON_B);
      await activateAssignment(as(ADMIN), A, first, 2);
      await expect(activateAssignment(as(ADMIN), A, second, 2)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawActivate(second));
    });

    it('ties Trustee seats and Loss Prevention positions to the Trustee rules', async () => {
      await assertFails(rawPosition(officePosition('trustee-1'), { trusteeModel: 'one-trustee' }));
      await assertFails(rawPosition(groupPosition('loss-prevention', 'member'), { trusteeDependent: false }));
      await assertSucceeds(createPosition(as(ADMIN), A, officePosition('trustee-1')));
      await assertSucceeds(createPosition(as(ADMIN), A, officePosition('trustee')));
    });

    it('keeps lodge selection methods away from member-led initiatives', async () => {
      await assertFails(rawPosition(groupPosition('local-helpers', 'coordinator'), { selectionMethod: 'appointed-by-president' }));
      await assertFails(rawPosition(groupPosition('local-technology', 'chair'), { selectionMethod: 'member-led' }));
      await assertSucceeds(rawPosition(groupPosition('local-helpers', 'coordinator'), { selectionMethod: 'member-led' }));
      await assertSucceeds(rawPosition(groupPosition('local-technology', 'chair'), { selectionMethod: 'other-documented' }));
    });

    it('allows a documented selection only where the General Laws prescribe no method', async () => {
      for (const input of [
        groupPosition('activities', 'chair'),
        groupPosition('activities', 'member'),
        groupPosition('financial-review', 'chair'),
        groupPosition('financial-review', 'member'),
        groupPosition('local-helpers', 'coordinator', { selectionMethod: 'member-led' }),
        groupPosition('local-technology', 'chair'),
        officePosition('sergeant-at-arms'),
      ]) {
        await createPosition(as(ADMIN), A, input);
      }
      let n = 0;
      const rawProposal = (positionId: string, method: string) => {
        const position = positionId.startsWith('office--') ? null : positionId.slice(0, positionId.indexOf('--'));
        const multiple = /--(member|coordinator)$/.test(positionId);
        n += 1;
        return rawCreate(as(ADMIN), ADMIN, {
          targetType: 'assignment', collectionName: C.assignments, id: `as_method${n}`, groupId: position, afterStatus: 'proposed',
          data: assignmentDoc(positionId, PERSON_A, position, {
            selectionMethod: method, seatId: multiple ? `${positionId}__${PERSON_A}` : positionId,
          }),
        });
      };

      for (const positionId of ['activities--chair', 'financial-review--chair', 'financial-review--member', 'office--sergeant-at-arms']) {
        await assertFails(rawProposal(positionId, 'other-documented'));
      }
      await assertFails(rawProposal('activities--chair', 'elected'));
      await expect(proposeAssignment(as(ADMIN), A, proposal('activities--chair', PERSON_B, { selectionMethod: 'other-documented' })))
        .rejects.toThrow(OrganizationValidationError);

      await assertSucceeds(rawProposal('activities--chair', 'appointed-by-president'));
      await assertSucceeds(rawProposal('financial-review--member', 'appointed-by-president'));
      await assertSucceeds(rawProposal('activities--member', 'other-documented'));
      await assertSucceeds(rawProposal('local-helpers--coordinator', 'other-documented'));
      await assertSucceeds(rawProposal('local-helpers--coordinator', 'member-led'));
      await assertSucceeds(rawProposal('local-technology--chair', 'other-documented'));
    });

    it('reserves account linking for a later phase', async () => {
      await createPosition(as(ADMIN), A, groupPosition('activities', 'chair'));
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id: 'as_linked', groupId: 'activities', afterStatus: 'proposed',
        data: assignmentDoc('activities--chair', PERSON_A, 'activities', { accountUid: MEMBER }),
      }));
      const id = await proposeAssignment(as(ADMIN), A, proposal('activities--chair', PERSON_A));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status', patch: { accountUid: MEMBER },
      }));
      await assertFails(getDoc(doc(as(MEMBER), C.assignments, id)));
    });
  });

  describe('position retirement', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), A, standingGroup('activities'));
      await createPosition(as(ADMIN), A, groupPosition('activities', 'chair'));
      await createPosition(as(ADMIN), A, groupPosition('activities', 'member'));
      await createPosition(as(ADMIN), A, officePosition('sergeant-at-arms'));
    });

    const endTerm = (id: string, version = 3) =>
      releaseAssignment(as(ADMIN), A, id, version, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'term-completed' });

    it('keeps a position structure fixed', async () => {
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'position', collectionName: C.positions, id: 'activities--chair', statusKey: 'status', patch: { capacity: 'multiple' },
      }));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'position', collectionName: C.positions, id: 'activities--chair', statusKey: 'status', patch: { selectionMethod: 'other-documented' },
      }));
    });

    it('refuses to retire a single seat with a current holder', async () => {
      const id = await currentAssignment('activities--chair', PERSON_A);
      await expect(updatePosition(as(ADMIN), A, 'activities--chair', 1, { status: 'retired' }, 'correction'))
        .rejects.toThrow(OrganizationValidationError);
      await assertFails(rawRetire(as(ADMIN), ADMIN, 'activities--chair'));
      await endTerm(id);
      await assertSucceeds(updatePosition(as(ADMIN), A, 'activities--chair', 1, { status: 'retired' }, 'correction'));
    });

    it('refuses to retire a multi-member position while any member is current', async () => {
      const a = await currentAssignment('activities--member', PERSON_A);
      const b = await currentAssignment('activities--member', PERSON_B);
      expect((await read<OrganizationPositionRecord>(`${C.positions}/activities--member`)).currentHolders).toBe(2);
      await assertFails(rawRetire(as(ADMIN), ADMIN, 'activities--member'));
      await endTerm(a);
      await assertFails(rawRetire(as(ADMIN), ADMIN, 'activities--member'));
      await endTerm(b);
      await assertSucceeds(rawRetire(as(ADMIN), ADMIN, 'activities--member'));
    });

    it('refuses to retire a position with an open vacancy', async () => {
      const vacancy = await recordVacancy(as(ADMIN), A, { positionId: 'office--sergeant-at-arms', observedDate: '2026-12-01', reviewBy: null });
      const ev = await evidenceFor('vacancy', vacancy, null);
      await openVacancy(as(ADMIN), A, vacancy, 1, { evidenceId: ev, verifiedDate: '2026-12-02', reviewBy: '2027-01-15' });
      await expect(updatePosition(as(ADMIN), A, 'office--sergeant-at-arms', 1, { status: 'retired' }, 'correction'))
        .rejects.toThrow(OrganizationValidationError);
      await assertFails(rawRetire(as(ADMIN), ADMIN, 'office--sergeant-at-arms'));
      await closeVacancy(as(ADMIN), A, vacancy, 2, { status: 'withdrawn' });
      await assertSucceeds(updatePosition(as(ADMIN), A, 'office--sergeant-at-arms', 1, { status: 'retired' }, 'correction'));
    });

    it('blocks activations and vacancies on a retired position', async () => {
      const id = await verifiedProposal('activities--member', PERSON_A);
      const vacancy = await recordVacancy(as(ADMIN), A, { positionId: 'activities--chair', observedDate: '2026-12-01', reviewBy: null });
      const ev = await evidenceFor('vacancy', vacancy, 'activities');
      await updatePosition(as(ADMIN), A, 'activities--member', 1, { status: 'retired' }, 'correction');
      await updatePosition(as(ADMIN), A, 'activities--chair', 1, { status: 'retired' }, 'correction');
      await expect(activateAssignment(as(ADMIN), A, id, 2)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawActivate(id));
      await expect(openVacancy(as(ADMIN), A, vacancy, 1, { evidenceId: ev, verifiedDate: '2026-12-02', reviewBy: '2027-01-15' }))
        .rejects.toThrow(OrganizationValidationError);
    });

    it('refuses forged counter changes', async () => {
      const id = await currentAssignment('activities--member', PERSON_A);
      await assertFails(updateDoc(doc(as(ADMIN), C.positions, 'activities--member'), {
        currentHolders: 0, lastSeatChangeId: 'as_forged', lastSeatChange: 'release', updatedAt: serverTimestamp(),
      }));
      await assertFails(updateDoc(doc(as(ADMIN), C.positions, 'activities--member'), {
        currentHolders: 0, lastSeatChangeId: id, lastSeatChange: 'release', updatedAt: serverTimestamp(),
      }));
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'position', collectionName: C.positions, id: 'activities--member', statusKey: 'status', patch: { currentHolders: 0 },
      }));
    });
  });

  describe('assignments, conflicts and history', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), A, standingGroup('activities'));
      await createPosition(as(ADMIN), A, groupPosition('activities', 'chair'));
      await createPosition(as(ADMIN), A, groupPosition('activities', 'member'));
    });

    it('keeps proposals private and unable to hold a seat until verified', async () => {
      const id = await proposeAssignment(as(ADMIN), A, proposal('activities--chair', PERSON_A));
      const record = await read<OrganizationAssignmentRecord>(`${C.assignments}/${id}`);
      expect(record).toMatchObject({ status: 'proposed', publication: 'private', accountUid: null, verificationStatus: 'unverified' });
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status', patch: { publication: 'approved', approvedVersion: 2 },
      }));
      await expect(activateAssignment(as(ADMIN), A, id, 1)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawActivate(id));
    });

    it('refuses a second current holder for a single seat', async () => {
      const first = await verifiedProposal('activities--chair', PERSON_A);
      const second = await verifiedProposal('activities--chair', PERSON_B);
      await assertSucceeds(activateAssignment(as(ADMIN), A, first, 2));
      await expect(activateAssignment(as(ADMIN), A, second, 2)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawActivate(second));
    });

    it('allows several members but only one current record per person', async () => {
      const a = await verifiedProposal('activities--member', PERSON_A);
      const b = await verifiedProposal('activities--member', PERSON_B);
      const duplicate = await verifiedProposal('activities--member', PERSON_A);
      await assertSucceeds(activateAssignment(as(ADMIN), A, a, 2));
      await assertSucceeds(activateAssignment(as(ADMIN), A, b, 2));
      await expect(activateAssignment(as(ADMIN), A, duplicate, 2)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawActivate(duplicate));
    });

    it('keeps terms as history: ending releases the seat for a successor without overwriting or inferring a vacancy', async () => {
      const first = await currentAssignment('activities--chair', PERSON_A);
      await releaseAssignment(as(ADMIN), A, first, 3, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'term-completed' });
      expect((await getDocs(collection(as(ADMIN), C.vacancies))).size).toBe(0);
      const second = await verifiedProposal('activities--chair', PERSON_B, { effectiveFrom: '2027-05-01', supersedesId: first });
      await assertSucceeds(activateAssignment(as(ADMIN), A, second, 2));

      const history = await listPositionHistory(as(ADMIN), 'activities--chair');
      expect(history.items.map((row) => [row.id, row.status])).toEqual([
        [second, 'current'],
        [first, 'ended'],
      ]);
      const ended = await read<OrganizationAssignmentRecord>(`${C.assignments}/${first}`);
      expect(ended).toMatchObject({ effectiveFrom: '2026-11-05', effectiveTo: '2027-04-30', endReason: 'term-completed' });
    });

    it('treats an ended term as immutable except for its review and publication', async () => {
      const id = await currentAssignment('activities--chair', PERSON_A);
      await releaseAssignment(as(ADMIN), A, id, 3, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'resigned' });
      for (const patch of [{ holderName: 'Rewritten' }, { effectiveTo: '2027-06-30' }, { status: 'current', effectiveTo: null, endReason: null }]) {
        await assertFails(rawUpdate(as(ADMIN), ADMIN, {
          targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status', patch,
        }));
      }
      await assertSucceeds(updateAssignment(as(ADMIN), A, id, 4, { reviewBy: '2028-01-01' }, 'routine-review'));
      await assertFails(deleteDoc(doc(as(ADMIN), C.assignments, id)));
    });

    it('fixes holder and term fields once current; corrections void and supersede', async () => {
      const id = await currentAssignment('activities--chair', PERSON_A);
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id, statusKey: 'status',
        patch: { effectiveFrom: '2026-10-01', verifiedVersion: 4 },
      }));
      await assertSucceeds(releaseAssignment(as(ADMIN), A, id, 3, { status: 'voided', endReason: 'entered-in-error' }));
      expect(await read<OrganizationAssignmentRecord>(`${C.assignments}/${id}`)).toMatchObject({
        status: 'voided', verificationStatus: 'needs-review', publication: 'private',
      });
      const corrected = await verifiedProposal('activities--chair', PERSON_A, { effectiveFrom: '2026-10-01', supersedesId: id });
      await assertSucceeds(activateAssignment(as(ADMIN), A, corrected, 2));
    });

    it('keeps a persistent person reference with an administrator-only history across positions', async () => {
      const chair = await currentAssignment('activities--chair', PERSON_A);
      await releaseAssignment(as(ADMIN), A, chair, 3, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'term-completed' });
      const member = await proposeAssignment(as(ADMIN), A, proposal('activities--member', PERSON_A, { effectiveFrom: '2027-05-01' }));
      const history = await listPersonAssignments(as(ADMIN), PERSON_A);
      expect(history.items.map((row) => row.id)).toEqual([member, chair]);
      await grantGroupAccess(as(ADMIN), A, { uid: COORDINATOR, groupId: 'activities', capabilities: ALL_CAPS });
      await assertFails(listPersonAssignments(as(COORDINATOR), PERSON_A));
    });

    it('lets a coordinator propose and void in their own group but never verify, activate or end', async () => {
      await grantGroupAccess(as(ADMIN), A, { uid: COORDINATOR, groupId: 'activities', capabilities: ALL_CAPS });
      const db = as(COORDINATOR);
      const actor = { uid: COORDINATOR };
      const id = await proposeAssignment(db, actor, proposal('activities--member', PERSON_A));
      const ev = await evidenceFor('assignment', id, 'activities', { actor: COORDINATOR });
      await assertFails(verifyAssignment(db, actor, id, 1, { evidenceId: ev, verifiedDate: '2026-11-06' }));
      await assertFails(rawCreate(db, COORDINATOR, {
        targetType: 'assignment', collectionName: C.assignments, id: 'as_preverified', groupId: 'activities', afterStatus: 'proposed',
        data: assignmentDoc('activities--member', PERSON_B, 'activities', {
          seatId: `activities--member__${PERSON_B}`, verificationStatus: 'verified', verifiedDate: '2026-11-06', verifiedVersion: 1, evidenceId: ev,
        }),
      }));
      await verify(id, 1);
      await assertFails(activateAssignment(db, actor, id, 2));
      await activateAssignment(as(ADMIN), A, id, 2);
      await assertFails(releaseAssignment(db, actor, id, 3, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'resigned' }));
      const other = await proposeAssignment(db, actor, proposal('activities--member', PERSON_B));
      await assertSucceeds(voidProposedAssignment(db, actor, other, 1, 'not-confirmed'));
    });
  });

  describe('vacancies', () => {
    beforeEach(async () => {
      await enable();
      await createPosition(as(ADMIN), A, officePosition('sergeant-at-arms'));
    });

    const vacancyDoc = (overrides: Record<string, unknown> = {}) => ({
      positionId: 'office--sergeant-at-arms', groupId: null, seatId: 'office--sergeant-at-arms', status: 'recorded',
      observedDate: '2026-12-01', closedReason: null, verificationStatus: 'unverified', verifiedDate: null, verifiedVersion: null,
      reviewBy: null, evidenceId: null, ...overrides,
    });

    it('opens a vacancy only when explicitly verified with its own evidence', async () => {
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'vacancy', collectionName: C.vacancies, id: 'vc_unverified', groupId: null, afterStatus: 'open',
        data: vacancyDoc({ status: 'open', reviewBy: '2027-01-15' }),
      }));
      const recorded = await recordVacancy(as(ADMIN), A, { positionId: 'office--sergeant-at-arms', observedDate: '2026-12-01', reviewBy: null });
      expect(await getOrganizationRecord(as(ADMIN), C.seats, 'office--sergeant-at-arms')).toBeNull();
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'vacancy', collectionName: C.vacancies, id: recorded, statusKey: 'status', patch: { status: 'open', reviewBy: '2027-01-15' },
      }));
      const unrelated = await evidenceFor('settings', 'lodge', null);
      await assertFails(openVacancy(as(ADMIN), A, recorded, 1, { evidenceId: unrelated, verifiedDate: '2026-12-02', reviewBy: '2027-01-15' }));
      const ev = await evidenceFor('vacancy', recorded, null);
      await assertSucceeds(openVacancy(as(ADMIN), A, recorded, 1, { evidenceId: ev, verifiedDate: '2026-12-02', reviewBy: '2027-01-15' }));
      expect((await read<OrganizationPositionRecord>(`${C.positions}/office--sergeant-at-arms`)).openVacancies).toBe(1);
    });

    it('blocks an appointment while a verified vacancy is open, and blocks a vacancy while the seat is held', async () => {
      const vacancy = await recordVacancy(as(ADMIN), A, { positionId: 'office--sergeant-at-arms', observedDate: '2026-12-01', reviewBy: null });
      const ev = await evidenceFor('vacancy', vacancy, null);
      await openVacancy(as(ADMIN), A, vacancy, 1, { evidenceId: ev, verifiedDate: '2026-12-02', reviewBy: '2027-01-15' });
      const id = await verifiedProposal('office--sergeant-at-arms', PERSON_A);
      await expect(activateAssignment(as(ADMIN), A, id, 2)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawActivate(id));

      await closeVacancy(as(ADMIN), A, vacancy, 2, { status: 'closed', closedReason: 'filled' });
      expect(await read<Record<string, unknown>>(`${C.vacancies}/${vacancy}`)).toMatchObject({ status: 'closed', verificationStatus: 'needs-review' });
      await assertSucceeds(activateAssignment(as(ADMIN), A, id, 2));

      const later = await recordVacancy(as(ADMIN), A, { positionId: 'office--sergeant-at-arms', observedDate: '2026-12-05', reviewBy: null });
      const laterEv = await evidenceFor('vacancy', later, null, { observedDate: '2026-12-05' });
      await expect(openVacancy(as(ADMIN), A, later, 1, { evidenceId: laterEv, verifiedDate: '2026-12-05', reviewBy: '2027-01-15' }))
        .rejects.toThrow(OrganizationValidationError);
    });

    it('records vacancies only for single-holder seats', async () => {
      await createGroup(as(ADMIN), A, standingGroup('activities'));
      await createPosition(as(ADMIN), A, groupPosition('activities', 'member'));
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'vacancy', collectionName: C.vacancies, id: 'vc_multi', groupId: 'activities', afterStatus: 'recorded',
        data: vacancyDoc({ positionId: 'activities--member', groupId: 'activities', seatId: 'activities--member' }),
      }));
    });
  });

  describe('Trustee-dependent restrictions', () => {
    beforeEach(async () => {
      await enable();
      await createGroup(as(ADMIN), A, standingGroup('loss-prevention'));
      await createPosition(as(ADMIN), A, officePosition('trustee-1'));
      await createPosition(as(ADMIN), A, officePosition('trustee'));
      await createPosition(as(ADMIN), A, groupPosition('loss-prevention', 'chair'));
    });

    it('blocks every dependent assignment while the structure is unknown', async () => {
      const trustee = await verifiedProposal('office--trustee-1', PERSON_A, { selectionMethod: 'elected' });
      const chair = await verifiedProposal('loss-prevention--chair', PERSON_A, { selectionMethod: 'by-virtue-of-office' });
      await expect(activateAssignment(as(ADMIN), A, trustee, 2)).rejects.toThrow(OrganizationValidationError);
      await expect(activateAssignment(as(ADMIN), A, chair, 2)).rejects.toThrow(OrganizationValidationError);

      await setTrusteeConfiguration(as(ADMIN), A, {
        trusteeModel: 'unknown', verificationStatus: 'unverified', verifiedDate: null, reviewBy: '2027-01-01', evidenceId: null,
      }, null);
      await expect(activateAssignment(as(ADMIN), A, trustee, 2)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'settings', collectionName: C.settings, id: 'lodge', statusKey: 'trusteeModel', patch: { trusteeModel: 'three-trustees' },
      }));
    });

    it('allows only the seats that match the verified structure', async () => {
      await verifiedTrustees('three-trustees');
      const threeSeat = await verifiedProposal('office--trustee-1', PERSON_A, { selectionMethod: 'elected' });
      const oneSeat = await verifiedProposal('office--trustee', PERSON_B, { selectionMethod: 'elected' });
      const chair = await verifiedProposal('loss-prevention--chair', PERSON_A, { selectionMethod: 'by-virtue-of-office' });
      await assertSucceeds(activateAssignment(as(ADMIN), A, threeSeat, 2));
      await expect(activateAssignment(as(ADMIN), A, oneSeat, 2)).rejects.toThrow(OrganizationValidationError);
      await assertSucceeds(activateAssignment(as(ADMIN), A, chair, 2));
      const lodge = await read<LodgeSettingsRecord>('organizationSettings/lodge');
      expect(lodge.activeDependentAssignments).toBe(2);
    });

    it('refuses a structure change while dependent assignments are current', async () => {
      await verifiedTrustees('three-trustees');
      const trustee = await currentAssignment('office--trustee-1', PERSON_A, { selectionMethod: 'elected' });
      const ev = await evidenceFor('settings', 'lodge', null, { observedDate: '2026-12-10' });
      await expect(setTrusteeConfiguration(as(ADMIN), A, {
        trusteeModel: 'one-trustee', verificationStatus: 'verified', verifiedDate: '2026-12-10', reviewBy: null, evidenceId: ev,
      }, 1)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawUpdate(as(ADMIN), ADMIN, {
        targetType: 'settings', collectionName: C.settings, id: 'lodge', statusKey: 'trusteeModel',
        patch: { trusteeModel: 'one-trustee', verifiedVersion: 2 },
      }));

      await releaseAssignment(as(ADMIN), A, trustee, 3, { status: 'ended', effectiveTo: '2027-04-30', endReason: 'term-completed' });
      await assertSucceeds(setTrusteeConfiguration(as(ADMIN), A, {
        trusteeModel: 'one-trustee', verificationStatus: 'verified', verifiedDate: '2027-05-01', reviewBy: null, evidenceId: ev,
      }, 1, 'trustee-configuration', { verify: true }));
      const oneSeat = await verifiedProposal('office--trustee', PERSON_B, { selectionMethod: 'elected' });
      await assertSucceeds(activateAssignment(as(ADMIN), A, oneSeat, 2));
    });

    it('ends a Trustee-dependent term with fresh verification within the rules evaluation limits', async () => {
      await verifiedTrustees('three-trustees');
      const trustee = await currentAssignment('office--trustee-1', PERSON_A, { selectionMethod: 'elected' });
      await setAssignmentPublication(as(ADMIN), A, trustee, 3, 'approved');
      const ending = await evidenceFor('assignment', trustee, null, { observedDate: '2027-05-01' });
      await assertSucceeds(releaseAssignment(as(ADMIN), A, trustee, 4,
        { status: 'ended', effectiveTo: '2027-04-30', endReason: 'term-completed' }, 'term-change',
        { evidenceId: ending, verifiedDate: '2027-05-01' }));
      expect(await read<OrganizationAssignmentRecord>(`${C.assignments}/${trustee}`)).toMatchObject({
        status: 'ended', verificationStatus: 'verified', verifiedVersion: 5, publication: 'withdrawn', approvedVersion: null,
      });
      expect((await read<LodgeSettingsRecord>('organizationSettings/lodge')).activeDependentAssignments).toBe(0);
      expect((await read<OrganizationPositionRecord>(`${C.positions}/office--trustee-1`)).currentHolders).toBe(0);
    });

    it('requires the President’s appointment for the other Loss Prevention members under one Trustee (§40.3)', async () => {
      await createPosition(as(ADMIN), A, groupPosition('loss-prevention', 'member'));
      await verifiedTrustees('one-trustee');
      const documented = await verifiedProposal('loss-prevention--member', PERSON_A, { selectionMethod: 'other-documented' });
      const appointed = await verifiedProposal('loss-prevention--member', PERSON_B);
      await expect(activateAssignment(as(ADMIN), A, documented, 2)).rejects.toThrow(OrganizationValidationError);
      await assertFails(rawActivate(documented));
      await assertSucceeds(rawActivate(appointed));
      await assertFails(rawCreate(as(ADMIN), ADMIN, {
        targetType: 'assignment', collectionName: C.assignments, id: 'as_lpelected', groupId: 'loss-prevention', afterStatus: 'proposed',
        data: assignmentDoc('loss-prevention--member', PERSON_C, 'loss-prevention', {
          selectionMethod: 'elected', seatId: `loss-prevention--member__${PERSON_C}`, trusteeDependent: true,
        }),
      }));
    });

    it('allows a documented selection for the other Loss Prevention members under three Trustees (§40.3)', async () => {
      await createPosition(as(ADMIN), A, groupPosition('loss-prevention', 'member'));
      await verifiedTrustees('three-trustees');
      const documented = await verifiedProposal('loss-prevention--member', PERSON_A, { selectionMethod: 'other-documented' });
      const appointed = await verifiedProposal('loss-prevention--member', PERSON_B);
      await assertSucceeds(activateAssignment(as(ADMIN), A, documented, 2));
      await assertSucceeds(activateAssignment(as(ADMIN), A, appointed, 2));
      expect((await read<LodgeSettingsRecord>('organizationSettings/lodge')).activeDependentAssignments).toBe(2);
    });

    it('refuses a structure verified with evidence for something else', async () => {
      const groupEvidence = await evidenceFor('group', 'loss-prevention', 'loss-prevention');
      await assertFails(setTrusteeConfiguration(as(ADMIN), A, {
        trusteeModel: 'three-trustees', verificationStatus: 'verified', verifiedDate: '2026-11-05', reviewBy: null, evidenceId: groupEvidence,
      }, null));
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

  describe('B5a remediation: evidence idempotency and deliberate review', () => {
    beforeEach(enable);

    it('treats identical reserved-id retries as success and rejects metadata mismatch', async () => {
      const payload = {
        groupId: 'activities',
        targetType: 'group' as const,
        targetId: 'activities',
        kind: 'lodge-minutes-reference' as const,
        locator: 'B5a reserved evidence locator',
        observedDate: '2026-12-18',
        reviewBy: '2027-01-15',
        supersedesEvidenceId: null as string | null,
      };
      const id = 'ev_b5a_reserved_retry';
      await expect(recordEvidence(as(ADMIN), A, payload, id)).resolves.toBe(id);
      await expect(recordEvidence(as(ADMIN), A, payload, id)).resolves.toBe(id);
      await expect(
        recordEvidence(as(ADMIN), A, { ...payload, reviewBy: '2027-06-01' }, id),
      ).rejects.toThrow(OrganizationValidationError);
      await expect(
        recordEvidence(as(ADMIN), A, { ...payload, supersedesEvidenceId: 'ev_other' }, id),
      ).rejects.toThrow(OrganizationValidationError);
    });

    it('saves a verified standing overlay after validating a reserved evidence id', async () => {
      const evidenceId = 'ev_b5a_standing_create';
      const payload = {
        groupId: 'activities',
        targetType: 'group' as const,
        targetId: 'activities',
        kind: 'lodge-minutes-reference' as const,
        locator: 'Standing overlay minutes reference',
        observedDate: '2026-12-18',
        reviewBy: null as string | null,
        supersedesEvidenceId: null as string | null,
      };
      await recordEvidence(as(ADMIN), A, payload, evidenceId);
      await createGroup(
        as(ADMIN),
        A,
        standingGroup('activities', {
          localSummary: 'Local overlay summary',
          verificationStatus: 'verified',
          verifiedDate: '2026-12-18',
          evidenceId,
        }),
      );
      const group = await read<OrganizationGroupRecord>(`${C.groups}/activities`);
      expect(group.verificationStatus).toBe('verified');
      expect(group.evidenceId).toBe(evidenceId);
      expect(group.verifiedVersion).toBe(1);
    });

    it('ordinary material edit lowers verification; explicit re-verify stamps the new revision', async () => {
      const ev = await evidenceFor('group', 'activities', 'activities');
      await createGroup(
        as(ADMIN),
        A,
        standingGroup('activities', {
          localSummary: 'Verified overlay',
          verificationStatus: 'verified',
          verifiedDate: '2026-12-18',
          evidenceId: ev,
        }),
      );
      await updateGroup(
        as(ADMIN),
        A,
        'activities',
        1,
        {
          localSummary: 'Ordinary material change',
          verificationStatus: 'verified',
          verifiedDate: '2026-12-18',
          evidenceId: ev,
        },
        'correction',
        {},
      );
      let group = await read<OrganizationGroupRecord>(`${C.groups}/activities`);
      expect(group.verificationStatus).toBe('needs-review');
      expect(group.verifiedVersion).toBeNull();

      const ev2 = await evidenceFor('group', 'activities', 'activities', { supersedes: ev });
      await updateGroup(
        as(ADMIN),
        A,
        'activities',
        2,
        {
          localSummary: 'Explicit re-verify',
          verificationStatus: 'verified',
          verifiedDate: '2026-12-19',
          evidenceId: ev2,
        },
        'verification',
        { verify: true },
      );
      group = await read<OrganizationGroupRecord>(`${C.groups}/activities`);
      expect(group.verificationStatus).toBe('verified');
      expect(group.verifiedVersion).toBe(3);
    });

    it('Trustee settings need explicit re-verify on material edits and refuse dependent seats', async () => {
      await createGroup(as(ADMIN), A, standingGroup('loss-prevention'));
      await createPosition(as(ADMIN), A, officePosition('trustee-1'));
      await createPosition(as(ADMIN), A, officePosition('trustee-2'));
      await createPosition(as(ADMIN), A, officePosition('trustee-3'));
      await verifiedTrustees('three-trustees');
      let lodge = await read<LodgeSettingsRecord>('organizationSettings/lodge');
      expect(lodge.verificationStatus).toBe('verified');
      const originalEvidence = lodge.evidenceId!;

      await expect(
        setTrusteeConfiguration(
          as(ADMIN),
          A,
          {
            trusteeModel: 'one-trustee',
            verificationStatus: 'verified',
            verifiedDate: lodge.verifiedDate,
            reviewBy: lodge.reviewBy,
            evidenceId: originalEvidence,
          },
          lodge.version,
          'trustee-configuration',
          {},
        ),
      ).rejects.toThrow(/verified|Trustee structure/i);

      const fresh = await evidenceFor('settings', 'lodge', null);
      await setTrusteeConfiguration(
        as(ADMIN),
        A,
        {
          trusteeModel: 'one-trustee',
          verificationStatus: 'verified',
          verifiedDate: '2026-12-19',
          reviewBy: '2027-12-19',
          evidenceId: fresh,
        },
        lodge.version,
        'trustee-configuration',
        { verify: true },
      );
      lodge = await read<LodgeSettingsRecord>('organizationSettings/lodge');
      expect(lodge).toMatchObject({ verificationStatus: 'verified', trusteeModel: 'one-trustee' });

      await createPosition(as(ADMIN), A, groupPosition('loss-prevention', 'member'));
      await currentAssignment('loss-prevention--member', PERSON_A);
      lodge = await read<LodgeSettingsRecord>('organizationSettings/lodge');
      expect(lodge.activeDependentAssignments).toBeGreaterThan(0);
      await expect(
        setTrusteeConfiguration(
          as(ADMIN),
          A,
          {
            trusteeModel: 'three-trustees',
            verificationStatus: 'verified',
            verifiedDate: '2026-12-20',
            reviewBy: null,
            evidenceId: fresh,
          },
          lodge.version,
          'trustee-configuration',
          { verify: true },
        ),
      ).rejects.toThrow(OrganizationValidationError);
    });

    it('rejects stale group versions after a concurrent save', async () => {
      await createGroup(as(ADMIN), A, localGroup('local-b5a-stale', { name: 'Stale' }));
      await updateGroup(as(ADMIN), A, 'local-b5a-stale', 1, { localSummary: 'First writer' }, 'routine-review');
      await expect(
        updateGroup(as(ADMIN), A, 'local-b5a-stale', 1, { localSummary: 'Stale writer' }, 'routine-review'),
      ).rejects.toThrow(StaleOrganizationRecordError);
    });
  });
});
