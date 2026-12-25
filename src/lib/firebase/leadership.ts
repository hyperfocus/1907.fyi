import {
  collection,
  doc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  type Firestore,
  type Transaction,
} from 'firebase/firestore';
import {
  deleteObject,
  getBytes,
  ref as storageRef,
  uploadBytes,
  uploadBytesResumable,
  type FirebaseStorage,
} from 'firebase/storage';
import {
  PERSON_REF_PATTERN,
  PORTRAIT,
  PORTRAIT_ID_PATTERN,
  isLeaderSlot,
  leaderPublicationState,
  portraitContentType,
  projectPublicLeader,
  publicPortraitPath,
  stagingPortraitPath,
  validateLeaderText,
  validatePortraitAlt,
  type LeaderBio,
  type LeaderDraftRecord,
  type LeaderSlot,
  type LeaderTextInput,
  type PortraitFormat,
} from '../leadership/model';
import { LeaderPortraitTransferError, portraitStep } from '../leadership/errors';
import { changedFields } from '../organization/operations/lifecycle';
import { ORGANIZATION_COLLECTIONS as C, type AuditReasonCode } from '../organization/operations/types';
import {
  OrganizationValidationError,
  StaleOrganizationRecordError,
  newOrganizationId,
  newPersonRef,
  type OrganizationActor,
} from './organization';

/**
 * Leadership directory records. `organizationLeaders/{slot}` is the administrator's draft and
 * `organizationPublicLeaders/{slot}` the published copy. Every draft write runs in a transaction that
 * rejects a stale version and writes an `organizationAudits` entry; publishing and unpublishing write
 * the public copy in the same transaction. Functions take their Firestore and Storage instances so the
 * emulator tests exercise the same code.
 */

export type LeaderDraft = LeaderDraftRecord;

type DraftFields = Omit<LeaderDraftRecord, 'version' | 'lastAuditId' | 'updatedAt'>;

const draftRef = (db: Firestore, slot: LeaderSlot) => doc(db, C.leaders, slot);
const publicRef = (db: Firestore, slot: LeaderSlot) => doc(db, C.publicLeaders, slot);

function fail(problems: string[]): never {
  throw new OrganizationValidationError(problems);
}

function textOrFail(input: LeaderTextInput): { displayName: string; bio: LeaderBio } {
  const { value, errors } = validateLeaderText(input);
  if (!value) fail(Object.values(errors));
  return value;
}

function stripMeta(record: LeaderDraftRecord): DraftFields {
  const { version: _v, lastAuditId: _a, updatedAt: _u, ...rest } = record;
  void _v;
  void _a;
  void _u;
  return rest;
}

function writeDraft(
  tx: Transaction,
  db: Firestore,
  actor: OrganizationActor,
  slot: LeaderSlot,
  before: LeaderDraftRecord | null,
  after: DraftFields,
  reasonCode: AuditReasonCode,
): LeaderDraftRecord {
  const auditId = newOrganizationId('oa');
  const version = (before?.version ?? 0) + 1;
  tx.set(doc(db, C.audits, auditId), {
    action: before ? 'update' : 'create',
    targetType: 'leader',
    targetId: slot,
    groupId: null,
    byUid: actor.uid,
    at: serverTimestamp(),
    beforeVersion: before?.version ?? null,
    afterVersion: version,
    beforeStatus: before ? leaderPublicationState(before) : null,
    afterStatus: leaderPublicationState({ version, publishedVersion: after.publishedVersion }),
    changedFields: before ? changedFields(stripMeta(before) as never, after as never) : [],
    reasonCode,
  });
  const record = { ...after, version, lastAuditId: auditId, updatedAt: serverTimestamp() };
  tx.set(draftRef(db, slot), record);
  return record;
}

async function readDraft(tx: Transaction, db: Firestore, slot: LeaderSlot): Promise<LeaderDraftRecord | null> {
  const snap = await tx.get(draftRef(db, slot));
  return snap.exists() ? (snap.data() as LeaderDraftRecord) : null;
}

async function readCurrent(tx: Transaction, db: Firestore, slot: LeaderSlot, expectedVersion: number): Promise<LeaderDraftRecord> {
  const current = await readDraft(tx, db, slot);
  if (!current || current.version !== expectedVersion) throw new StaleOrganizationRecordError();
  return current;
}

function assertSlot(slot: string): asserts slot is LeaderSlot {
  if (!isLeaderSlot(slot)) fail(['That directory seat does not exist.']);
}

