import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { ensureAuthPersistence, getFirebaseAuth, getFirestoreDb } from './client';
import { isFirebaseConfigured, shouldUseFirebaseEmulators } from './config';
import { ensureMemberProfile, getUserProfile, type UserProfile } from './profiles';
import type { SiteRole } from '../access';

export type AuthStatus = 'idle' | 'initializing' | 'ready' | 'error';

export interface AuthSession {
  user: User | null;
  profile: UserProfile | null;
  role: SiteRole | null;
  configured: boolean;
  status: AuthStatus;
  error: string | null;
}

export type AuthSessionListener = (session: AuthSession) => void;

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

const unconfiguredSession = (): AuthSession => ({
  user: null,
  profile: null,
  role: null,
  configured: false,
  status: 'ready',
  error: null,
});

let currentSession: AuthSession = unconfiguredSession();
let bootstrapped = false;
let bootstrapPromise: Promise<void> | null = null;
let authGeneration = 0;
let unsubscribeAuth: (() => void) | null = null;
const listeners = new Set<AuthSessionListener>();

function emit(session: AuthSession): void {
  currentSession = session;
  window.__1907AuthSession = {
    configured: session.configured,
    signedIn: Boolean(session.user),
    role: session.role,
    displayName: session.profile?.displayName ?? session.user?.displayName ?? null,
    status: session.status,
  };
  for (const listener of listeners) {
    listener(session);
  }
}

export function authConfigured(): boolean {
  return isFirebaseConfigured();
}

export function getAuthSession(): AuthSession {
  return currentSession;
}

async function loadProfileForUser(user: User, generation: number): Promise<void> {
  const db = getFirestoreDb();
  if (!db) {
    if (generation !== authGeneration) return;
    emit({
      user,
      profile: null,
      role: null,
      configured: true,
      status: 'error',
      error: 'Firestore is not available.',
    });
    return;
  }

  try {
    const profile = await ensureMemberProfile(db, user);
    if (generation !== authGeneration) return;
    emit({
      user,
      profile,
      role: profile.role,
      configured: true,
      status: 'ready',
      error: null,
    });
  } catch (error) {
    if (generation !== authGeneration) return;
    const message = error instanceof Error ? error.message : 'Profile initialization failed.';
    emit({
      user,
      profile: null,
      role: null,
      configured: true,
      status: 'error',
      error: message,
    });
  }
}

async function bootstrapAuthListener(): Promise<void> {
  if (!isFirebaseConfigured()) {
    emit(unconfiguredSession());
    return;
  }

  emit({
    user: null,
    profile: null,
    role: null,
    configured: true,
    status: 'initializing',
    error: null,
  });

  const auth = await ensureAuthPersistence();
  const db = getFirestoreDb();
  if (!auth || !db) {
    emit({
      user: null,
      profile: null,
      role: null,
      configured: false,
      status: 'error',
      error: 'Firebase client failed to initialize.',
    });
    return;
  }

  unsubscribeAuth?.();
  unsubscribeAuth = onAuthStateChanged(auth, (user) => {
    const generation = ++authGeneration;
    if (!user) {
      emit({
        user: null,
        profile: null,
        role: null,
        configured: true,
        status: 'ready',
        error: null,
      });
      return;
    }
    emit({
      user,
      profile: null,
      role: null,
      configured: true,
      status: 'initializing',
      error: null,
    });
    void loadProfileForUser(user, generation);
  });
}

function ensureBootstrapped(): Promise<void> {
  if (bootstrapped) return Promise.resolve();
  if (!bootstrapPromise) {
    bootstrapPromise = bootstrapAuthListener()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : 'Authentication failed to start.';
        emit({
          user: null,
          profile: null,
          role: null,
          configured: isFirebaseConfigured(),
          status: 'error',
          error: message,
        });
      })
      .finally(() => {
        bootstrapped = true;
      });
  }
  return bootstrapPromise;
}

