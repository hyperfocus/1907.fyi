import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  startAfter,
  where,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  type Transaction,
} from 'firebase/firestore';
import { organizationPersistenceAvailable } from '../access';
import {
  assignmentProblems,
  assignmentUpdateProblems,
  changedFields,
  evidenceProblems,
  groupProblems,
  groupUpdateProblems,
  positionProblems,
  trusteeConfigurationProblems,
  trusteeModelChangeAllowed,
  trusteeRequirementMet,
  vacancyProblems,
} from '../organization/operations/lifecycle';
import {
  MAX_GRANT_DAYS,
  ORGANIZATION_COLLECTIONS as C,
  ORGANIZATION_LODGE_DOC,
  grantIdFor,
  seatIdFor,
  type AssignmentEndReason,
  type AuditReasonCode,
  type AuditTargetType,
  type GrantCapability,
  type LodgeSettingsRecord,
  type OrganizationAssignmentRecord,
  type OrganizationAuditRecord,
  type OrganizationEvidenceRecord,
  type OrganizationGrantRecord,
  type OrganizationGroupRecord,
  type OrganizationPositionRecord,
  type OrganizationSeatRecord,
  type OrganizationVacancyRecord,
  type PublicationStatus,
  type VacancyClosedReason,
} from '../organization/operations/types';
import { getFirestoreDb } from './client';
import { assertOperationalMutationsAllowed } from './write-env';

/**
 * Typed Firestore adapter for operational organization records (Phase B4). No page uses it yet;
 * B5 adds the administrative interface. Every write runs in a transaction that re-reads the record,
 * rejects a stale version, and writes the record and its `organizationAudits` entry together.
 * Functions take the Firestore instance so the emulator tests exercise the same code paths.
 */

export const ORGANIZATION_QUERY_LIMIT = 50;

export class StaleOrganizationRecordError extends Error {
  readonly code = 'organization-stale';

  constructor(message = 'This record changed since you opened it. Reload and try again.') {
    super(message);
    this.name = 'StaleOrganizationRecordError';
  }
}

export class OrganizationValidationError extends Error {
  readonly code = 'organization-invalid';

  constructor(readonly problems: string[]) {
    super(problems.join(' '));
    this.name = 'OrganizationValidationError';
  }
}

type Stored<T> = Omit<T, 'version' | 'lastAuditId' | 'createdAt' | 'updatedAt'>;
type WithId<T> = T & { id: string };

export interface OrganizationActor {
  uid: string;
}

