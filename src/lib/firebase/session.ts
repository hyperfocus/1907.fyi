import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { ensureAuthPersistence, getFirebaseAuth, getFirestoreDb } from './client';
import { isFirebaseConfigured } from './config';
import { ensureMemberProfile, getUserProfile, type UserProfile } from './profiles';
import type { SiteRole } from '../access';

export interface AuthSession {
  user: User | null;
  profile: UserProfile | null;
  role: SiteRole | null;
  configured: boolean;
}

export type AuthSessionListener = (session: AuthSession) => void;

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function authConfigured(): boolean {
  return isFirebaseConfigured();
}

export async function signInWithGoogle(): Promise<UserProfile> {
  const auth = await ensureAuthPersistence();
  const db = getFirestoreDb();
  if (!auth || !db) {
    throw new Error('Firebase Authentication is not configured.');
  }
  const result = await signInWithPopup(auth, googleProvider);
  return ensureMemberProfile(db, result.user);
}

export async function signOutCurrentUser(): Promise<void> {
  const auth = getFirebaseAuth();
  if (!auth) return;
  await signOut(auth);
}

export async function refreshProfile(uid: string): Promise<UserProfile | null> {
  const db = getFirestoreDb();
  if (!db) return null;
  return getUserProfile(db, uid);
}

export function subscribeToAuthSession(listener: AuthSessionListener): () => void {
  if (!isFirebaseConfigured()) {
    listener({ user: null, profile: null, role: null, configured: false });
    return () => undefined;
  }

  let cancelled = false;
  let unsubscribeAuth: () => void = () => undefined;

  void (async () => {
    const auth = await ensureAuthPersistence();
    const db = getFirestoreDb();
    if (!auth || !db || cancelled) {
      listener({ user: null, profile: null, role: null, configured: Boolean(auth && db) });
      return;
    }

    unsubscribeAuth = onAuthStateChanged(auth, (user) => {
      void (async () => {
        if (!user) {
          listener({ user: null, profile: null, role: null, configured: true });
          return;
        }
        try {
          const profile = await ensureMemberProfile(db, user);
          listener({ user, profile, role: profile.role, configured: true });
        } catch {
          listener({ user, profile: null, role: null, configured: true });
        }
      })();
    });
  })();

  return () => {
    cancelled = true;
    unsubscribeAuth();
  };
}
