import {
  doc,
  getDoc,
  runTransaction,
  serverTimestamp,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { siteRoles, type SiteRole } from '../access';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string | null;
  role: SiteRole;
  createdAt: unknown;
  updatedAt: unknown;
  /** Present after an in-portal role change; optional for older profiles. */
  lastRoleAuditId?: string | null;
}

export function isSiteRole(value: unknown): value is SiteRole {
  return typeof value === 'string' && (siteRoles as readonly string[]).includes(value);
}

export function profileFromData(uid: string, data: Record<string, unknown>): UserProfile | null {
  if (!isSiteRole(data.role)) return null;
  if (typeof data.email !== 'string' || typeof data.displayName !== 'string') return null;
  return {
    uid: typeof data.uid === 'string' ? data.uid : uid,
    email: data.email,
    displayName: data.displayName,
    photoURL: typeof data.photoURL === 'string' ? data.photoURL : null,
    role: data.role,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    lastRoleAuditId: typeof data.lastRoleAuditId === 'string' ? data.lastRoleAuditId : null,
  };
}

export async function getUserProfile(db: Firestore, uid: string): Promise<UserProfile | null> {
  const snap = await getDoc(doc(db, 'users', uid));
  if (!snap.exists()) return null;
  return profileFromData(uid, snap.data() as Record<string, unknown>);
}

/**
 * Creates a member profile on first sign-in. Role is always `member`.
 * Uses a transaction so concurrent first sign-ins cannot race into duplicate writes
 * or privilege elevation. Existing profiles are returned unchanged.
 */
export async function ensureMemberProfile(db: Firestore, user: User): Promise<UserProfile> {
  const email = user.email ?? '';
  if (!email) {
    throw new Error('A Google account email is required.');
  }

  const ref = doc(db, 'users', user.uid);
  const displayName = user.displayName?.trim() || email.split('@')[0] || 'Member';
  const photoURL = user.photoURL ?? null;

  const profile = await runTransaction(db, async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists()) {
      const parsed = profileFromData(user.uid, existing.data() as Record<string, unknown>);
      if (!parsed) {
        throw new Error('Stored profile is invalid.');
      }
      return parsed;
    }

    const payload = {
      uid: user.uid,
      email,
      displayName,
      photoURL,
      role: 'member' as const,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    tx.set(ref, payload);
    return {
      ...payload,
      createdAt: null,
      updatedAt: null,
    } satisfies UserProfile;
  });

  return profile;
}

export async function updateOwnDisplayName(
  db: Firestore,
  uid: string,
  displayName: string,
): Promise<void> {
  const trimmed = displayName.trim();
  if (!trimmed) throw new Error('Display name is required.');
  await updateDoc(doc(db, 'users', uid), {
    displayName: trimmed,
    updatedAt: serverTimestamp(),
  });
}
