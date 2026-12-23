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
  writeBatch,
  type DocumentData,
  type FieldValue,
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  StaleAnnouncementError,
  announcementActionForTransition,
} from '../announcements/lifecycle';
import { ANNOUNCEMENT_PAGE_SIZE } from '../announcements/paging';
import type {
  AnnouncementAuditRecord,
  AnnouncementCategory,
  AnnouncementDoc,
  AnnouncementPrivateRecord,
  AnnouncementPublicationStatus,
  AnnouncementRecord,
} from '../announcements/types';
import {
  parseAnnouncementInput,
  resolveExpiresAtInput,
  resolvePublishAtInput,
  scheduleWindowError,
  toAnnouncementFirestorePayload,
  type AnnouncementInput,
} from '../announcements/validate';
import { timestampMillis } from '../announcements/visibility';
import { resolveAfterCommit } from './after-commit';
import { getFirestoreDb } from './client';
import { assertOperationalMutationsAllowed } from './write-env';

export { StaleAnnouncementError, isStaleAnnouncementError } from '../announcements/lifecycle';

const ANNOUNCEMENTS = 'announcements';
const PRIVATE = 'announcementPrivate';
const AUDITS = 'announcementAudits';

/** Per-request page sizes (Spark-friendly). UI loads further pages via Load More. */
export const ANNOUNCEMENT_QUERY_LIMITS = {
  public: ANNOUNCEMENT_PAGE_SIZE,
  managed: ANNOUNCEMENT_PAGE_SIZE,
  pinned: 20,
  audits: 40,
} as const;

/**
 * Public list queries must prove to the rules engine that every row satisfies
 * `publishAt <= request.time && expiresAt > request.time`. Query bounds come from the client
 * clock, so they are widened toward “hide” by a small margin: a row may appear a few seconds
 * after it goes live and disappear up to a minute before it expires. On a permission error
 * (badly skewed clock) the query is retried once with a wider margin.
 */
export const PUBLIC_QUERY_SKEW_MS = { publish: 5_000, expire: 60_000 } as const;
const PUBLIC_QUERY_RETRY_SKEW_MS = { publish: 15 * 60_000, expire: 15 * 60_000 } as const;