/** Drafts keyed by seat. Administrators only. */
export async function listLeaderDrafts(db: Firestore): Promise<Map<LeaderSlot, LeaderDraft>> {
  const snap = await getDocs(query(collection(db, C.leaders), limit(20)));
  const drafts = new Map<LeaderSlot, LeaderDraft>();
  for (const entry of snap.docs) {
    if (isLeaderSlot(entry.id)) drafts.set(entry.id, entry.data() as LeaderDraft);
  }
  return drafts;
}

export { listPublicLeaders } from './leadership-public';

export interface RosterImportEntry {
  slot: LeaderSlot;
  displayName: string;
  bio: Partial<LeaderBio>;
}

/** Creates an unpublished draft for each seat that has none. Existing drafts are left alone. */
export async function importLeaderRoster(
  db: Firestore,
  actor: OrganizationActor,
  entries: RosterImportEntry[],
): Promise<LeaderSlot[]> {
  const created: LeaderSlot[] = [];
  for (const entry of entries) {
    assertSlot(entry.slot);
    const text = textOrFail({ displayName: entry.displayName, bio: entry.bio });
    const made = await runTransaction(db, async (tx) => {
      if (await readDraft(tx, db, entry.slot)) return false;
      writeDraft(tx, db, actor, entry.slot, null, blankDraft(entry.slot, newPersonRef(), text), 'initial-record');
      return true;
    });
    if (made) created.push(entry.slot);
  }
  return created;
}

function blankDraft(slot: LeaderSlot, personRef: string, text: { displayName: string; bio: LeaderBio }): DraftFields {
  return {
    slot,
    personRef,
    displayName: text.displayName,
    ...text.bio,
    portraitId: null,
    portraitFormat: null,
    portraitAlt: null,
    portraitPermission: false,
    publishedVersion: null,
  };
}

/** Creates the draft for an empty seat. */
export async function createLeader(
  db: Firestore,
  actor: OrganizationActor,
  slot: LeaderSlot,
  input: LeaderTextInput,
): Promise<LeaderDraft> {
  assertSlot(slot);
  const text = textOrFail(input);
  return runTransaction(db, async (tx) => {
    if (await readDraft(tx, db, slot)) throw new StaleOrganizationRecordError();
    return writeDraft(tx, db, actor, slot, null, blankDraft(slot, newPersonRef(), text), 'initial-record');
  });
}

/** Corrects the name or biography of the person already in the seat. Not published until published. */
export async function saveLeaderText(
  db: Firestore,
  actor: OrganizationActor,
  slot: LeaderSlot,
  expectedVersion: number,
  input: LeaderTextInput,
): Promise<LeaderDraft> {
  assertSlot(slot);
  const text = textOrFail(input);
  return runTransaction(db, async (tx) => {
    const current = await readCurrent(tx, db, slot, expectedVersion);
    return writeDraft(tx, db, actor, slot, current, { ...stripMeta(current), displayName: text.displayName, ...text.bio }, 'correction');
  });
}

export interface LeaderChangeResult {
  draft: LeaderDraft;
  /** Storage objects the change orphaned. Remove them with `removeOrphanedPortraits`. */
  orphanedPaths: string[];
}

function draftPortraitPaths(draft: LeaderDraftRecord): string[] {
  if (!draft.portraitId || !draft.portraitFormat) return [];
  return [stagingPortraitPath(draft.slot, draft.personRef, draft.portraitId, draft.portraitFormat)];
}

/**
 * Puts a different person in the seat: a new person reference, no biography and no portrait, so
 * nothing of the predecessor carries over. A published predecessor is unpublished in the same write.
 */
export async function replaceLeaderPerson(
  db: Firestore,
  actor: OrganizationActor,
  slot: LeaderSlot,
  expectedVersion: number,
  input: LeaderTextInput,
): Promise<LeaderChangeResult> {
  assertSlot(slot);
  const text = textOrFail(input);
  return runTransaction(db, async (tx) => {
    const current = await readCurrent(tx, db, slot, expectedVersion);
    const published = await tx.get(publicRef(db, slot));
    const orphanedPaths = draftPortraitPaths(current);
    const oldPublicPath = published.exists() ? (published.data().portraitPath as string | null) : null;
    if (oldPublicPath) orphanedPaths.push(oldPublicPath);
    if (published.exists()) tx.delete(publicRef(db, slot));
    const draft = writeDraft(tx, db, actor, slot, current, blankDraft(slot, newPersonRef(), text), 'term-change');
    return { draft, orphanedPaths };
  });
}