/** Single shared session subscription for account controls and admin gates. */
export function subscribeToAuthSession(listener: AuthSessionListener): () => void {
  listeners.add(listener);
  listener(currentSession);
  void ensureBootstrapped();
  return () => {
    listeners.delete(listener);
  };
}

export async function signInWithGoogle(): Promise<UserProfile> {
  await ensureBootstrapped();
  const auth = await ensureAuthPersistence();
  const db = getFirestoreDb();
  if (!auth || !db) {
    throw new Error('Firebase Authentication is not configured.');
  }
  const result = await signInWithPopup(auth, googleProvider);
  const profile = await ensureMemberProfile(db, result.user);
  // onAuthStateChanged will refresh listeners; return profile for immediate callers.
  return profile;
}

/**
 * Emulator-only Google credential sign-in for browser integration tests.
 * Rejected when not connected to the Auth emulator.
 */
export async function signInWithEmulatorGoogle(email: string, displayName = 'Test Member'): Promise<UserProfile> {
  if (!shouldUseFirebaseEmulators()) {
    throw new Error('Emulator Google sign-in is only available when PUBLIC_FIREBASE_USE_EMULATORS=true.');
  }
  await ensureBootstrapped();
  const auth = await ensureAuthPersistence();
  const db = getFirestoreDb();
  if (!auth || !db) {
    throw new Error('Firebase Authentication is not configured.');
  }

  const sub = email.replace(/[^a-zA-Z0-9]/g, '_');
  const credential = GoogleAuthProvider.credential(
    JSON.stringify({
      sub,
      email,
      email_verified: true,
      name: displayName,
    }),
  );
  const result = await signInWithCredential(auth, credential);
  return ensureMemberProfile(db, result.user);
}

export async function signOutCurrentUser(): Promise<void> {
  const auth = getFirebaseAuth();
  if (!auth) {
    authGeneration += 1;
    emit({
      user: null,
      profile: null,
      role: null,
      configured: isFirebaseConfigured(),
      status: 'ready',
      error: null,
    });
    return;
  }
  authGeneration += 1;
  await signOut(auth);
  // onAuthStateChanged emits the signed-out session; force a ready empty state if it lags.
  emit({
    user: null,
    profile: null,
    role: null,
    configured: true,
    status: 'ready',
    error: null,
  });
}

/** Reload the signed-in profile (for role changes applied out-of-band). */
export async function refreshAuthProfile(): Promise<UserProfile | null> {
  const user = currentSession.user ?? getFirebaseAuth()?.currentUser ?? null;
  if (!user) return null;
  const db = getFirestoreDb();
  if (!db) return null;
  const generation = ++authGeneration;
  const profile = await getUserProfile(db, user.uid);
  if (generation !== authGeneration) return profile;
  emit({
    user,
    profile,
    role: profile?.role ?? null,
    configured: true,
    status: profile ? 'ready' : 'error',
    error: profile ? null : 'Profile is missing. Sign out and sign in again.',
  });
  return profile;
}

export async function retryAuthInitialization(): Promise<void> {
  bootstrapped = false;
  bootstrapPromise = null;
  unsubscribeAuth?.();
  unsubscribeAuth = null;
  authGeneration += 1;
  await ensureBootstrapped();
}

declare global {
  interface Window {
    __1907TestAuth?: {
      signInWithEmulatorGoogle: typeof signInWithEmulatorGoogle;
      signOutCurrentUser: typeof signOutCurrentUser;
      refreshAuthProfile: typeof refreshAuthProfile;
      getAuthSession: typeof getAuthSession;
    };
  }
}

if (typeof window !== 'undefined' && shouldUseFirebaseEmulators()) {
  window.__1907TestAuth = {
    signInWithEmulatorGoogle,
    signOutCurrentUser,
    refreshAuthProfile,
    getAuthSession,
  };
}