export type AnnouncementPage<T> = {
  items: T[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
};

export type AnnouncementCommitResult<T> = {
  value: T;
  refreshError?: string;
};

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function asDoc(id: string, data: AnnouncementRecord): AnnouncementDoc {
  return { id, ...data };
}

function newAuditId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `audit_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function isPermissionDenied(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'permission-denied');
}

export function announcementDetailHref(announcementId: string): string {
  return `/updates/announcement/?id=${encodeURIComponent(announcementId)}`;
}

/** Shared write surface for batched creates and transactional updates. */
type AnnouncementTripleWriter = {
  set: (ref: ReturnType<typeof doc>, data: DocumentData, options?: { merge: boolean }) => unknown;
};

function writeAnnouncementTriple(
  writer: AnnouncementTripleWriter,
  input: {
    announcementId: string;
    payload: Record<string, unknown>;
    uid: string;
    action: string;
    summary: string;
    beforeStatus?: AnnouncementPublicationStatus | null;
    afterStatus: AnnouncementPublicationStatus;
    existingPrivate?: AnnouncementPrivateRecord | null;
  },
): void {
  // Creates use deterministic audit id == announcementId. Updates append a new audit id.
  const auditId = input.existingPrivate ? newAuditId() : input.announcementId;
  const announcementRef = doc(db(), ANNOUNCEMENTS, input.announcementId);
  const privateRef = doc(db(), PRIVATE, input.announcementId);
  const auditRef = doc(db(), AUDITS, auditId);
  const now = serverTimestamp();

  writer.set(auditRef, {
    announcementId: input.announcementId,
    action: input.action,
    at: now,
    byUid: input.uid,
    summary: input.summary,
    beforeStatus: input.beforeStatus ?? null,
    afterStatus: input.afterStatus,
  } satisfies Omit<AnnouncementAuditRecord, 'at'> & { at: unknown });
  writer.set(privateRef, {
    announcementId: input.announcementId,
    createdByUid: input.existingPrivate?.createdByUid ?? input.uid,
    updatedByUid: input.uid,
    lastAuditId: auditId,
    createdAt: input.existingPrivate?.createdAt ?? now,
    updatedAt: now,
  } satisfies Omit<AnnouncementPrivateRecord, 'createdAt' | 'updatedAt'> & {
    createdAt: unknown;
    updatedAt: unknown;
  });
  writer.set(announcementRef, input.payload, { merge: false });
}

/** Creates only — no prior version to compare. */
async function commitAnnouncementCreate(input: {
  announcementId: string;
  payload: Record<string, unknown>;
  uid: string;
  action: string;
  summary: string;
  afterStatus: AnnouncementPublicationStatus;
}): Promise<void> {
  assertOperationalMutationsAllowed('Announcement');
  const batch = writeBatch(db());
  writeAnnouncementTriple(batch, { ...input, beforeStatus: null, existingPrivate: null });
  await batch.commit();
}

/**
 * Updates run in a transaction: re-read the live document, reject if `updatedAt` no longer
 * matches the version the editor loaded, then write announcement + private + audit together.
 */
async function commitAnnouncementUpdate(input: {
  announcementId: string;
  payload: Record<string, unknown>;
  uid: string;
  action: string;
  summary: string;
  beforeStatus: AnnouncementPublicationStatus;
  afterStatus: AnnouncementPublicationStatus;
  expectedUpdatedAtMs: number;
}): Promise<void> {
  assertOperationalMutationsAllowed('Announcement');
  const announcementRef = doc(db(), ANNOUNCEMENTS, input.announcementId);
  const privateRef = doc(db(), PRIVATE, input.announcementId);

  await runTransaction(db(), async (tx) => {
    const announcementSnap = await tx.get(announcementRef);
    if (!announcementSnap.exists()) throw new Error('Announcement not found');
    const current = announcementSnap.data() as AnnouncementRecord;
    if (timestampMillis(current.updatedAt) !== input.expectedUpdatedAtMs) {
      throw new StaleAnnouncementError();
    }
    if (current.status !== input.beforeStatus) {
      throw new StaleAnnouncementError();
    }

    const privateSnap = await tx.get(privateRef);
    const existingPrivate = privateSnap.exists()
      ? (privateSnap.data() as AnnouncementPrivateRecord)
      : null;

    writeAnnouncementTriple(tx, {
      announcementId: input.announcementId,
      payload: input.payload,
      uid: input.uid,
      action: input.action,
      summary: input.summary,
      beforeStatus: input.beforeStatus,
      afterStatus: input.afterStatus,
      existingPrivate,
    });
  });
}

/** Blank publishAt → server commit time. Blank expiresAt → far-future sentinel. */
function scheduleFromInput(input: AnnouncementInput): { publishAt: Timestamp | FieldValue; expiresAt: Timestamp } {
  const publishAt = resolvePublishAtInput(input.publishAt);
  const expiresAt = resolveExpiresAtInput(input.expiresAt);
  const problem = scheduleWindowError(publishAt, expiresAt);
  if (problem) throw new Error(problem);
  return {
    publishAt: publishAt ? Timestamp.fromDate(publishAt) : serverTimestamp(),
    expiresAt: Timestamp.fromDate(expiresAt),
  };
}

async function runPublicQuery(
  build: (publishBound: Timestamp, expireBound: Timestamp) => QueryConstraint[],
  pageSize: number,
  cursor: QueryDocumentSnapshot<DocumentData> | null,
): Promise<AnnouncementPage<AnnouncementDoc>> {
  const attempt = async (skew: { publish: number; expire: number }) => {
    const nowMs = Date.now();
    const constraints = [
      ...build(Timestamp.fromMillis(nowMs - skew.publish), Timestamp.fromMillis(nowMs + skew.expire)),
      limit(pageSize),
    ];
    if (cursor) constraints.push(startAfter(cursor));
    const snap = await getDocs(query(collection(db(), ANNOUNCEMENTS), ...constraints));
    return {
      items: snap.docs.map((row) => asDoc(row.id, row.data() as AnnouncementRecord)),
      nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
    };
  };
  try {
    return await attempt(PUBLIC_QUERY_SKEW_MS);
  } catch (error) {
    if (!isPermissionDenied(error)) throw error;
    return attempt(PUBLIC_QUERY_RETRY_SKEW_MS);
  }
}

/** Live public announcements, newest publishAt first, cursor-paginated. Pinned ordering is applied client-side. */
export async function listPublicAnnouncementsPage(
  pageSize: number = ANNOUNCEMENT_QUERY_LIMITS.public,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<AnnouncementPage<AnnouncementDoc>> {
  return runPublicQuery(
    (publishBound, expireBound) => [
      where('status', '==', 'published'),
      where('publishAt', '<=', publishBound),
      where('expiresAt', '>', expireBound),
      orderBy('publishAt', 'desc'),
      orderBy('expiresAt', 'desc'),
    ],
    pageSize,
    cursor,
  );
}

/** Live public announcements in one category (Announcements page sections each page independently). */
export async function listPublicAnnouncementsByCategoryPage(
  category: AnnouncementCategory,
  pageSize: number = ANNOUNCEMENT_QUERY_LIMITS.public,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<AnnouncementPage<AnnouncementDoc>> {
  return runPublicQuery(
    (publishBound, expireBound) => [
      where('status', '==', 'published'),
      where('category', '==', category),
      where('publishAt', '<=', publishBound),
      where('expiresAt', '>', expireBound),
      orderBy('publishAt', 'desc'),
      orderBy('expiresAt', 'desc'),
    ],
    pageSize,
    cursor,
  );
}

/** Live public announcements related to one committee or group, newest first. */
export async function listGroupPublicAnnouncementsPage(
  groupId: string,
  pageSize: number = ANNOUNCEMENT_QUERY_LIMITS.public,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<AnnouncementPage<AnnouncementDoc>> {
  return runPublicQuery(
    (publishBound, expireBound) => [
      where('status', '==', 'published'),
      where('groupId', '==', groupId),
      where('publishAt', '<=', publishBound),
      where('expiresAt', '>', expireBound),
      orderBy('publishAt', 'desc'),
      orderBy('expiresAt', 'desc'),
    ],
    pageSize,
    cursor,
  );
}

/** Live pinned announcements for the homepage. */
export async function listPinnedPublicAnnouncementsPage(
  pageSize: number = ANNOUNCEMENT_QUERY_LIMITS.pinned,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<AnnouncementPage<AnnouncementDoc>> {
  return runPublicQuery(
    (publishBound, expireBound) => [
      where('status', '==', 'published'),
      where('pinned', '==', true),
      where('publishAt', '<=', publishBound),
      where('expiresAt', '>', expireBound),
      orderBy('publishAt', 'desc'),
      orderBy('expiresAt', 'desc'),
    ],
    pageSize,
    cursor,
  );
}

/** Manager list (all statuses), most recently updated first. */
export async function listManagedAnnouncementsPage(
  pageSize: number = ANNOUNCEMENT_QUERY_LIMITS.managed,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<AnnouncementPage<AnnouncementDoc>> {
  const constraints: QueryConstraint[] = [orderBy('updatedAt', 'desc'), limit(pageSize)];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), ANNOUNCEMENTS), ...constraints));
  return {
    items: snap.docs.map((row) => asDoc(row.id, row.data() as AnnouncementRecord)),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

export async function listAnnouncementAuditsPage(
  announcementId: string,
  pageSize: number = ANNOUNCEMENT_QUERY_LIMITS.audits,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<AnnouncementPage<AnnouncementAuditRecord>> {
  const constraints: QueryConstraint[] = [
    where('announcementId', '==', announcementId),
    orderBy('at', 'desc'),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), AUDITS), ...constraints));
  return {
    items: snap.docs.map((row) => row.data() as AnnouncementAuditRecord),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/** Public visitors can read only live rows; managers can read every status. */
export async function getAnnouncement(id: string): Promise<AnnouncementDoc | null> {
  const snap = await getDoc(doc(db(), ANNOUNCEMENTS, id));
  if (!snap.exists()) return null;
  return asDoc(snap.id, snap.data() as AnnouncementRecord);
}

export async function createAnnouncement(raw: unknown, uid: string): Promise<AnnouncementCommitResult<AnnouncementDoc>> {
  const input = parseAnnouncementInput(raw);
  if (input.status === 'archived') {
    throw new Error('New announcements must start as draft or published.');
  }
  const schedule = scheduleFromInput(input);
  const ref = doc(collection(db(), ANNOUNCEMENTS));
  const payload = toAnnouncementFirestorePayload(
    input,
    { createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
    schedule,
  );
  const action = announcementActionForTransition(null, payload.status);
  await commitAnnouncementCreate({
    announcementId: ref.id,
    payload: { ...payload },
    uid,
    action,
    summary: `Created “${payload.title}” as ${payload.status}.`,
    afterStatus: payload.status,
  });
  const committed = asDoc(ref.id, payload as AnnouncementRecord);
  return resolveAfterCommit(committed, () => getAnnouncement(ref.id));
}

/**
 * @param expectedUpdatedAtMs — `updatedAt` millis from the version the editor loaded.
 * Stale concurrent edits throw `StaleAnnouncementError` without writing.
 */
export async function updateAnnouncement(
  id: string,
  raw: unknown,
  uid: string,
  expectedUpdatedAtMs: number,
): Promise<AnnouncementCommitResult<AnnouncementDoc>> {
  const existing = await getAnnouncement(id);
  if (!existing) throw new Error('Announcement not found');
  if (timestampMillis(existing.updatedAt) !== expectedUpdatedAtMs) {
    throw new StaleAnnouncementError();
  }
  const input = parseAnnouncementInput(raw);
  const schedule = scheduleFromInput(input);
  const payload = toAnnouncementFirestorePayload(
    input,
    { createdAt: existing.createdAt, updatedAt: serverTimestamp() },
    schedule,
  );
  const action = announcementActionForTransition(existing.status, payload.status);
  await commitAnnouncementUpdate({
    announcementId: id,
    payload: { ...payload },
    uid,
    action,
    summary: `Updated “${payload.title}” (${existing.status} → ${payload.status}).`,
    beforeStatus: existing.status,
    afterStatus: payload.status,
    expectedUpdatedAtMs,
  });
  const committed = asDoc(id, payload as AnnouncementRecord);
  return resolveAfterCommit(committed, () => getAnnouncement(id));
}

/**
 * Publish, unpublish (→ draft), or archive without editing content.
 * Publishing keeps a future publishAt (scheduled) but moves a past one to the commit time,
 * so a draft saved last week goes live — and sorts — as of now.
 *
 * @param expectedUpdatedAtMs — version the editor loaded; stale writes are rejected.
 */
export async function setAnnouncementStatus(
  id: string,
  status: AnnouncementPublicationStatus,
  uid: string,
  expectedUpdatedAtMs: number,
): Promise<AnnouncementCommitResult<AnnouncementDoc>> {
  const existing = await getAnnouncement(id);
  if (!existing) throw new Error('Announcement not found');
  if (timestampMillis(existing.updatedAt) !== expectedUpdatedAtMs) {
    throw new StaleAnnouncementError();
  }
  const input = parseAnnouncementInput({
    title: existing.title,
    summary: existing.summary,
    body: existing.body,
    category: existing.category,
    origin: existing.origin,
    status,
    pinned: existing.pinned,
    publishAt: null,
    expiresAt: null,
    sourceUrl: existing.sourceUrl ?? null,
    sourceType: existing.sourceType ?? null,
    verificationStatus: existing.verificationStatus,
    verifiedDate: existing.verifiedDate ?? null,
    groupId: existing.groupId ?? null,
  });

  const nowMs = Date.now();
  let publishAt: unknown = existing.publishAt;
  if (status === 'published') {
    const expiresMs = timestampMillis(existing.expiresAt);
    if (expiresMs <= nowMs) {
      throw new Error('This announcement has already expired. Edit the expiration before publishing.');
    }
    if (timestampMillis(existing.publishAt) <= nowMs) publishAt = serverTimestamp();
  }

  const payload = toAnnouncementFirestorePayload(
    input,
    { createdAt: existing.createdAt, updatedAt: serverTimestamp() },
    { publishAt, expiresAt: existing.expiresAt },
  );
  const action = announcementActionForTransition(existing.status, status);
  await commitAnnouncementUpdate({
    announcementId: id,
    payload: { ...payload },
    uid,
    action,
    summary: `Set “${payload.title}” to ${status}.`,
    beforeStatus: existing.status,
    afterStatus: status,
    expectedUpdatedAtMs,
  });
  const committed = asDoc(id, payload as AnnouncementRecord);
  return resolveAfterCommit(committed, () => getAnnouncement(id));
}