/** The client Firestore instance, only when organization operations are switched on for this build. */
export function organizationDb(): Firestore {
  if (!organizationPersistenceAvailable()) {
    throw new Error('Organization records are not enabled in this build.');
  }
  assertOperationalMutationsAllowed('Organization');
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function newId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${random}`;
}

/** Opaque person reference for a new holder. Never derived from a name, email or membership number. */
export function newPersonRef(): string {
  return newId('p').slice(0, 34);
}

function fail(problems: string[]): void {
  if (problems.length > 0) throw new OrganizationValidationError(problems);
}

function ref(db: Firestore, collectionName: string, id: string): DocumentReference {
  return doc(db, collectionName, id);
}

function stripMeta<T extends Record<string, unknown>>(record: T): Record<string, unknown> {
  const { version: _v, lastAuditId: _a, createdAt: _c, updatedAt: _u, ...rest } = record;
  void _v;
  void _a;
  void _c;
  void _u;
  return rest;
}

function audit(input: {
  actor: OrganizationActor;
  targetType: AuditTargetType;
  targetId: string;
  groupId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  beforeVersion: number | null;
  beforeStatus: string | null;
  afterStatus: string | null;
  reasonCode: AuditReasonCode;
}): Omit<OrganizationAuditRecord, 'at'> & { at: ReturnType<typeof serverTimestamp> } {
  return {
    action: input.before === null ? 'create' : 'update',
    targetType: input.targetType,
    targetId: input.targetId,
    groupId: input.groupId,
    byUid: input.actor.uid,
    at: serverTimestamp(),
    beforeVersion: input.beforeVersion,
    afterVersion: (input.beforeVersion ?? 0) + 1,
    beforeStatus: input.beforeStatus,
    afterStatus: input.afterStatus,
    changedFields: changedFields(input.before ? stripMeta(input.before) : null, input.after),
    reasonCode: input.reasonCode,
  };
}

interface MutationSpec<T> {
  targetType: AuditTargetType;
  collectionName: string;
  id: string;
  groupIdOf: (record: Stored<T>) => string | null;
  statusOf: (record: Stored<T>) => string | null;
  reasonCode: AuditReasonCode;
}

function writeCreate<T>(
  tx: Transaction,
  db: Firestore,
  actor: OrganizationActor,
  spec: MutationSpec<T>,
  record: Stored<T>,
  options: { withUpdatedAt?: boolean } = {},
): string {
  const auditId = newId('oa');
  const data = record as Record<string, unknown>;
  tx.set(
    ref(db, C.audits, auditId),
    audit({
      actor,
      targetType: spec.targetType,
      targetId: spec.id,
      groupId: spec.groupIdOf(record),
      before: null,
      after: data,
      beforeVersion: null,
      beforeStatus: null,
      afterStatus: spec.statusOf(record),
      reasonCode: spec.reasonCode,
    }),
  );
  const now = serverTimestamp();
  tx.set(ref(db, spec.collectionName, spec.id), {
    ...data,
    version: 1,
    lastAuditId: auditId,
    createdAt: now,
    ...(options.withUpdatedAt === false ? {} : { updatedAt: now }),
  });
  return auditId;
}

function writeUpdate<T>(
  tx: Transaction,
  db: Firestore,
  actor: OrganizationActor,
  spec: MutationSpec<T>,
  before: T & { version: number },
  after: Stored<T>,
): string {
  const auditId = newId('oa');
  const beforeStored = before as unknown as Stored<T>;
  tx.set(
    ref(db, C.audits, auditId),
    audit({
      actor,
      targetType: spec.targetType,
      targetId: spec.id,
      groupId: spec.groupIdOf(beforeStored),
      before: before as unknown as Record<string, unknown>,
      after: after as Record<string, unknown>,
      beforeVersion: before.version,
      beforeStatus: spec.statusOf(beforeStored),
      afterStatus: spec.statusOf(after),
      reasonCode: spec.reasonCode,
    }),
  );
  tx.update(ref(db, spec.collectionName, spec.id), {
    ...(after as Record<string, unknown>),
    version: before.version + 1,
    lastAuditId: auditId,
    updatedAt: serverTimestamp(),
  });
  return auditId;
}

async function readInTx<T>(tx: Transaction, db: Firestore, collectionName: string, id: string): Promise<T | null> {
  const snap = await tx.get(ref(db, collectionName, id));
  return snap.exists() ? (snap.data() as T) : null;
}

function requireVersion(record: { version: number } | null, expectedVersion: number): void {
  if (!record || record.version !== expectedVersion) throw new StaleOrganizationRecordError();
}

// ---------------------------------------------------------------------------------------------
// Lodge settings

export async function setTrusteeConfiguration(
  db: Firestore,
  actor: OrganizationActor,
  input: Pick<LodgeSettingsRecord, 'trusteeModel' | 'verificationStatus' | 'verifiedDate' | 'reviewBy' | 'evidenceIds'>,
  expectedVersion: number | null,
  reasonCode: AuditReasonCode = 'trustee-configuration',
): Promise<void> {
  fail(trusteeConfigurationProblems(input));
  const spec: MutationSpec<LodgeSettingsRecord> = {
    targetType: 'settings',
    collectionName: C.settings,
    id: ORGANIZATION_LODGE_DOC,
    groupIdOf: () => null,
    statusOf: (record) => record.trusteeModel,
    reasonCode,
  };
  await runTransaction(db, async (tx) => {
    const current = await readInTx<LodgeSettingsRecord>(tx, db, C.settings, ORGANIZATION_LODGE_DOC);
    if (expectedVersion === null) {
      if (current) throw new StaleOrganizationRecordError();
      writeCreate(tx, db, actor, spec, {
        ...input,
        activeDependentAssignments: 0,
        lastDependentAssignmentId: null,
        lastDependentAction: null,
      });
      return;
    }
    requireVersion(current, expectedVersion);
    if (!trusteeModelChangeAllowed(current, input.trusteeModel)) {
      throw new OrganizationValidationError([
        'End or void the current Trustee-dependent assignments before changing the Trustee structure.',
      ]);
    }
    const { activeDependentAssignments, lastDependentAssignmentId, lastDependentAction } = current!;
    writeUpdate(tx, db, actor, spec, current!, {
      ...input,
      activeDependentAssignments,
      lastDependentAssignmentId,
      lastDependentAction,
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Groups and positions

const groupSpec = (id: string, reasonCode: AuditReasonCode): MutationSpec<OrganizationGroupRecord> => ({
  targetType: 'group',
  collectionName: C.groups,
  id,
  groupIdOf: () => id,
  statusOf: (record) => record.recognition,
  reasonCode,
});

export async function createGroup(
  db: Firestore,
  actor: OrganizationActor,
  record: Stored<OrganizationGroupRecord>,
  reasonCode: AuditReasonCode = 'initial-record',
): Promise<void> {
  fail(groupProblems(record as OrganizationGroupRecord, record.groupId));
  await runTransaction(db, async (tx) => {
    if (await readInTx(tx, db, C.groups, record.groupId)) {
      throw new OrganizationValidationError(['That group already exists.']);
    }
    writeCreate(tx, db, actor, groupSpec(record.groupId, reasonCode), record);
  });
}

export async function updateGroup(
  db: Firestore,
  actor: OrganizationActor,
  groupId: string,
  expectedVersion: number,
  patch: Partial<Stored<OrganizationGroupRecord>>,
  reasonCode: AuditReasonCode,
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationGroupRecord>(tx, db, C.groups, groupId);
    requireVersion(current, expectedVersion);
    const next = { ...(stripMeta(current as never) as Stored<OrganizationGroupRecord>), ...patch };
    fail(groupUpdateProblems(current!, next as OrganizationGroupRecord));
    writeUpdate(tx, db, actor, groupSpec(groupId, reasonCode), current!, next);
  });
}

const positionSpec = (
  id: string,
  groupId: string | null,
  reasonCode: AuditReasonCode,
): MutationSpec<OrganizationPositionRecord> => ({
  targetType: 'position',
  collectionName: C.positions,
  id,
  groupIdOf: () => groupId,
  statusOf: (record) => record.status,
  reasonCode,
});

export async function createPosition(
  db: Firestore,
  actor: OrganizationActor,
  record: Stored<OrganizationPositionRecord>,
  reasonCode: AuditReasonCode = 'initial-record',
): Promise<void> {
  fail(positionProblems(record as OrganizationPositionRecord, record.positionId));
  await runTransaction(db, async (tx) => {
    if (await readInTx(tx, db, C.positions, record.positionId)) {
      throw new OrganizationValidationError(['That position already exists.']);
    }
    writeCreate(tx, db, actor, positionSpec(record.positionId, record.groupId, reasonCode), record);
  });
}

export async function updatePosition(
  db: Firestore,
  actor: OrganizationActor,
  positionId: string,
  expectedVersion: number,
  patch: Partial<Pick<OrganizationPositionRecord, 'selectionMethod' | 'termRule' | 'status' | 'reviewBy'>>,
  reasonCode: AuditReasonCode,
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationPositionRecord>(tx, db, C.positions, positionId);
    requireVersion(current, expectedVersion);
    if (current!.status === 'retired' && patch.status === 'active') {
      throw new OrganizationValidationError(['A retired position stays retired. Create a new one.']);
    }
    if (patch.status === 'retired' && current!.capacity === 'single') {
      const seat = await readInTx<OrganizationSeatRecord>(tx, db, C.seats, positionId);
      if (seat?.currentAssignmentId) {
        throw new OrganizationValidationError(['End the current assignment before retiring this position.']);
      }
    }
    const next = { ...(stripMeta(current as never) as Stored<OrganizationPositionRecord>), ...patch };
    fail(positionProblems(next as OrganizationPositionRecord, positionId));
    writeUpdate(tx, db, actor, positionSpec(positionId, current!.groupId, reasonCode), current!, next);
  });
}

// ---------------------------------------------------------------------------------------------
// Evidence

export async function recordEvidence(
  db: Firestore,
  actor: OrganizationActor,
  record: Stored<OrganizationEvidenceRecord>,
): Promise<string> {
  fail(evidenceProblems(record as OrganizationEvidenceRecord));
  const id = newId('ev');
  await runTransaction(db, async (tx) => {
    writeCreate(
      tx,
      db,
      actor,
      {
        targetType: 'evidence',
        collectionName: C.evidence,
        id,
        groupIdOf: () => record.groupId,
        statusOf: () => null,
        reasonCode: 'initial-record',
      },
      record,
      { withUpdatedAt: false },
    );
  });
  return id;
}

// ---------------------------------------------------------------------------------------------
// Assignments

const assignmentSpec = (
  id: string,
  groupId: string | null,
  reasonCode: AuditReasonCode,
): MutationSpec<OrganizationAssignmentRecord> => ({
  targetType: 'assignment',
  collectionName: C.assignments,
  id,
  groupIdOf: () => groupId,
  statusOf: (record) => record.status,
  reasonCode,
});

export type ProposedAssignmentInput = Pick<
  OrganizationAssignmentRecord,
  | 'positionId'
  | 'personRef'
  | 'holderName'
  | 'selectionMethod'
  | 'decisionDate'
  | 'effectiveFrom'
  | 'expectedEndDate'
  | 'verificationStatus'
  | 'verifiedDate'
  | 'reviewBy'
  | 'evidenceIds'
  | 'supersedesId'
>;

/** Record a proposed assignment. It is private, unpublished and does not hold the seat. */
export async function proposeAssignment(
  db: Firestore,
  actor: OrganizationActor,
  input: ProposedAssignmentInput,
  reasonCode: AuditReasonCode = 'initial-record',
): Promise<string> {
  const id = newId('as');
  await runTransaction(db, async (tx) => {
    const position = await readInTx<OrganizationPositionRecord>(tx, db, C.positions, input.positionId);
    if (!position || position.status !== 'active') {
      throw new OrganizationValidationError(['Choose an active position.']);
    }
    const record: Stored<OrganizationAssignmentRecord> = {
      ...input,
      groupId: position.groupId,
      seatId: seatIdFor(position.positionId, position.capacity, input.personRef),
      accountUid: null,
      trusteeDependent: position.trusteeDependent,
      effectiveTo: null,
      status: 'proposed',
      endReason: null,
      publication: 'private',
    };
    fail(assignmentProblems(record as OrganizationAssignmentRecord, position));
    writeCreate(tx, db, actor, assignmentSpec(id, position.groupId, reasonCode), record);
  });
  return id;
}

export async function updateAssignment(
  db: Firestore,
  actor: OrganizationActor,
  assignmentId: string,
  expectedVersion: number,
  patch: Partial<
    Pick<
      OrganizationAssignmentRecord,
      | 'holderName'
      | 'selectionMethod'
      | 'decisionDate'
      | 'effectiveFrom'
      | 'expectedEndDate'
      | 'verificationStatus'
      | 'verifiedDate'
      | 'reviewBy'
      | 'evidenceIds'
      | 'accountUid'
      | 'publication'
    >
  >,
  reasonCode: AuditReasonCode,
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationAssignmentRecord>(tx, db, C.assignments, assignmentId);
    requireVersion(current, expectedVersion);
    const next = { ...(stripMeta(current as never) as Stored<OrganizationAssignmentRecord>), ...patch };
    fail(assignmentUpdateProblems(current!, next as OrganizationAssignmentRecord));
    if (next.verificationStatus === 'verified' && next.accountUid && next.accountUid === actor.uid) {
      throw new OrganizationValidationError(['Someone else must verify an assignment linked to your account.']);
    }
    writeUpdate(tx, db, actor, assignmentSpec(assignmentId, current!.groupId, reasonCode), current!, next);
  });
}

/**
 * Make a verified proposed assignment current. Takes the seat lock, and for Trustee-dependent
 * positions moves the lodge counter, all in one transaction. Fails on a held seat, an open vacancy,
 * or an unknown or mismatched Trustee structure.
 */
export async function activateAssignment(
  db: Firestore,
  actor: OrganizationActor,
  assignmentId: string,
  expectedVersion: number,
  reasonCode: AuditReasonCode = 'lodge-decision',
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationAssignmentRecord>(tx, db, C.assignments, assignmentId);
    requireVersion(current, expectedVersion);
    const assignment = current!;
    const position = await readInTx<OrganizationPositionRecord>(tx, db, C.positions, assignment.positionId);
    const seat = await readInTx<OrganizationSeatRecord>(tx, db, C.seats, assignment.seatId);
    const lodge = assignment.trusteeDependent
      ? await readInTx<LodgeSettingsRecord>(tx, db, C.settings, ORGANIZATION_LODGE_DOC)
      : null;

    if (!position || position.status !== 'active') throw new OrganizationValidationError(['The position is not active.']);
    if (seat?.currentAssignmentId) {
      throw new OrganizationValidationError(['Another assignment holds this seat. End it first.']);
    }
    if (seat?.openVacancyId) {
      throw new OrganizationValidationError(['Close the open vacancy for this seat in the same decision first.']);
    }
    if (!trusteeRequirementMet(position, lodge)) {
      throw new OrganizationValidationError([
        'This seat depends on the Trustee structure. Record a verified structure that matches it first.',
      ]);
    }
    const next = { ...(stripMeta(assignment as never) as Stored<OrganizationAssignmentRecord>), status: 'current' as const };
    fail(assignmentUpdateProblems(assignment, next as OrganizationAssignmentRecord));
    fail(assignmentProblems(next as OrganizationAssignmentRecord, position));
    if (next.accountUid && next.accountUid === actor.uid) {
      throw new OrganizationValidationError(['Someone else must verify an assignment linked to your account.']);
    }

    writeUpdate(tx, db, actor, assignmentSpec(assignmentId, assignment.groupId, reasonCode), assignment, next);
    tx.set(ref(db, C.seats, assignment.seatId), {
      positionId: assignment.positionId,
      personRef: position.capacity === 'single' ? null : assignment.personRef,
      currentAssignmentId: assignmentId,
      openVacancyId: null,
      updatedAt: serverTimestamp(),
    } satisfies Omit<OrganizationSeatRecord, 'updatedAt'> & { updatedAt: unknown });
    if (assignment.trusteeDependent && lodge) {
      tx.update(ref(db, C.settings, ORGANIZATION_LODGE_DOC), {
        activeDependentAssignments: lodge.activeDependentAssignments + 1,
        lastDependentAssignmentId: assignmentId,
        lastDependentAction: 'activate',
        updatedAt: serverTimestamp(),
      });
    }
  });
}

/** End a current term (`status: ended`) or void a record entered in error. Releases the seat. */
export async function releaseAssignment(
  db: Firestore,
  actor: OrganizationActor,
  assignmentId: string,
  expectedVersion: number,
  outcome:
    | { status: 'ended'; effectiveTo: string; endReason: Exclude<AssignmentEndReason, 'entered-in-error' | 'not-confirmed'> }
    | { status: 'voided'; endReason: 'entered-in-error' },
  reasonCode: AuditReasonCode = 'term-change',
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationAssignmentRecord>(tx, db, C.assignments, assignmentId);
    requireVersion(current, expectedVersion);
    const assignment = current!;
    if (assignment.status !== 'current') {
      throw new OrganizationValidationError(['Only a current assignment can be ended.']);
    }
    const seat = await readInTx<OrganizationSeatRecord>(tx, db, C.seats, assignment.seatId);
    const lodge = assignment.trusteeDependent
      ? await readInTx<LodgeSettingsRecord>(tx, db, C.settings, ORGANIZATION_LODGE_DOC)
      : null;
    if (seat?.currentAssignmentId !== assignmentId) throw new StaleOrganizationRecordError();

    const next: Stored<OrganizationAssignmentRecord> = {
      ...(stripMeta(assignment as never) as Stored<OrganizationAssignmentRecord>),
      status: outcome.status,
      endReason: outcome.endReason,
      effectiveTo: outcome.status === 'ended' ? outcome.effectiveTo : null,
      publication: outcome.status === 'voided' ? 'private' : assignment.publication,
    };
    fail(assignmentUpdateProblems(assignment, next as OrganizationAssignmentRecord));

    writeUpdate(tx, db, actor, assignmentSpec(assignmentId, assignment.groupId, reasonCode), assignment, next);
    tx.update(ref(db, C.seats, assignment.seatId), { currentAssignmentId: null, updatedAt: serverTimestamp() });
    if (assignment.trusteeDependent && lodge) {
      tx.update(ref(db, C.settings, ORGANIZATION_LODGE_DOC), {
        activeDependentAssignments: lodge.activeDependentAssignments - 1,
        lastDependentAssignmentId: assignmentId,
        lastDependentAction: 'release',
        updatedAt: serverTimestamp(),
      });
    }
  });
}

/** Void a proposal that was never confirmed or was entered in error. It never held the seat. */
export async function voidProposedAssignment(
  db: Firestore,
  actor: OrganizationActor,
  assignmentId: string,
  expectedVersion: number,
  endReason: 'entered-in-error' | 'not-confirmed',
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationAssignmentRecord>(tx, db, C.assignments, assignmentId);
    requireVersion(current, expectedVersion);
    if (current!.status !== 'proposed') {
      throw new OrganizationValidationError(['Only a proposed assignment can be voided this way.']);
    }
    const next = {
      ...(stripMeta(current as never) as Stored<OrganizationAssignmentRecord>),
      status: 'voided' as const,
      endReason,
    };
    writeUpdate(tx, db, actor, assignmentSpec(assignmentId, current!.groupId, 'correction'), current!, next);
  });
}

export async function setAssignmentPublication(
  db: Firestore,
  actor: OrganizationActor,
  assignmentId: string,
  expectedVersion: number,
  publication: PublicationStatus,
): Promise<void> {
  await updateAssignment(db, actor, assignmentId, expectedVersion, { publication }, 'publication-review');
}

// ---------------------------------------------------------------------------------------------
// Vacancies

const vacancySpec = (id: string, groupId: string | null, reasonCode: AuditReasonCode): MutationSpec<OrganizationVacancyRecord> => ({
  targetType: 'vacancy',
  collectionName: C.vacancies,
  id,
  groupIdOf: () => groupId,
  statusOf: (record) => record.status,
  reasonCode,
});

export type VacancyInput = Pick<
  OrganizationVacancyRecord,
  'positionId' | 'observedDate' | 'verificationStatus' | 'verifiedDate' | 'reviewBy' | 'evidenceIds'
>;

/**
 * Record a vacancy that someone explicitly verified. `open: true` also locks the seat as vacant,
 * which fails while anyone holds it. Vacancies are never inferred and are never public.
 */
export async function recordVacancy(
  db: Firestore,
  actor: OrganizationActor,
  input: VacancyInput,
  options: { open: boolean },
): Promise<string> {
  const id = newId('vc');
  await runTransaction(db, async (tx) => {
    const position = await readInTx<OrganizationPositionRecord>(tx, db, C.positions, input.positionId);
    if (!position || position.status !== 'active') throw new OrganizationValidationError(['Choose an active position.']);
    const seat = options.open ? await readInTx<OrganizationSeatRecord>(tx, db, C.seats, position.positionId) : null;
    const record: Stored<OrganizationVacancyRecord> = {
      ...input,
      groupId: position.groupId,
      seatId: position.positionId,
      status: options.open ? 'open' : 'recorded',
      closedReason: null,
    };
    fail(vacancyProblems(record as OrganizationVacancyRecord, position));
    if (options.open && (seat?.currentAssignmentId || seat?.openVacancyId)) {
      throw new OrganizationValidationError(['This seat is held or already has an open vacancy.']);
    }
    writeCreate(tx, db, actor, vacancySpec(id, position.groupId, 'lodge-decision'), record);
    if (options.open) {
      tx.set(ref(db, C.seats, position.positionId), {
        positionId: position.positionId,
        personRef: null,
        currentAssignmentId: null,
        openVacancyId: id,
        updatedAt: serverTimestamp(),
      });
    }
  });
  return id;
}

export async function closeVacancy(
  db: Firestore,
  actor: OrganizationActor,
  vacancyId: string,
  expectedVersion: number,
  outcome: { status: 'closed'; closedReason: VacancyClosedReason } | { status: 'withdrawn' },
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationVacancyRecord>(tx, db, C.vacancies, vacancyId);
    requireVersion(current, expectedVersion);
    const vacancy = current!;
    if (vacancy.status !== 'open' && !(vacancy.status === 'recorded' && outcome.status === 'withdrawn')) {
      throw new OrganizationValidationError(['Only an open vacancy can be closed.']);
    }
    const next: Stored<OrganizationVacancyRecord> = {
      ...(stripMeta(vacancy as never) as Stored<OrganizationVacancyRecord>),
      status: outcome.status,
      closedReason: outcome.status === 'closed' ? outcome.closedReason : null,
    };
    writeUpdate(tx, db, actor, vacancySpec(vacancyId, vacancy.groupId, 'lodge-decision'), vacancy, next);
    if (vacancy.status === 'open') {
      tx.update(ref(db, C.seats, vacancy.seatId), { openVacancyId: null, updatedAt: serverTimestamp() });
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Grants

const grantSpec = (id: string, groupId: string): MutationSpec<OrganizationGrantRecord> => ({
  targetType: 'grant',
  collectionName: C.grants,
  id,
  groupIdOf: () => groupId,
  statusOf: (record) => record.status,
  reasonCode: 'access-change',
});

function grantExpiry(days: number): Timestamp {
  if (!Number.isInteger(days) || days < 1 || days > MAX_GRANT_DAYS) {
    throw new OrganizationValidationError([`A grant lasts between 1 and ${MAX_GRANT_DAYS} days.`]);
  }
  return Timestamp.fromMillis(Date.now() + days * 86_400_000);
}

/**
 * Give another non-administrator account scoped access to one group. This never changes the
 * account's site role and confers no lodge authority.
 */
export async function grantGroupAccess(
  db: Firestore,
  actor: OrganizationActor,
  input: { uid: string; groupId: string; capabilities: GrantCapability[]; days: number },
): Promise<string> {
  if (input.uid === actor.uid) throw new OrganizationValidationError(['You cannot grant access to yourself.']);
  const id = grantIdFor(input.uid, input.groupId);
  const expiresAt = grantExpiry(input.days);
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationGrantRecord>(tx, db, C.grants, id);
    const record: Stored<OrganizationGrantRecord> = {
      uid: input.uid,
      groupId: input.groupId,
      capabilities: [...new Set(input.capabilities)],
      status: 'active',
      expiresAt,
      revokedAt: null,
    };
    if (current) writeUpdate(tx, db, actor, grantSpec(id, input.groupId), current, record);
    else writeCreate(tx, db, actor, grantSpec(id, input.groupId), record);
  });
  return id;
}

export async function revokeGroupAccess(
  db: Firestore,
  actor: OrganizationActor,
  grantId: string,
  expectedVersion: number,
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationGrantRecord>(tx, db, C.grants, grantId);
    requireVersion(current, expectedVersion);
    if (current!.status !== 'active') throw new OrganizationValidationError(['That grant is already revoked.']);
    writeUpdate(tx, db, actor, grantSpec(grantId, current!.groupId), current!, {
      ...(stripMeta(current as never) as Stored<OrganizationGrantRecord>),
      status: 'revoked',
      revokedAt: serverTimestamp(),
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Reads. Bounded queries only; a grant holder must filter by their own group.

export type OrganizationPage<T> = {
  items: WithId<T>[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
};

async function page<T>(
  db: Firestore,
  collectionName: string,
  constraints: QueryConstraint[],
  pageSize: number,
  cursor: QueryDocumentSnapshot<DocumentData> | null,
): Promise<OrganizationPage<T>> {
  const all = [...constraints, limit(pageSize), ...(cursor ? [startAfter(cursor)] : [])];
  const snap = await getDocs(query(collection(db, collectionName), ...all));
  return {
    items: snap.docs.map((row) => ({ id: row.id, ...(row.data() as T) })),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

export async function getOrganizationRecord<T>(db: Firestore, collectionName: string, id: string): Promise<WithId<T> | null> {
  const snap = await getDoc(ref(db, collectionName, id));
  return snap.exists() ? { id: snap.id, ...(snap.data() as T) } : null;
}

export function listGroupAssignments(
  db: Firestore,
  groupId: string,
  status: OrganizationAssignmentRecord['status'],
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = ORGANIZATION_QUERY_LIMIT,
): Promise<OrganizationPage<OrganizationAssignmentRecord>> {
  return page(
    db,
    C.assignments,
    [where('groupId', '==', groupId), where('status', '==', status), orderBy('effectiveFrom', 'desc')],
    pageSize,
    cursor,
  );
}

/** Every term recorded for one seat or position, newest first. Includes ended and voided records. */
export function listPositionHistory(
  db: Firestore,
  positionId: string,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = ORGANIZATION_QUERY_LIMIT,
): Promise<OrganizationPage<OrganizationAssignmentRecord>> {
  return page(db, C.assignments, [where('positionId', '==', positionId), orderBy('effectiveFrom', 'desc')], pageSize, cursor);
}

export function listGroupAudits(
  db: Firestore,
  groupId: string,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = ORGANIZATION_QUERY_LIMIT,
): Promise<OrganizationPage<OrganizationAuditRecord>> {
  return page(db, C.audits, [where('groupId', '==', groupId), orderBy('at', 'desc')], pageSize, cursor);
}

export function listTargetAudits(
  db: Firestore,
  targetType: AuditTargetType,
  targetId: string,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = ORGANIZATION_QUERY_LIMIT,
): Promise<OrganizationPage<OrganizationAuditRecord>> {
  return page(
    db,
    C.audits,
    [where('targetType', '==', targetType), where('targetId', '==', targetId), orderBy('at', 'desc')],
    pageSize,
    cursor,
  );
}

export function listOwnGrants(db: Firestore, uid: string): Promise<OrganizationPage<OrganizationGrantRecord>> {
  return page(db, C.grants, [where('uid', '==', uid), where('status', '==', 'active')], ORGANIZATION_QUERY_LIMIT, null);
}
