import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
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
import { firebaseConfigured, organizationPersistenceAvailable } from '../access';
import {
  applyReviewStamps,
  assignmentProblems,
  assignmentPublicationFields,
  assignmentUpdateProblems,
  assignmentVerificationFields,
  changedFields,
  evidenceProblems,
  groupProblems,
  groupPublicationFields,
  groupUpdateProblems,
  groupVerificationFields,
  lodgeVerificationFields,
  positionProblems,
  positionRetirementProblems,
  trusteeConfigurationProblems,
  trusteeModelChangeAllowed,
  lossPreventionSelectionMet,
  trusteeRequirementMet,
  vacancyProblems,
  vacancyVerificationFields,
  type ReviewIntent,
} from '../organization/operations/lifecycle';
import {
  lodgeDateBounds,
  publicGroupCurrent,
  publicGroupFor,
  publicGroupMatches,
  type PublicGroupFields,
} from '../organization/operations/interest';
import { grantCapabilityProblems } from '../organization/operations/permissions';
import {
  coordinatorReviewLapsed,
  planCoordinatorGrant,
  planCoordinatorRemoval,
  type StandaloneCapability,
} from '../organization/operations/admin-access';
import {
  COORDINATOR_REVIEW_CAPABILITY,
  DEFAULT_GRANT_DAYS,
  MAX_GRANT_DAYS,
  ORGANIZATION_COLLECTIONS as C,
  ORGANIZATION_CONTROL_DOC,
  ORGANIZATION_LODGE_DOC,
  grantIdFor,
  isGroupId,
  seatIdFor,
  type AssignmentEndReason,
  type AuditReasonCode,
  type AuditTargetType,
  type EvidenceTargetType,
  type GrantCapability,
  type GroupClassification,
  type LodgeSettingsRecord,
  type OperatingStatus,
  type OrganizationAssignmentRecord,
  type OrganizationAuditRecord,
  type OrganizationEvidenceRecord,
  type OrganizationGrantRecord,
  type OrganizationGroupRecord,
  type OrganizationPositionRecord,
  type OrganizationPublicGroupRecord,
  type OrganizationSeatRecord,
  type OrganizationVacancyRecord,
  type PublicationStatus,
  type SeatChange,
  type VacancyClosedReason,
} from '../organization/operations/types';
import { getFirestoreDb } from './client';
import { assertOperationalMutationsAllowed } from './write-env';

/**
 * Typed Firestore adapter for operational organization records (Phases B4–B5a). Every write runs in
 * a transaction that re-reads the record, rejects a stale version, and writes the record and its
 * `organizationAudits` entry together. Functions take the Firestore instance so the emulator tests
 * exercise the same code paths. List helpers are bounded and grant-safe; they never download whole
 * collections for client-side filtering of unauthorized rows.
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

/** The evidence a verification cites. The evidence record must name the record it supports. */
export interface VerificationInput {
  evidenceId: string;
  verifiedDate: string;
}

/** Client Firestore when Firebase is configured. Used for administrator reads and grant discovery. */
export function organizationClientDb(): Firestore {
  if (!firebaseConfigured()) {
    throw new Error('Firestore is not configured in this build.');
  }
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

/**
 * Client Firestore for organization mutations. Requires `PUBLIC_ORGANIZATION_OPERATIONS=true` and
 * refuses Hosting preview domains. Rules still require `organizationSettings/control.enabled`.
 */
export function organizationDb(): Firestore {
  if (!organizationPersistenceAvailable()) {
    throw new Error('Organization records are not enabled in this build.');
  }
  assertOperationalMutationsAllowed('Organization');
  return organizationClientDb();
}

export function isStaleOrganizationRecordError(error: unknown): boolean {
  return error instanceof StaleOrganizationRecordError ||
    Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'organization-stale');
}

