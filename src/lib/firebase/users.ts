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
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  isAssignableWebsiteRole,
  type AssignableWebsiteRole,
  type SiteRole,
} from '../access';
import type { ManagedUserProfile, UserListSort, UserRoleAuditRecord } from '../users/types';
import { USER_PAGE_SIZE } from '../users/types';
import { FIREBASE_USE_EMULATORS } from './config';
import { resolveAfterCommit } from './after-commit';
import { getFirestoreDb } from './client';
import { profileFromData, type UserProfile } from './profiles';
import { assertOperationalMutationsAllowed } from './write-env';

const USERS = 'users';
const ROLE_AUDITS = 'userRoleAudits';

export const USER_QUERY_LIMITS = {
  managed: USER_PAGE_SIZE,
  audits: 40,
} as const;

export type UserPage<T> = {
  items: T[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
};

export type UserRoleCommitResult = {
  value: ManagedUserProfile;
  refreshError?: string;
};

export class StaleUserRoleError extends Error {
  readonly code = 'user-role-stale';

  constructor(message = 'This account changed since you opened it.') {
    super(message);
    this.name = 'StaleUserRoleError';
  }
}

export function isStaleUserRoleError(error: unknown): error is StaleUserRoleError {
  return (
    error instanceof StaleUserRoleError ||
    Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'user-role-stale')
  );
}

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function timestampMillis(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (value && typeof value === 'object' && typeof (value as { toMillis?: () => number }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis();
  }
  if (typeof value === 'number') return value;
  return Number.NaN;
}

function newAuditId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `role_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function asManaged(profile: UserProfile): ManagedUserProfile {
  return {
    uid: profile.uid,
    email: profile.email,
    displayName: profile.displayName,
    photoURL: profile.photoURL,
    role: profile.role,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    lastRoleAuditId: profile.lastRoleAuditId ?? null,
  };
}

function sortConstraints(sort: UserListSort): QueryConstraint[] {
  switch (sort) {
    case 'displayName-desc':
      return [orderBy('displayName', 'desc')];
    case 'createdAt-asc':
      return [orderBy('createdAt', 'asc')];
    case 'createdAt-desc':
      return [orderBy('createdAt', 'desc')];
    case 'displayName-asc':
    default:
      return [orderBy('displayName', 'asc')];
  }
}

/** Administrator-only paged profile list. Search is applied in the UI to loaded rows. */
export async function listManagedUsersPage(
  options: {
    pageSize?: number;
    cursor?: QueryDocumentSnapshot<DocumentData> | null;
    role?: SiteRole | '';
    sort?: UserListSort;
  } = {},
): Promise<UserPage<ManagedUserProfile>> {
  const pageSize = options.pageSize ?? USER_QUERY_LIMITS.managed;
  const sort = options.sort ?? 'displayName-asc';
  const constraints: QueryConstraint[] = [];
  if (options.role) constraints.push(where('role', '==', options.role));
  constraints.push(...sortConstraints(sort), limit(pageSize));
  if (options.cursor) constraints.push(startAfter(options.cursor));

  const snap = await getDocs(query(collection(db(), USERS), ...constraints));
  return {
    items: snap.docs
      .map((row) => {
        const parsed = profileFromData(row.id, row.data() as Record<string, unknown>);
        return parsed ? asManaged(parsed) : null;
      })
      .filter((row): row is ManagedUserProfile => Boolean(row)),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/** Administrator-only: the registered account with exactly this sign-in email, if any. */
export async function findManagedUserByEmail(email: string): Promise<ManagedUserProfile | null> {
  const wanted = email.trim();
  if (!wanted) return null;
  const snap = await getDocsFromServer(query(collection(db(), USERS), where('email', '==', wanted), limit(2)));
  const rows = snap.docs
    .map((row) => profileFromData(row.id, row.data() as Record<string, unknown>))
    .filter((row): row is UserProfile => Boolean(row));
  return rows.length === 1 ? asManaged(rows[0]!) : null;
}

/** Server-only profile read for privileged decisions; a cached profile is never used. */
export async function getManagedUserFromServer(uid: string): Promise<ManagedUserProfile | null> {
  const snap = await getDocFromServer(doc(db(), USERS, uid));
  if (!snap.exists()) return null;
  const parsed = profileFromData(snap.id, snap.data() as Record<string, unknown>);
  return parsed ? asManaged(parsed) : null;
}

export async function getManagedUser(uid: string): Promise<ManagedUserProfile | null> {
  const snap = await getDoc(doc(db(), USERS, uid));
  if (!snap.exists()) return null;
  const parsed = profileFromData(snap.id, snap.data() as Record<string, unknown>);
  return parsed ? asManaged(parsed) : null;
}

export async function listUserRoleAuditsPage(
  targetUid: string,
  pageSize: number = USER_QUERY_LIMITS.audits,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<UserPage<UserRoleAuditRecord & { id: string }>> {
  const constraints: QueryConstraint[] = [
    where('targetUid', '==', targetUid),
    orderBy('at', 'desc'),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(collection(db(), ROLE_AUDITS), ...constraints));
  return {
    items: snap.docs.map((row) => ({ id: row.id, ...(row.data() as UserRoleAuditRecord) })),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

/**
 * Change a non-administrator website role. Rejects self-changes, administrator targets,
 * and stale concurrent edits. Writes profile + audit in one transaction.
 */
export async function changeUserWebsiteRole(input: {
  targetUid: string;
  actorUid: string;
  nextRole: AssignableWebsiteRole;
  reason: string;
  expectedUpdatedAtMs: number;
  expectedRole: SiteRole;
}): Promise<UserRoleCommitResult> {
  assertOperationalMutationsAllowed('User role');
  const reason = input.reason.trim();
  if (reason.length < 3) throw new Error('Enter a short administrative reason (at least 3 characters).');
  if (reason.length > 500) throw new Error('Keep the administrative reason under 500 characters.');
  if (input.targetUid === input.actorUid) {
    throw new Error('You cannot change your own website role.');
  }
  if (!isAssignableWebsiteRole(input.nextRole)) {
    throw new Error('That website role cannot be assigned here.');
  }
  if (!isAssignableWebsiteRole(input.expectedRole)) {
    throw new Error('Administrator accounts stay read-only in this tool.');
  }
  if (input.expectedRole === input.nextRole) {
    throw new Error('Choose a different website role before saving.');
  }

  const userRef = doc(db(), USERS, input.targetUid);
  const auditId = newAuditId();
  const auditRef = doc(db(), ROLE_AUDITS, auditId);

  let committed: ManagedUserProfile | null = null;

  await runTransaction(db(), async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists()) throw new Error('Website account not found.');
    const current = profileFromData(snap.id, snap.data() as Record<string, unknown>);
    if (!current) throw new Error('Stored profile is invalid.');

    if (timestampMillis(current.updatedAt) !== input.expectedUpdatedAtMs) {
      throw new StaleUserRoleError();
    }
    if (current.role !== input.expectedRole) {
      throw new StaleUserRoleError();
    }
    if (current.role === 'administrator' || !isAssignableWebsiteRole(current.role)) {
      throw new Error('Administrator accounts stay read-only in this tool.');
    }
    if (current.role === input.nextRole) {
      throw new Error('Choose a different website role before saving.');
    }

    const now = serverTimestamp();
    tx.set(auditRef, {
      targetUid: input.targetUid,
      byUid: input.actorUid,
      beforeRole: current.role,
      afterRole: input.nextRole,
      reason,
      at: now,
    } satisfies Omit<UserRoleAuditRecord, 'at'> & { at: unknown });

    tx.update(userRef, {
      role: input.nextRole,
      updatedAt: now,
      lastRoleAuditId: auditId,
    });

    committed = {
      ...current,
      role: input.nextRole,
      updatedAt: null,
      lastRoleAuditId: auditId,
    };
  });

  if (!committed) throw new Error('Role change did not commit.');
  return resolveAfterCommit(committed, async () => {
    if (FIREBASE_USE_EMULATORS && typeof window !== 'undefined') {
      const hook = window.__1907TestAuth?.getManagedUser;
      if (hook) return hook(input.targetUid);
    }
    return getManagedUser(input.targetUid);
  });
}