export interface PortraitSelection {
  personRef: string;
  portraitId: string;
  format: PortraitFormat;
  alt: string;
  permission: boolean;
}

/** Points the draft at an uploaded staging portrait. */
export async function setLeaderPortrait(
  db: Firestore,
  actor: OrganizationActor,
  slot: LeaderSlot,
  expectedVersion: number,
  selection: PortraitSelection,
): Promise<LeaderChangeResult> {
  assertSlot(slot);
  const problems: string[] = [];
  if (!PORTRAIT_ID_PATTERN.test(selection.portraitId)) problems.push('The photo reference is malformed.');
  if (!PERSON_REF_PATTERN.test(selection.personRef)) problems.push('The person reference is malformed.');
  const alt = validatePortraitAlt(selection.alt);
  if (alt.error) problems.push(alt.error);
  if (!selection.permission) problems.push('Confirm that the lodge may display this photo.');
  if (problems.length) fail(problems);
  return runTransaction(db, async (tx) => {
    const current = await readCurrent(tx, db, slot, expectedVersion);
    if (current.personRef !== selection.personRef) throw new StaleOrganizationRecordError();
    const orphanedPaths = current.portraitId === selection.portraitId ? [] : draftPortraitPaths(current);
    const draft = writeDraft(
      tx,
      db,
      actor,
      slot,
      current,
      {
        ...stripMeta(current),
        portraitId: selection.portraitId,
        portraitFormat: selection.format,
        portraitAlt: alt.value,
        portraitPermission: true,
      },
      'correction',
    );
    return { draft, orphanedPaths };
  });
}

/** Updates the description of the current portrait. */
export async function saveLeaderPortraitAlt(
  db: Firestore,
  actor: OrganizationActor,
  slot: LeaderSlot,
  expectedVersion: number,
  altText: string,
): Promise<LeaderDraft> {
  assertSlot(slot);
  const alt = validatePortraitAlt(altText);
  if (alt.error) fail([alt.error]);
  return runTransaction(db, async (tx) => {
    const current = await readCurrent(tx, db, slot, expectedVersion);
    if (!current.portraitId) fail(['There is no photo to describe.']);
    return writeDraft(tx, db, actor, slot, current, { ...stripMeta(current), portraitAlt: alt.value }, 'correction');
  });
}

/** Clears the draft's portrait. A published portrait stays visible until the next publish. */
export async function removeLeaderPortrait(
  db: Firestore,
  actor: OrganizationActor,
  slot: LeaderSlot,
  expectedVersion: number,
): Promise<LeaderChangeResult> {
  assertSlot(slot);
  return runTransaction(db, async (tx) => {
    const current = await readCurrent(tx, db, slot, expectedVersion);
    const orphanedPaths = draftPortraitPaths(current);
    const draft = writeDraft(
      tx,
      db,
      actor,
      slot,
      current,
      { ...stripMeta(current), portraitId: null, portraitFormat: null, portraitAlt: null, portraitPermission: false },
      'correction',
    );
    return { draft, orphanedPaths };
  });
}

export type PublishStep = 'checking' | 'copying-photo' | 'publishing';

/**
 * Publishes the draft: copies its portrait to the public path, then writes the public copy and the
 * draft together. The previously published portrait, if different, is returned for removal. A failed
 * photo copy throws a `LeaderPortraitTransferError` before anything public changes.
 */
export async function publishLeader(
  db: Firestore,
  storage: FirebaseStorage | null,
  actor: OrganizationActor,
  slot: LeaderSlot,
  expectedVersion: number,
  onStep: (step: PublishStep) => void = () => {},
): Promise<LeaderChangeResult> {
  assertSlot(slot);
  onStep('checking');
  const { pending, livePath } = await runTransaction(db, async (tx) => {
    const draft = await readCurrent(tx, db, slot, expectedVersion);
    const published = await tx.get(publicRef(db, slot));
    return { pending: draft, livePath: published.exists() ? (published.data().portraitPath as string | null) : null };
  });
  if (pending.portraitId && pending.portraitFormat && livePath !== projectPublicLeader(pending).portraitPath) {
    if (!storage) fail(['Photo storage is not configured in this build.']);
    onStep('copying-photo');
    await copyPortraitToPublic(storage, pending);
  }
  onStep('publishing');
  return runTransaction(db, async (tx) => {
    const current = await readCurrent(tx, db, slot, expectedVersion);
    if (current.portraitId !== pending.portraitId || current.personRef !== pending.personRef) {
      throw new StaleOrganizationRecordError();
    }
    const published = await tx.get(publicRef(db, slot));
    const oldPath = published.exists() ? (published.data().portraitPath as string | null) : null;
    const draft = writeDraft(
      tx,
      db,
      actor,
      slot,
      current,
      { ...stripMeta(current), publishedVersion: current.version + 1 },
      'publication-review',
    );
    const projection = projectPublicLeader(draft);
    tx.set(publicRef(db, slot), projection);
    return { draft, orphanedPaths: oldPath && oldPath !== projection.portraitPath ? [oldPath] : [] };
  });
}