/** A new record id. Callers may reserve one to record evidence before the record exists. */
export function newOrganizationId(prefix: 'as' | 'vc' | 'ev' | 'oa'): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${random}`;
}

/**
 * Opaque person reference for a new holder. Never derived from a name, email or membership number.
 * Reuse the same reference for the same person across terms; a later private picker reads it from
 * `listPersonAssignments`.
 */
export function newPersonRef(): string {
  return newOrganizationId('as').replace(/^as_/, 'p_').slice(0, 34);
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

/**
 * Caller-reserved identity for one write attempt. The audit id lands in the target's `lastAuditId`
 * in the same transaction, and rules refuse to create an audit id twice, so a later read that finds
 * this id on the target proves that this attempt committed.
 */
export interface WriteAttemptOptions {
  auditId?: string;
}

const AUDIT_ID_PATTERN = /^oa_[A-Za-z0-9]{8,40}$/;

function attemptAuditId(options: WriteAttemptOptions): string {
  if (options.auditId === undefined) return newOrganizationId('oa');
  if (!AUDIT_ID_PATTERN.test(options.auditId)) throw new OrganizationValidationError(['The write attempt id is malformed.']);
  return options.auditId;
}

function writeCreate<T>(
  tx: Transaction,
  db: Firestore,
  actor: OrganizationActor,
  spec: MutationSpec<T>,
  record: Stored<T>,
  options: { withUpdatedAt?: boolean; auditId?: string } = {},
): string {
  const auditId = options.auditId ?? newOrganizationId('oa');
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
  auditId: string = newOrganizationId('oa'),
): string {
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

function merged<T>(current: T, patch: Partial<Stored<T>>): Stored<T> {
  return { ...(stripMeta(current as never) as Stored<T>), ...patch };
}

/** Moves the position's holder or vacancy counter in the same transaction as the seat change. */
function moveSeatCounter(
  tx: Transaction,
  db: Firestore,
  position: OrganizationPositionRecord,
  changeId: string,
  change: SeatChange,
): void {
  tx.update(ref(db, C.positions, position.positionId), {
    currentHolders: position.currentHolders + (change === 'activate' ? 1 : change === 'release' ? -1 : 0),
    openVacancies: position.openVacancies + (change === 'open-vacancy' ? 1 : change === 'close-vacancy' ? -1 : 0),
    lastSeatChangeId: changeId,
    lastSeatChange: change,
    updatedAt: serverTimestamp(),
  });
}

// ---------------------------------------------------------------------------------------------
// Lodge settings

/**
 * Record the Trustee structure. A known structure needs a verification that cites evidence whose
 * target is `lodge`; recording it is an explicit verification by the acting administrator.
 */
export async function setTrusteeConfiguration(
  db: Firestore,
  actor: OrganizationActor,
  input: Pick<LodgeSettingsRecord, 'trusteeModel' | 'verificationStatus' | 'verifiedDate' | 'reviewBy' | 'evidenceId'>,
  expectedVersion: number | null,
  reasonCode: AuditReasonCode = 'trustee-configuration',
  intent: ReviewIntent = {},
  attempt: WriteAttemptOptions = {},
): Promise<void> {
  const auditId = attemptAuditId(attempt);
  const spec: MutationSpec<LodgeSettingsRecord> = {
    targetType: 'settings',
    collectionName: C.settings,
    id: ORGANIZATION_LODGE_DOC,
    groupIdOf: () => null,
    statusOf: (record) => record.trusteeModel,
    reasonCode,
  };
  // First create may stamp verification when saved as verified. Updates need explicit intent.verify
  // so an ordinary material edit does not silently re-stamp the new revision.
  const reviewIntent: ReviewIntent = {
    verify:
      intent.verify === true ||
      (expectedVersion === null && input.verificationStatus === 'verified'),
  };
  await runTransaction(db, async (tx) => {
    const current = await readInTx<LodgeSettingsRecord>(tx, db, C.settings, ORGANIZATION_LODGE_DOC);
    if (expectedVersion === null) {
      if (current) throw new StaleOrganizationRecordError();
      const record = applyReviewStamps(
        null,
        { ...input, verifiedVersion: null, activeDependentAssignments: 0, lastDependentAssignmentId: null, lastDependentAction: null },
        { verification: lodgeVerificationFields },
        reviewIntent,
      );
      fail(trusteeConfigurationProblems(record));
      writeCreate(tx, db, actor, spec, record, { auditId });
      return;
    }
    requireVersion(current, expectedVersion);
    if (!trusteeModelChangeAllowed(current, input.trusteeModel)) {
      throw new OrganizationValidationError([
        'End or void the current Trustee-dependent assignments before changing the Trustee structure.',
      ]);
    }
    const next = applyReviewStamps(current!, merged(current!, input), { verification: lodgeVerificationFields }, reviewIntent);
    fail(trusteeConfigurationProblems(next));
    writeUpdate(tx, db, actor, spec, current!, next, auditId);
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

const groupFields = { verification: groupVerificationFields, publication: groupPublicationFields };

export type GroupInput = Omit<Stored<OrganizationGroupRecord>, 'verifiedVersion' | 'approvedVersion'>;

export async function createGroup(
  db: Firestore,
  actor: OrganizationActor,
  input: GroupInput,
  reasonCode: AuditReasonCode = 'initial-record',
  attempt: WriteAttemptOptions = {},
): Promise<void> {
  const auditId = attemptAuditId(attempt);
  const record = applyReviewStamps(null, { ...input, verifiedVersion: null, approvedVersion: null }, groupFields);
  fail(groupProblems(record as OrganizationGroupRecord, record.groupId));
  await runTransaction(db, async (tx) => {
    if (await readInTx(tx, db, C.groups, record.groupId)) {
      throw new OrganizationValidationError(['That group already exists.']);
    }
    writeCreate(tx, db, actor, groupSpec(record.groupId, reasonCode), record, { auditId });
  });
}

/**
 * Change a group. A material change to a verified or approved group lowers it to needs-review and
 * withdraws the approval unless `intent` re-verifies or re-approves (administrators only).
 */
export async function updateGroup(
  db: Firestore,
  actor: OrganizationActor,
  groupId: string,
  expectedVersion: number,
  patch: Partial<GroupInput>,
  reasonCode: AuditReasonCode,
  intent: ReviewIntent = {},
  attempt: WriteAttemptOptions = {},
): Promise<void> {
  const auditId = attemptAuditId(attempt);
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationGroupRecord>(tx, db, C.groups, groupId);
    const display = await readInTx<OrganizationPublicGroupRecord>(tx, db, C.publicGroups, groupId);
    requireVersion(current, expectedVersion);
    const next = applyReviewStamps(current!, merged(current!, patch), groupFields, intent);
    fail(groupUpdateProblems(current!, next as OrganizationGroupRecord));
    writeUpdate(tx, db, actor, groupSpec(groupId, reasonCode), current!, next, auditId);
    syncPublicGroup(tx, db, display, publicGroupFor(next as OrganizationGroupRecord));
  });
}

/**
 * The public display follows the group in the same write: it is replaced when the approval or review
 * date changes and removed when the group may no longer be shown. Rules refuse a group save that would
 * leave a display behind that no longer matches.
 */
function syncPublicGroup(
  tx: Transaction,
  db: Firestore,
  stored: OrganizationPublicGroupRecord | null,
  wanted: PublicGroupFields | null,
): void {
  if (publicGroupMatches(stored, wanted)) return;
  const target = ref(db, C.publicGroups, (wanted ?? stored)!.groupId);
  if (wanted) tx.set(target, { ...wanted, updatedAt: serverTimestamp() });
  else tx.delete(target);
}

export function isPermissionDenied(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'permission-denied';
}

function nextIsoDate(date: string): string {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

const PUBLIC_GROUP_MAX_PAGES = 10;

/**
 * Current public group displays, read from the server (never the cache), sorted by group id. Rules let
 * anyone list only displays through their review date, so the query filters on `visibleUntil`. If this
 * device's clock trails the server's lodge date, the first floor is refused and the next day is tried;
 * any other refusal or failure propagates so callers fail closed.
 */
export async function listPublicGroups(
  db: Firestore,
  pageSize = ORGANIZATION_QUERY_LIMIT,
  now: () => Date = () => new Date(),
): Promise<OrganizationPublicGroupRecord[]> {
  const readFrom = async (floor: string) => {
    const rows: OrganizationPublicGroupRecord[] = [];
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    for (let page = 0; page < PUBLIC_GROUP_MAX_PAGES; page += 1) {
      const constraints: QueryConstraint[] = [where('visibleUntil', '>=', floor), orderBy('visibleUntil')];
      if (cursor) constraints.push(startAfter(cursor));
      const snap = await getDocsFromServer(query(collection(db, C.publicGroups), ...constraints, limit(pageSize)));
      rows.push(...snap.docs.map((row) => row.data() as OrganizationPublicGroupRecord));
      if (snap.docs.length < pageSize) break;
      cursor = snap.docs[snap.docs.length - 1] ?? null;
    }
    return rows;
  };
  const floor = lodgeDateBounds(now()).latest;
  let rows: OrganizationPublicGroupRecord[];
  try {
    rows = await readFrom(floor);
  } catch (error) {
    if (!isPermissionDenied(error)) throw error;
    rows = await readFrom(nextIsoDate(floor));
  }
  const at = now();
  return rows.filter((row) => publicGroupCurrent(row, at)).sort((a, b) => a.groupId.localeCompare(b.groupId));
}

/**
 * One current public display from the server, or null when there is none to show: missing, past its
 * review date, or refused by the rules. Other failures propagate so callers fail closed.
 */
export async function getPublicGroup(
  db: Firestore,
  groupId: string,
  now: () => Date = () => new Date(),
): Promise<OrganizationPublicGroupRecord | null> {
  let snap;
  try {
    snap = await getDocFromServer(ref(db, C.publicGroups, groupId));
  } catch (error) {
    if (isPermissionDenied(error)) return null;
    throw error;
  }
  if (!snap.exists()) return null;
  const display = snap.data() as OrganizationPublicGroupRecord;
  return publicGroupCurrent(display, now()) ? display : null;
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

export type PositionInput = Omit<
  Stored<OrganizationPositionRecord>,
  'currentHolders' | 'openVacancies' | 'lastSeatChangeId' | 'lastSeatChange'
>;

export async function createPosition(
  db: Firestore,
  actor: OrganizationActor,
  input: PositionInput,
  reasonCode: AuditReasonCode = 'initial-record',
): Promise<void> {
  const record: Stored<OrganizationPositionRecord> = {
    ...input,
    currentHolders: 0,
    openVacancies: 0,
    lastSeatChangeId: null,
    lastSeatChange: null,
  };
  await runTransaction(db, async (tx) => {
    if (await readInTx(tx, db, C.positions, record.positionId)) {
      throw new OrganizationValidationError(['That position already exists.']);
    }
    const group = record.groupId ? await readInTx<OrganizationGroupRecord>(tx, db, C.groups, record.groupId) : null;
    if (record.groupId && !group) throw new OrganizationValidationError(['Record the group first.']);
    fail(positionProblems(record as OrganizationPositionRecord, record.positionId, group));
    writeCreate(tx, db, actor, positionSpec(record.positionId, record.groupId, reasonCode), record);
  });
}

/** Retirement fails while anyone holds the position or a verified vacancy is open on it. */
export async function updatePosition(
  db: Firestore,
  actor: OrganizationActor,
  positionId: string,
  expectedVersion: number,
  patch: Partial<Pick<OrganizationPositionRecord, 'termRule' | 'status' | 'reviewBy' | 'maxHolders'>>,
  reasonCode: AuditReasonCode,
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationPositionRecord>(tx, db, C.positions, positionId);
    requireVersion(current, expectedVersion);
    if (current!.status === 'retired' && patch.status === 'active') {
      throw new OrganizationValidationError(['A retired position stays retired. Create a new one.']);
    }
    if (patch.status === 'retired' && current!.status === 'active') fail(positionRetirementProblems(current!));
    const next = merged(current!, patch);
    fail(positionProblems(next as OrganizationPositionRecord, positionId));
    writeUpdate(tx, db, actor, positionSpec(positionId, current!.groupId, reasonCode), current!, next);
  });
}

// ---------------------------------------------------------------------------------------------
// Evidence

export type EvidenceInput = Stored<OrganizationEvidenceRecord>;

/** Full immutable evidence payload comparison used for reserved-id retry safety. */
export function evidencePayloadMatches(
  existing: Pick<
    OrganizationEvidenceRecord,
    | 'targetType'
    | 'targetId'
    | 'groupId'
    | 'kind'
    | 'locator'
    | 'observedDate'
    | 'reviewBy'
    | 'supersedesEvidenceId'
  >,
  record: EvidenceInput,
): boolean {
  return (
    existing.targetType === record.targetType &&
    existing.targetId === record.targetId &&
    existing.groupId === record.groupId &&
    existing.kind === record.kind &&
    existing.locator === record.locator &&
    existing.observedDate === record.observedDate &&
    (existing.reviewBy ?? null) === (record.reviewBy ?? null) &&
    (existing.supersedesEvidenceId ?? null) === (record.supersedesEvidenceId ?? null)
  );
}

/**
 * Append a locator for one record. Corrections record a new locator that supersedes the old one.
 * Pass a reserved `evidenceId` when the UI must create evidence before updating the target so a
 * partial-save retry does not invent a second locator for the same attempt.
 *
 * Do not `get` a missing evidence document inside the create transaction: delegated get rules read
 * `resource.data`, which is null for a new id and fails closed. Idempotent retries catch a failed
 * create and confirm the reserved id already matches this locator, including reviewBy and
 * supersedesEvidenceId.
 */
export async function recordEvidence(
  db: Firestore,
  actor: OrganizationActor,
  record: EvidenceInput,
  evidenceId: string = newOrganizationId('ev'),
): Promise<string> {
  fail(evidenceProblems(record as OrganizationEvidenceRecord));
  try {
    await runTransaction(db, async (tx) => {
      writeCreate(
        tx,
        db,
        actor,
        {
          targetType: 'evidence',
          collectionName: C.evidence,
          id: evidenceId,
          groupIdOf: () => record.groupId,
          statusOf: () => null,
          reasonCode: 'initial-record',
        },
        record,
        { withUpdatedAt: false },
      );
    });
    return evidenceId;
  } catch (error) {
    const existing = await getOrganizationRecord<OrganizationEvidenceRecord>(db, C.evidence, evidenceId).catch(
      () => null,
    );
    if (existing && evidencePayloadMatches(existing, record)) {
      return evidenceId;
    }
    if (existing) {
      throw new OrganizationValidationError([
        'That evidence id already exists with different immutable metadata. Reserve a new id or record a superseding locator.',
      ]);
    }
    throw error;
  }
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

const assignmentFields = { verification: assignmentVerificationFields, publication: assignmentPublicationFields };

export type ProposedAssignmentInput = Pick<
  OrganizationAssignmentRecord,
  | 'positionId'
  | 'personRef'
  | 'holderName'
  | 'selectionMethod'
  | 'decisionDate'
  | 'effectiveFrom'
  | 'expectedEndDate'
  | 'reviewBy'
  | 'supersedesId'
>;

/**
 * Record a proposed assignment. It is unverified, private, unpublished and does not hold the seat.
 * Reuse an existing `personRef` for someone already on record.
 */
export async function proposeAssignment(
  db: Firestore,
  actor: OrganizationActor,
  input: ProposedAssignmentInput,
  reasonCode: AuditReasonCode = 'initial-record',
  id: string = newOrganizationId('as'),
): Promise<string> {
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
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
      publication: 'private',
      approvedVersion: null,
    };
    fail(assignmentProblems(record as OrganizationAssignmentRecord, position));
    writeCreate(tx, db, actor, assignmentSpec(id, position.groupId, reasonCode), record);
  });
  return id;
}

export type AssignmentPatch = Partial<
  Pick<
    OrganizationAssignmentRecord,
    | 'holderName'
    | 'decisionDate'
    | 'effectiveFrom'
    | 'expectedEndDate'
    | 'verificationStatus'
    | 'verifiedDate'
    | 'reviewBy'
    | 'evidenceId'
    | 'publication'
  >
>;

/**
 * Change an assignment. A material change lowers a verified record to needs-review and withdraws an
 * approval unless `intent` re-verifies or re-approves (administrators only). A current assignment
 * must stay verified, so its material changes need `intent.verify`.
 */
export async function updateAssignment(
  db: Firestore,
  actor: OrganizationActor,
  assignmentId: string,
  expectedVersion: number,
  patch: AssignmentPatch,
  reasonCode: AuditReasonCode,
  intent: ReviewIntent = {},
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationAssignmentRecord>(tx, db, C.assignments, assignmentId);
    requireVersion(current, expectedVersion);
    const next = applyReviewStamps(current!, merged(current!, patch), assignmentFields, intent);
    fail(assignmentUpdateProblems(current!, next as OrganizationAssignmentRecord));
    if (current!.status === 'current' && next.verificationStatus !== 'verified') {
      throw new OrganizationValidationError(['A current assignment must stay verified. Re-verify the change.']);
    }
    writeUpdate(tx, db, actor, assignmentSpec(assignmentId, current!.groupId, reasonCode), current!, next);
  });
}

/** Verify an assignment against evidence whose target is this assignment. Administrators only. */
export async function verifyAssignment(
  db: Firestore,
  actor: OrganizationActor,
  assignmentId: string,
  expectedVersion: number,
  verification: VerificationInput,
): Promise<void> {
  await updateAssignment(
    db,
    actor,
    assignmentId,
    expectedVersion,
    { verificationStatus: 'verified', ...verification },
    'verification',
    { verify: true },
  );
}

/**
 * Make a verified proposed assignment current. Takes the seat lock, a position holder slot, and for
 * Trustee-dependent positions moves the lodge counter, all in one transaction. Fails on a held seat,
 * a full position, an open vacancy, a retired position, or an unknown or mismatched Trustee structure.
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
    if (seat?.openVacancyId || position.openVacancies > 0) {
      throw new OrganizationValidationError(['Close the open vacancy for this seat first.']);
    }
    if (position.maxHolders !== null && position.currentHolders >= position.maxHolders) {
      throw new OrganizationValidationError(['Every seat for this position is held.']);
    }
    if (!trusteeRequirementMet(position, lodge)) {
      throw new OrganizationValidationError([
        'This seat depends on the Trustee structure. Record a verified structure that matches it first.',
      ]);
    }
    if (!lossPreventionSelectionMet(assignment, lodge)) {
      throw new OrganizationValidationError([
        'Under one Trustee, the other Loss Prevention members are appointed by the President (§40.3).',
      ]);
    }
    const next = merged(assignment, { status: 'current' as const });
    fail(assignmentUpdateProblems(assignment, next as OrganizationAssignmentRecord));
    fail(assignmentProblems(next as OrganizationAssignmentRecord, position));

    writeUpdate(tx, db, actor, assignmentSpec(assignmentId, assignment.groupId, reasonCode), assignment, next);
    tx.set(ref(db, C.seats, assignment.seatId), {
      positionId: assignment.positionId,
      personRef: position.capacity === 'single' ? null : assignment.personRef,
      currentAssignmentId: assignmentId,
      openVacancyId: null,
      updatedAt: serverTimestamp(),
    } satisfies Omit<OrganizationSeatRecord, 'updatedAt'> & { updatedAt: unknown });
    moveSeatCounter(tx, db, position, assignmentId, 'activate');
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

/**
 * End a current term (`status: ended`) or void a record entered in error. Releases the seat and the
 * holder slot. Ending changes material content, so the record drops to needs-review and any approval
 * is withdrawn unless `verification` re-verifies it against evidence for the ending.
 */
export async function releaseAssignment(
  db: Firestore,
  actor: OrganizationActor,
  assignmentId: string,
  expectedVersion: number,
  outcome:
    | { status: 'ended'; effectiveTo: string; endReason: Exclude<AssignmentEndReason, 'entered-in-error' | 'not-confirmed'> }
    | { status: 'voided'; endReason: 'entered-in-error' },
  reasonCode: AuditReasonCode = 'term-change',
  verification: VerificationInput | null = null,
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationAssignmentRecord>(tx, db, C.assignments, assignmentId);
    requireVersion(current, expectedVersion);
    const assignment = current!;
    if (assignment.status !== 'current') {
      throw new OrganizationValidationError(['Only a current assignment can be ended.']);
    }
    const seat = await readInTx<OrganizationSeatRecord>(tx, db, C.seats, assignment.seatId);
    const position = await readInTx<OrganizationPositionRecord>(tx, db, C.positions, assignment.positionId);
    const lodge = assignment.trusteeDependent
      ? await readInTx<LodgeSettingsRecord>(tx, db, C.settings, ORGANIZATION_LODGE_DOC)
      : null;
    if (seat?.currentAssignmentId !== assignmentId || !position) throw new StaleOrganizationRecordError();

    const reverify = outcome.status === 'ended' && verification !== null;
    const next = applyReviewStamps(
      assignment,
      merged(assignment, {
        status: outcome.status,
        endReason: outcome.endReason,
        effectiveTo: outcome.status === 'ended' ? outcome.effectiveTo : null,
        publication: outcome.status === 'voided' ? 'private' : assignment.publication,
        ...(outcome.status === 'voided' ? { verificationStatus: 'needs-review' as const } : {}),
        ...(reverify ? { verificationStatus: 'verified' as const, ...verification } : {}),
      }),
      assignmentFields,
      { verify: reverify },
    );
    fail(assignmentUpdateProblems(assignment, next as OrganizationAssignmentRecord));

    writeUpdate(tx, db, actor, assignmentSpec(assignmentId, assignment.groupId, reasonCode), assignment, next);
    tx.update(ref(db, C.seats, assignment.seatId), { currentAssignmentId: null, updatedAt: serverTimestamp() });
    moveSeatCounter(tx, db, position, assignmentId, 'release');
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
    const next = applyReviewStamps(
      current!,
      merged(current!, { status: 'voided' as const, endReason, publication: 'private' as const }),
      assignmentFields,
    );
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
  await updateAssignment(db, actor, assignmentId, expectedVersion, { publication }, 'publication-review', {
    approve: publication === 'approved',
  });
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

export type VacancyInput = Pick<OrganizationVacancyRecord, 'positionId' | 'observedDate' | 'reviewBy'>;

/**
 * Record that a vacancy was reported. It starts unverified and does not lock the seat. Vacancies are
 * never inferred and are never public. `openVacancy` verifies and opens it.
 */
export async function recordVacancy(
  db: Firestore,
  actor: OrganizationActor,
  input: VacancyInput,
  id: string = newOrganizationId('vc'),
): Promise<string> {
  await runTransaction(db, async (tx) => {
    const position = await readInTx<OrganizationPositionRecord>(tx, db, C.positions, input.positionId);
    if (!position || position.status !== 'active') throw new OrganizationValidationError(['Choose an active position.']);
    const record: Stored<OrganizationVacancyRecord> = {
      ...input,
      groupId: position.groupId,
      seatId: position.positionId,
      status: 'recorded',
      closedReason: null,
      verificationStatus: 'unverified',
      verifiedDate: null,
      verifiedVersion: null,
      evidenceId: null,
    };
    fail(vacancyProblems(record as OrganizationVacancyRecord, position));
    writeCreate(tx, db, actor, vacancySpec(id, position.groupId, 'lodge-decision'), record);
  });
  return id;
}

/**
 * Verify a recorded vacancy against evidence whose target is this vacancy, and open it. Locks the
 * seat as vacant and counts it on the position. Fails while anyone holds the seat.
 */
export async function openVacancy(
  db: Firestore,
  actor: OrganizationActor,
  vacancyId: string,
  expectedVersion: number,
  verification: VerificationInput & { reviewBy: string },
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationVacancyRecord>(tx, db, C.vacancies, vacancyId);
    requireVersion(current, expectedVersion);
    if (current!.status !== 'recorded') throw new OrganizationValidationError(['Only a recorded vacancy can be opened.']);
    const position = await readInTx<OrganizationPositionRecord>(tx, db, C.positions, current!.positionId);
    const seat = await readInTx<OrganizationSeatRecord>(tx, db, C.seats, current!.seatId);
    if (!position || position.status !== 'active') throw new OrganizationValidationError(['The position is not active.']);
    if (seat?.currentAssignmentId || seat?.openVacancyId || position.currentHolders > 0) {
      throw new OrganizationValidationError(['This seat is held or already has an open vacancy.']);
    }
    const next = applyReviewStamps(
      current!,
      merged(current!, { status: 'open' as const, verificationStatus: 'verified' as const, ...verification }),
      { verification: vacancyVerificationFields },
      { verify: true },
    );
    fail(vacancyProblems(next as OrganizationVacancyRecord, position));
    writeUpdate(tx, db, actor, vacancySpec(vacancyId, current!.groupId, 'verification'), current!, next);
    tx.set(ref(db, C.seats, position.positionId), {
      positionId: position.positionId,
      personRef: null,
      currentAssignmentId: null,
      openVacancyId: vacancyId,
      updatedAt: serverTimestamp(),
    });
    moveSeatCounter(tx, db, position, vacancyId, 'open-vacancy');
  });
}

/**
 * Close an open vacancy or withdraw a recorded or open one. Closing changes material content, so the
 * record drops to needs-review unless `verification` re-verifies it.
 */
export async function closeVacancy(
  db: Firestore,
  actor: OrganizationActor,
  vacancyId: string,
  expectedVersion: number,
  outcome: { status: 'closed'; closedReason: VacancyClosedReason } | { status: 'withdrawn' },
  verification: VerificationInput | null = null,
): Promise<void> {
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationVacancyRecord>(tx, db, C.vacancies, vacancyId);
    requireVersion(current, expectedVersion);
    const vacancy = current!;
    if (vacancy.status !== 'open' && !(vacancy.status === 'recorded' && outcome.status === 'withdrawn')) {
      throw new OrganizationValidationError(['Only an open vacancy can be closed.']);
    }
    const position = vacancy.status === 'open'
      ? await readInTx<OrganizationPositionRecord>(tx, db, C.positions, vacancy.positionId)
      : null;
    const next = applyReviewStamps(
      vacancy,
      merged(vacancy, {
        status: outcome.status,
        closedReason: outcome.status === 'closed' ? outcome.closedReason : null,
        ...(verification ? { verificationStatus: 'verified' as const, ...verification } : {}),
      }),
      { verification: vacancyVerificationFields },
      { verify: verification !== null },
    );
    writeUpdate(tx, db, actor, vacancySpec(vacancyId, vacancy.groupId, 'lodge-decision'), vacancy, next);
    if (vacancy.status === 'open') {
      if (!position) throw new StaleOrganizationRecordError();
      tx.update(ref(db, C.seats, vacancy.seatId), { openVacancyId: null, updatedAt: serverTimestamp() });
      moveSeatCounter(tx, db, position, vacancyId, 'close-vacancy');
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

function capabilityList(capabilities: GrantCapability[]): GrantCapability[] {
  fail(grantCapabilityProblems(capabilities));
  return [...capabilities];
}

/**
 * Give another non-administrator account named capabilities for one group, for 365 days by default
 * and never more than 400. This never changes the account's site role and confers no lodge
 * authority. An existing grant changes only through `updateGroupCapabilities` or `renewGroupAccess`.
 */
export async function grantGroupAccess(
  db: Firestore,
  actor: OrganizationActor,
  input: { uid: string; groupId: string; capabilities: GrantCapability[]; days?: number },
): Promise<string> {
  if (input.uid === actor.uid) throw new OrganizationValidationError(['You cannot grant access to yourself.']);
  const id = grantIdFor(input.uid, input.groupId);
  const record: Stored<OrganizationGrantRecord> = {
    uid: input.uid,
    groupId: input.groupId,
    capabilities: capabilityList(input.capabilities),
    status: 'active',
    expiresAt: grantExpiry(input.days ?? DEFAULT_GRANT_DAYS),
    revokedAt: null,
  };
  await runTransaction(db, async (tx) => {
    if (await readInTx(tx, db, C.grants, id)) {
      throw new OrganizationValidationError(['This account already has a grant for this group. Renew or change it instead.']);
    }
    writeCreate(tx, db, actor, grantSpec(id, input.groupId), record);
  });
  return id;
}

/** Change what an active grant allows. The expiry stays the same; renewal is a separate decision. */
export async function updateGroupCapabilities(
  db: Firestore,
  actor: OrganizationActor,
  grantId: string,
  expectedVersion: number,
  capabilities: GrantCapability[],
): Promise<void> {
  const list = capabilityList(capabilities);
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationGrantRecord>(tx, db, C.grants, grantId);
    requireVersion(current, expectedVersion);
    if (current!.status !== 'active') throw new OrganizationValidationError(['Renew the grant before changing it.']);
    writeUpdate(tx, db, actor, grantSpec(grantId, current!.groupId), current!, merged(current!, { capabilities: list }));
  });
}

/** Explicit renewal: a new expiry from today, 365 days by default and never more than 400. */
export async function renewGroupAccess(
  db: Firestore,
  actor: OrganizationActor,
  grantId: string,
  expectedVersion: number,
  days: number = DEFAULT_GRANT_DAYS,
): Promise<void> {
  const expiresAt = grantExpiry(days);
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationGrantRecord>(tx, db, C.grants, grantId);
    requireVersion(current, expectedVersion);
    writeUpdate(tx, db, actor, grantSpec(grantId, current!.groupId), current!, merged(current!, {
      status: 'active',
      expiresAt,
      revokedAt: null,
    }));
  });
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
    writeUpdate(tx, db, actor, grantSpec(grantId, current!.groupId), current!, merged(current!, {
      status: 'revoked',
      revokedAt: serverTimestamp(),
    }));
  });
}

// ---------------------------------------------------------------------------------------------
// Website coordinators (milestone 1B). Narrow wrappers over the grant record for one capability.

export type CoordinatorGrantOutcome = 'created' | 'added' | 'renewed' | 'already';

const standaloneAccessName = (capability: StandaloneCapability) =>
  capability === COORDINATOR_REVIEW_CAPABILITY ? 'Coordinator access' : 'Find volunteers access';

/**
 * Give an account coordinator review for one group. Reads the grant in the transaction, so a repeat
 * finds the result of the first. An active grant keeps its other capabilities and expiry; a lapsed one
 * is renewed with coordinator review only (see `planCoordinatorGrant`).
 */
export async function grantCoordinatorReview(
  db: Firestore,
  actor: OrganizationActor,
  input: { uid: string; groupId: string; days?: number; capability?: StandaloneCapability },
): Promise<CoordinatorGrantOutcome> {
  if (input.uid === actor.uid) throw new OrganizationValidationError(['You cannot grant access to yourself.']);
  if (!isGroupId(input.groupId)) throw new OrganizationValidationError(['Choose a listed group.']);
  const days = input.days ?? DEFAULT_GRANT_DAYS;
  const expiresAt = grantExpiry(days);
  const id = grantIdFor(input.uid, input.groupId);
  return runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationGrantRecord>(tx, db, C.grants, id);
    const plan = planCoordinatorGrant(current, Date.now(), input.capability);
    if (plan.kind === 'already') return 'already';
    if (plan.kind === 'create') {
      writeCreate(tx, db, actor, grantSpec(id, input.groupId), {
        uid: input.uid,
        groupId: input.groupId,
        capabilities: capabilityList(plan.capabilities),
        status: 'active',
        expiresAt,
        revokedAt: null,
      });
      return 'created';
    }
    const next =
      plan.kind === 'add'
        ? { capabilities: capabilityList(plan.capabilities) }
        : { capabilities: capabilityList(plan.capabilities), status: 'active' as const, expiresAt, revokedAt: null };
    writeUpdate(tx, db, actor, grantSpec(id, input.groupId), current!, merged(current!, next));
    return plan.kind === 'add' ? 'added' : 'renewed';
  });
}

/** Renew lapsed coordinator review explicitly. Lapsed unrelated capabilities are not restored. */
export async function renewCoordinatorReview(
  db: Firestore,
  actor: OrganizationActor,
  grantId: string,
  expectedVersion: number,
  days: number = DEFAULT_GRANT_DAYS,
  capability: StandaloneCapability = COORDINATOR_REVIEW_CAPABILITY,
): Promise<void> {
  const expiresAt = grantExpiry(days);
  await runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationGrantRecord>(tx, db, C.grants, grantId);
    requireVersion(current, expectedVersion);
    if (!coordinatorReviewLapsed(current!, Date.now(), capability)) {
      throw new OrganizationValidationError([`${standaloneAccessName(capability)} for this account has not lapsed.`]);
    }
    writeUpdate(tx, db, actor, grantSpec(grantId, current!.groupId), current!, merged(current!, {
      capabilities: [capability],
      status: 'active',
      expiresAt,
      revokedAt: null,
    }));
  });
}

/**
 * Remove coordinator review only. Other capabilities on the same grant, and its expiry, stay as they
 * were; a grant that allowed nothing else is revoked.
 */
export async function removeCoordinatorReview(
  db: Firestore,
  actor: OrganizationActor,
  grantId: string,
  expectedVersion: number,
  capability: StandaloneCapability = COORDINATOR_REVIEW_CAPABILITY,
): Promise<'revoked' | 'removed'> {
  return runTransaction(db, async (tx) => {
    const current = await readInTx<OrganizationGrantRecord>(tx, db, C.grants, grantId);
    requireVersion(current, expectedVersion);
    const plan = planCoordinatorRemoval(current!, Date.now(), capability);
    if (plan.kind === 'inactive') {
      throw new OrganizationValidationError([`${standaloneAccessName(capability)} for this account is already inactive.`]);
    }
    const spec = grantSpec(grantId, current!.groupId);
    if (plan.kind === 'revoke') {
      writeUpdate(tx, db, actor, spec, current!, merged(current!, { status: 'revoked', revokedAt: serverTimestamp() }));
      return 'revoked';
    }
    writeUpdate(tx, db, actor, spec, current!, merged(current!, { capabilities: capabilityList(plan.capabilities) }));
    return 'removed';
  });
}

/**
 * Administrator read: one page of the grants for a group that include coordinator review, any status,
 * ordered by account, from the server. The capability filter runs in the query, so unrelated grants
 * never use up a page; pass `nextCursor` back for the next page.
 */
export function listCoordinatorGrants(
  db: Firestore,
  groupId: string,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = ORGANIZATION_QUERY_LIMIT,
  capability: StandaloneCapability = COORDINATOR_REVIEW_CAPABILITY,
): Promise<OrganizationPage<OrganizationGrantRecord>> {
  return page<OrganizationGrantRecord>(
    db,
    C.grants,
    [where('groupId', '==', groupId), where('capabilities', 'array-contains', capability), orderBy('uid')],
    pageSize,
    cursor,
    true,
  );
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
  fromServer = false,
): Promise<OrganizationPage<T>> {
  const all = [...constraints, limit(pageSize), ...(cursor ? [startAfter(cursor)] : [])];
  const snap = fromServer
    ? await getDocsFromServer(query(collection(db, collectionName), ...all))
    : await getDocs(query(collection(db, collectionName), ...all));
  return {
    items: snap.docs.map((row) => ({ id: row.id, ...(row.data() as T) })),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

export async function getOrganizationRecord<T>(db: Firestore, collectionName: string, id: string): Promise<WithId<T> | null> {
  const snap = await getDoc(ref(db, collectionName, id));
  return snap.exists() ? { id: snap.id, ...(snap.data() as T) } : null;
}

/** Server-only document read. Cached snapshots are not accepted as proof of current access. */
export async function getOrganizationRecordFromServer<T>(
  db: Firestore,
  collectionName: string,
  id: string,
): Promise<WithId<T> | null> {
  const snap = await getDocFromServer(ref(db, collectionName, id));
  return snap.exists() ? { id: snap.id, ...(snap.data() as T) } : null;
}

export interface OrganizationControlRecord {
  enabled: boolean;
}

/** Absent or unread control means operations are off. Administrators may still read records. */
export async function getOrganizationControl(db: Firestore): Promise<OrganizationControlRecord | null> {
  return getOrganizationRecord<OrganizationControlRecord>(db, C.settings, ORGANIZATION_CONTROL_DOC);
}

export async function getOrganizationControlFromServer(db: Firestore): Promise<OrganizationControlRecord | null> {
  return getOrganizationRecordFromServer<OrganizationControlRecord>(db, C.settings, ORGANIZATION_CONTROL_DOC);
}

export async function getLodgeSettings(db: Firestore): Promise<WithId<LodgeSettingsRecord> | null> {
  return getOrganizationRecord<LodgeSettingsRecord>(db, C.settings, ORGANIZATION_LODGE_DOC);
}

export async function getLodgeSettingsFromServer(db: Firestore): Promise<WithId<LodgeSettingsRecord> | null> {
  return getOrganizationRecordFromServer<LodgeSettingsRecord>(db, C.settings, ORGANIZATION_LODGE_DOC);
}

export async function getOrganizationGroup(db: Firestore, groupId: string): Promise<WithId<OrganizationGroupRecord> | null> {
  return getOrganizationRecord<OrganizationGroupRecord>(db, C.groups, groupId);
}

export async function getOrganizationEvidence(
  db: Firestore,
  evidenceId: string,
): Promise<WithId<OrganizationEvidenceRecord> | null> {
  return getOrganizationRecord<OrganizationEvidenceRecord>(db, C.evidence, evidenceId);
}

export async function getOrganizationEvidenceFromServer(
  db: Firestore,
  evidenceId: string,
): Promise<WithId<OrganizationEvidenceRecord> | null> {
  return getOrganizationRecordFromServer<OrganizationEvidenceRecord>(db, C.evidence, evidenceId);
}

/** Server-only audit read. Administrators only; rules refuse delegated audit reads. */
export async function getOrganizationAuditFromServer(
  db: Firestore,
  auditId: string,
): Promise<WithId<OrganizationAuditRecord> | null> {
  return getOrganizationRecordFromServer<OrganizationAuditRecord>(db, C.audits, auditId);
}

export async function getOrganizationGroupFromServer(
  db: Firestore,
  groupId: string,
): Promise<WithId<OrganizationGroupRecord> | null> {
  return getOrganizationRecordFromServer<OrganizationGroupRecord>(db, C.groups, groupId);
}

export interface ListOrganizationGroupsFilter {
  classification?: GroupClassification;
  operatingStatus?: OperatingStatus;
}

/**
 * Bounded administrator group list, newest updates first. Delegates must not call this for broad
 * discovery; they load only the group ids on their own active grants via `getOrganizationGroup`.
 */
export function listOrganizationGroups(
  db: Firestore,
  filter: ListOrganizationGroupsFilter = {},
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = ORGANIZATION_QUERY_LIMIT,
): Promise<OrganizationPage<OrganizationGroupRecord>> {
  const constraints: QueryConstraint[] = [];
  if (filter.classification) constraints.push(where('classification', '==', filter.classification));
  if (filter.operatingStatus) constraints.push(where('operatingStatus', '==', filter.operatingStatus));
  constraints.push(orderBy('updatedAt', 'desc'));
  return page(db, C.groups, constraints, pageSize, cursor);
}

/**
 * Load specific group documents by id. Used for grant-scoped views and for merging standing
 * committee overlays. Unauthorized ids fail at the rules layer; callers should only request
 * permitted groups.
 */
export async function getOrganizationGroupsByIds(
  db: Firestore,
  groupIds: readonly string[],
): Promise<WithId<OrganizationGroupRecord>[]> {
  const unique = [...new Set(groupIds.filter(Boolean))];
  const rows = await Promise.all(unique.map((groupId) => getOrganizationGroup(db, groupId)));
  return rows.filter((row): row is WithId<OrganizationGroupRecord> => row !== null);
}

/**
 * One group's assignments in one status, newest first. Grant holders with `read-assignments` may list
 * `proposed` and `current` only; `ended` and `voided` history is administrator-only.
 */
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

/** Every term recorded for one position, newest first. Includes ended and voided records. Administrators only. */
export function listPositionHistory(
  db: Firestore,
  positionId: string,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = ORGANIZATION_QUERY_LIMIT,
): Promise<OrganizationPage<OrganizationAssignmentRecord>> {
  return page(db, C.assignments, [where('positionId', '==', positionId), orderBy('effectiveFrom', 'desc')], pageSize, cursor);
}

/**
 * Every term recorded for one person reference, newest first. Administrators only. This is the read
 * a future private assignment-history picker uses to reuse a `personRef` without matching names.
 */
export function listPersonAssignments(
  db: Firestore,
  personRef: string,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = ORGANIZATION_QUERY_LIMIT,
): Promise<OrganizationPage<OrganizationAssignmentRecord>> {
  return page(db, C.assignments, [where('personRef', '==', personRef), orderBy('effectiveFrom', 'desc')], pageSize, cursor);
}

/**
 * Evidence recorded for one record, newest observation first. Grant holders with `read-evidence` may
 * list group evidence only; assignment, vacancy and settings evidence is administrator-only.
 */
export function listTargetEvidence(
  db: Firestore,
  targetType: EvidenceTargetType,
  targetId: string,
  groupId: string | null,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = ORGANIZATION_QUERY_LIMIT,
): Promise<OrganizationPage<OrganizationEvidenceRecord>> {
  return page(
    db,
    C.evidence,
    [
      where('groupId', '==', groupId),
      where('targetType', '==', targetType),
      where('targetId', '==', targetId),
      orderBy('observedDate', 'desc'),
    ],
    pageSize,
    cursor,
  );
}

/** Administrators only. Audit history is not delegated. */
export function listGroupAudits(
  db: Firestore,
  groupId: string,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = ORGANIZATION_QUERY_LIMIT,
): Promise<OrganizationPage<OrganizationAuditRecord>> {
  return page(db, C.audits, [where('groupId', '==', groupId), orderBy('at', 'desc')], pageSize, cursor);
}

/** Administrators only. */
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

export function listOwnGrantsFromServer(
  db: Firestore,
  uid: string,
): Promise<OrganizationPage<OrganizationGrantRecord>> {
  return page(
    db,
    C.grants,
    [where('uid', '==', uid), where('status', '==', 'active')],
    ORGANIZATION_QUERY_LIMIT,
    null,
    true,
  );
}
