import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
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
  };
}

export async function getUserProfile(db: Firestore, uid: string): Promise<UserProfile | null> {
  const snap = await getDoc(doc(db, 'users', uid));
  if (!snap.exists()) return null;
  return profileFromData(uid, snap.data() as Record<string, unknown>);
}

/**
 * Creates a member profile on first sign-in. Role is always `member`.
 * Existing profiles are returned unchanged (no privilege elevation).
 */
export async function ensureMemberProfile(db: Firestore, user: User): Promise<UserProfile> {
  const ref = doc(db, 'users', user.uid);
  const existing = await getDoc(ref);
  if (existing.exists()) {
    const profile = profileFromData(user.uid, existing.data() as Record<string, unknown>);
    if (!profile) {
      throw new Error('Stored profile is invalid.');
    }
    return profile;
  }

  const email = user.email ?? '';
  if (!email) {
    throw new Error('A Google account email is required.');
  }

  const payload = {
    uid: user.uid,
    email,
    displayName: user.displayName?.trim() || email.split('@')[0] || 'Member',
    photoURL: user.photoURL ?? null,
    role: 'member' as const,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  await setDoc(ref, payload);
  return {
    ...payload,
    createdAt: null,
    updatedAt: null,
  };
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