/** Removes the seat's entry from the public directory. The draft is kept. */
export async function unpublishLeader(
  db: Firestore,
  actor: OrganizationActor,
  slot: LeaderSlot,
  expectedVersion: number,
): Promise<LeaderChangeResult> {
  assertSlot(slot);
  return runTransaction(db, async (tx) => {
    const current = await readCurrent(tx, db, slot, expectedVersion);
    const published = await tx.get(publicRef(db, slot));
    const oldPath = published.exists() ? (published.data().portraitPath as string | null) : null;
    if (published.exists()) tx.delete(publicRef(db, slot));
    const draft = writeDraft(tx, db, actor, slot, current, { ...stripMeta(current), publishedVersion: null }, 'publication-review');
    return { draft, orphanedPaths: oldPath ? [oldPath] : [] };
  });
}

// ---------------------------------------------------------------------------------------------
// Storage

async function copyPortraitToPublic(storage: FirebaseStorage, draft: LeaderDraftRecord): Promise<void> {
  const format = draft.portraitFormat!;
  const source = stagingPortraitPath(draft.slot, draft.personRef, draft.portraitId!, format);
  const target = publicPortraitPath(draft.slot, draft.personRef, draft.portraitId!, format);
  const bytes = await portraitStep('staging-read', () => getBytes(storageRef(storage, source), PORTRAIT.maxStoredBytes));
  await portraitStep('public-upload', () =>
    uploadBytes(storageRef(storage, target), bytes, {
      contentType: portraitContentType(format),
      cacheControl: 'public, max-age=86400',
    }),
  );
}

/** Uploads a processed portrait to private staging, reporting progress from 0 to 1. */
export function uploadStagingPortrait(
  storage: FirebaseStorage,
  slot: LeaderSlot,
  personRef: string,
  portraitId: string,
  format: PortraitFormat,
  blob: Blob,
  onProgress: (fraction: number) => void = () => {},
): { done: Promise<void>; cancel: () => void } {
  const task = uploadBytesResumable(storageRef(storage, stagingPortraitPath(slot, personRef, portraitId, format)), blob, {
    contentType: portraitContentType(format),
    cacheControl: 'private, no-store',
  });
  const done = new Promise<void>((resolve, reject) => {
    task.on(
      'state_changed',
      (snapshot) => onProgress(snapshot.totalBytes ? snapshot.bytesTransferred / snapshot.totalBytes : 0),
      (error) => reject(new LeaderPortraitTransferError('staging-upload', error)),
      () => resolve(),
    );
  });
  return { done, cancel: () => void task.cancel() };
}

/** The draft's portrait as a Blob, for an administrator preview. */
export async function fetchStagingPortrait(storage: FirebaseStorage, draft: LeaderDraftRecord): Promise<Blob | null> {
  if (!draft.portraitId || !draft.portraitFormat) return null;
  const path = stagingPortraitPath(draft.slot, draft.personRef, draft.portraitId, draft.portraitFormat);
  const bytes = await portraitStep('preview', () => getBytes(storageRef(storage, path), PORTRAIT.maxStoredBytes));
  return new Blob([bytes], { type: portraitContentType(draft.portraitFormat) });
}

/** Best effort: Storage rules refuse to delete a portrait that a draft or published entry still names. */
export async function removeOrphanedPortraits(storage: FirebaseStorage | null, paths: string[]): Promise<number> {
  if (!storage) return 0;
  let removed = 0;
  for (const path of paths) {
    try {
      await deleteObject(storageRef(storage, path));
      removed += 1;
    } catch {
      // Already gone, or still referenced; either way nothing stale is readable.
    }
  }
  return removed;
}
