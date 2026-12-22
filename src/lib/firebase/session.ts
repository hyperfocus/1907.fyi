import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, onSnapshot, type Unsubscribe } from 'firebase/firestore';
import {
  armAuthPersistenceFailureForTests,
  ensureAuthPersistence,
  getFirebaseAuth,
  getFirestoreDb,
  resetAuthPersistencePromise,
} from './client';
import { FIREBASE_USE_EMULATORS, isFirebaseConfigured } from './config';
import {
  ensureMemberProfile,
  getUserProfile,
  isSiteRole,
  profileFromData,
  type UserProfile,
} from './profiles';
import type { SiteRole } from '../access';
import {
  cancelOpportunityRegistration,
  createVolunteerOpportunity,
  getMyRegistration,
  getVolunteerOpportunity,
  listMyRegistrations,
  listOpportunityRegistrations,
  listPublicVolunteerOpportunities,
  registerForOpportunity,
  updateVolunteerOpportunity,
  armVolunteerSeriesFaultForTests,
  getVolunteerSeriesState,
  listPublicSeriesOccurrences,
  prepareVolunteerSeriesApproval,
  publishVolunteerSeries,
  releaseVolunteerSeriesPauseForTests,
  saveVolunteerSeries,
  setVolunteerOpportunityStatus,
  volunteerSeriesPausedForTests,
} from './volunteer-opportunities';
import {
  armVolunteerSkillsFaultForTests,
  getVolunteerSkills,
  newSkillsAttemptId,
  newSkillsProfileId,
  releaseVolunteerSkillsPauseForTests,
  saveVolunteerSkills,
  setVolunteerSkillsStatus,
  volunteerSkillsPausedForTests,
  withdrawVolunteerSkills,
} from './volunteer-skills';
import {
  armVolunteerInvitationFaultForTests,
  listMyInvitations,
  releaseVolunteerInvitationPauseForTests,
  volunteerInvitationPausedForTests,
} from './volunteer-invitations';
import { armVolunteerAttendanceFaultForTests } from './volunteer-attendance';
import {
  createAnnouncement,
  getAnnouncement,
  listManagedAnnouncementsPage,
  listPinnedPublicAnnouncementsPage,
  listPublicAnnouncementsPage,
  setAnnouncementStatus,
  updateAnnouncement,
} from './announcements';
import {
  changeUserWebsiteRole,
  getManagedUser,
  listManagedUsersPage,
  listUserRoleAuditsPage,
} from './users';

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
/** Last uid that may still own this browser's FCM device registration. */
let pushDeviceUid: string | null = null;
/**
 * Invalidates in-flight bootstrapAuthListener work when retryAuthInitialization
 * starts a new attempt. Without this, an earlier startup that is still awaiting
 * persistence can finish later and overwrite an intentional error/ready state,
 * or register a second onAuthStateChanged listener after unsubscribe.
 */
let bootstrapEpoch = 0;
let authGeneration = 0;
let unsubscribeAuth: (() => void) | null = null;
let unsubscribeProfile: Unsubscribe | null = null;
const listeners = new Set<AuthSessionListener>();

function emit(session: AuthSession): void {
  currentSession = session;
  if (typeof window !== 'undefined') {
    window.__1907AuthSession = {
      configured: session.configured,
      signedIn: Boolean(session.user),
      role: session.role,
      displayName: session.profile?.displayName ?? session.user?.displayName ?? null,
      status: session.status,
      error: session.error,
    };
  }
  for (const listener of listeners) {
    listener(session);
  }
}

function stopProfileListener(): void {
  unsubscribeProfile?.();
  unsubscribeProfile = null;
}

function failClosed(user: User | null, message: string, generation: number): void {
  if (generation !== authGeneration) return;
  stopProfileListener();
  emit({
    user,
    profile: null,
    role: null,
    configured: true,
    status: 'error',
    error: message,
  });
}

function applyValidatedProfile(user: User, profile: UserProfile | null, generation: number, missingMessage: string): void {
  if (generation !== authGeneration) return;
  if (!profile || !isSiteRole(profile.role)) {
    failClosed(user, missingMessage, generation);
    return;
  }
  emit({
    user,
    profile,
    role: profile.role,
    configured: true,
    status: 'ready',
    error: null,
  });
}

export function authConfigured(): boolean {
  return isFirebaseConfigured();
}

export function getAuthSession(): AuthSession {
  return currentSession;
}

function watchProfile(user: User, generation: number): void {
  const db = getFirestoreDb();
  if (!db) {
    failClosed(user, 'Firestore is not available.', generation);
    return;
  }

  stopProfileListener();
  unsubscribeProfile = onSnapshot(
    doc(db, 'users', user.uid),
    (snap) => {
      if (generation !== authGeneration) return;
      if (!snap.exists()) {
        failClosed(user, 'Profile is missing. Sign out and sign in again.', generation);
        return;
      }
      const profile = profileFromData(user.uid, snap.data() as Record<string, unknown>);
      applyValidatedProfile(user, profile, generation, 'Stored profile role is invalid.');
    },
    (error) => {
      failClosed(user, error.message || 'Profile listener failed.', generation);
    },
  );
}

async function loadProfileForUser(user: User, generation: number): Promise<void> {
  const db = getFirestoreDb();
  if (!db) {
    failClosed(user, 'Firestore is not available.', generation);
    return;
  }

  try {
    const profile = await ensureMemberProfile(db, user);
    applyValidatedProfile(user, profile, generation, 'Stored profile role is invalid.');
    if (generation === authGeneration && profile && isSiteRole(profile.role)) {
      watchProfile(user, generation);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Profile initialization failed.';
    failClosed(user, message, generation);
  }
}

async function bootstrapAuthListener(epoch: number): Promise<void> {
  if (epoch !== bootstrapEpoch) return;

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
  if (epoch !== bootstrapEpoch) return;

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

  if (epoch !== bootstrapEpoch) return;
  unsubscribeAuth?.();
  stopProfileListener();
  if (epoch !== bootstrapEpoch) return;

  unsubscribeAuth = onAuthStateChanged(auth, (user) => {
    const generation = ++authGeneration;
    stopProfileListener();
    const previousPushUid = pushDeviceUid;
    if (!user) {
      pushDeviceUid = null;
      // Cross-tab / external sign-out: drop the stale memory mirror and re-read
      // durable auth. Do not clear IndexedDB here — another tab may already hold
      // a newer enrollment.
      void import('./push-delivery-auth')
        .then(({ discardPushDeliveryAuthMemory, refreshPushDeliveryAuthFromDurable }) => {
          if (generation !== authGeneration) return;
          discardPushDeliveryAuthMemory();
          return refreshPushDeliveryAuthFromDurable();
        })
        .catch(() => undefined);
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
    void import('./notification-session')
      .then(async ({ beginDetachCurrentDeviceFromAccount, flushPendingPushDetach }) => {
        if (generation !== authGeneration) return;
        await flushPendingPushDetach();
        if (generation !== authGeneration) return;
        if (previousPushUid && previousPushUid !== user.uid) {
          // Do not await network cleanup on account switch; UI must clear immediately.
          beginDetachCurrentDeviceFromAccount(previousPushUid);
        }
      })
      .catch(() => undefined);
    // Account present: resync delivery auth from durable store (may be empty until enroll).
    void import('./push-delivery-auth')
      .then(({ refreshPushDeliveryAuthFromDurable }) => {
        if (generation !== authGeneration) return;
        return refreshPushDeliveryAuthFromDurable();
      })
      .catch(() => undefined);
    pushDeviceUid = user.uid;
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
    const epoch = bootstrapEpoch;
    bootstrapPromise = bootstrapAuthListener(epoch)
      .catch((error: unknown) => {
        if (epoch !== bootstrapEpoch) return;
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
        if (epoch === bootstrapEpoch) {
          bootstrapped = true;
        }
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
  if (!isSiteRole(profile.role)) {
    throw new Error('Stored profile role is invalid.');
  }
  return profile;
}

/**
 * Emulator-only Google credential sign-in for browser integration tests.
 * Rejected when not connected to the Auth emulator.
 */
export async function signInWithEmulatorGoogle(email: string, displayName = 'Test Member'): Promise<UserProfile> {
  if (!FIREBASE_USE_EMULATORS) {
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
  const profile = await ensureMemberProfile(db, result.user);
  if (!isSiteRole(profile.role)) {
    throw new Error('Stored profile role is invalid.');
  }
  return profile;
}

export async function signOutCurrentUser(): Promise<void> {
  const auth = getFirebaseAuth();
  const previousUid = auth?.currentUser?.uid ?? currentSession?.user?.uid ?? null;
  authGeneration += 1;
  pushDeviceUid = null;
  stopProfileListener();
  // Persist pending push detach synchronously, then sign out immediately.
  // Network cleanup must not block logout while offline.
  let cleanup: Promise<void> = Promise.resolve();
  try {
    const { beginDetachCurrentDeviceFromAccount } = await import('./notification-session');
    cleanup = beginDetachCurrentDeviceFromAccount(previousUid).cleanup;
  } catch {
    // Continue signing out even if detach bootstrap fails.
  }
  if (!auth) {
    emit({
      user: null,
      profile: null,
      role: null,
      configured: isFirebaseConfigured(),
      status: 'ready',
      error: null,
    });
    void cleanup.catch(() => undefined);
    return;
  }
  await signOut(auth);
  emit({
    user: null,
    profile: null,
    role: null,
    configured: true,
    status: 'ready',
    error: null,
  });
  void cleanup.catch(() => undefined);
}

/** Reload the signed-in profile (for role changes applied out-of-band). */
export async function refreshAuthProfile(): Promise<UserProfile | null> {
  const user = currentSession.user ?? getFirebaseAuth()?.currentUser ?? null;
  if (!user) return null;
  const db = getFirestoreDb();
  if (!db) {
    failClosed(user, 'Firestore is not available.', authGeneration);
    return null;
  }
  const generation = ++authGeneration;
  stopProfileListener();
  try {
    const profile = await getUserProfile(db, user.uid);
    applyValidatedProfile(user, profile, generation, 'Profile is missing or invalid. Sign out and sign in again.');
    if (generation === authGeneration && profile && isSiteRole(profile.role)) {
      watchProfile(user, generation);
    }
    return profile && isSiteRole(profile.role) ? profile : null;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Profile refresh failed.';
    failClosed(user, message, generation);
    return null;
  }
}

export async function retryAuthInitialization(): Promise<void> {
  bootstrapEpoch += 1;
  bootstrapped = false;
  bootstrapPromise = null;
  unsubscribeAuth?.();
  unsubscribeAuth = null;
  stopProfileListener();
  resetAuthPersistencePromise();
  authGeneration += 1;
  await ensureBootstrapped();
}

declare global {
  interface Window {
    __1907TestAuth?: {
      signInWithEmulatorGoogle: typeof signInWithEmulatorGoogle;
      signOutCurrentUser: typeof signOutCurrentUser;
      refreshAuthProfile: typeof refreshAuthProfile;
      retryAuthInitialization: typeof retryAuthInitialization;
      armAuthPersistenceFailureForTests: typeof armAuthPersistenceFailureForTests;
      getAuthSession: typeof getAuthSession;
      createVolunteerOpportunity: typeof createVolunteerOpportunity;
      updateVolunteerOpportunity: typeof updateVolunteerOpportunity;
      getVolunteerOpportunity: typeof getVolunteerOpportunity;
      getMyRegistration: typeof getMyRegistration;
      listMyRegistrations: typeof listMyRegistrations;
      listPublicVolunteerOpportunities: typeof listPublicVolunteerOpportunities;
      listOpportunityRegistrations: typeof listOpportunityRegistrations;
      registerForOpportunity: typeof registerForOpportunity;
      cancelOpportunityRegistration: typeof cancelOpportunityRegistration;
      setVolunteerOpportunityStatus?: typeof setVolunteerOpportunityStatus;
      saveVolunteerSeries?: typeof saveVolunteerSeries;
      publishVolunteerSeries?: typeof publishVolunteerSeries;
      getVolunteerSeriesState?: typeof getVolunteerSeriesState;
      listPublicSeriesOccurrences?: typeof listPublicSeriesOccurrences;
      armVolunteerSeriesFaultForTests?: typeof armVolunteerSeriesFaultForTests;
      volunteerSeriesPausedForTests?: typeof volunteerSeriesPausedForTests;
      releaseVolunteerSeriesPauseForTests?: typeof releaseVolunteerSeriesPauseForTests;
      prepareVolunteerSeriesApproval?: typeof prepareVolunteerSeriesApproval;
      getVolunteerSkills?: typeof getVolunteerSkills;
      armVolunteerSkillsFaultForTests?: typeof armVolunteerSkillsFaultForTests;
      volunteerSkillsPausedForTests?: typeof volunteerSkillsPausedForTests;
      releaseVolunteerSkillsPauseForTests?: typeof releaseVolunteerSkillsPauseForTests;
      saveVolunteerSkills?: typeof saveVolunteerSkills;
      setVolunteerSkillsStatus?: typeof setVolunteerSkillsStatus;
      withdrawVolunteerSkills?: typeof withdrawVolunteerSkills;
      newSkillsProfileId?: typeof newSkillsProfileId;
      newSkillsAttemptId?: typeof newSkillsAttemptId;
      listMyInvitations?: typeof listMyInvitations;
      armVolunteerInvitationFaultForTests?: typeof armVolunteerInvitationFaultForTests;
      volunteerInvitationPausedForTests?: typeof volunteerInvitationPausedForTests;
      releaseVolunteerInvitationPauseForTests?: typeof releaseVolunteerInvitationPauseForTests;
      armVolunteerAttendanceFaultForTests?: typeof armVolunteerAttendanceFaultForTests;
      createAnnouncement: typeof createAnnouncement;
      updateAnnouncement: typeof updateAnnouncement;
      setAnnouncementStatus: typeof setAnnouncementStatus;
      getAnnouncement: typeof getAnnouncement;
      listManagedAnnouncements: (limit?: number) => Promise<Awaited<ReturnType<typeof listManagedAnnouncementsPage>>['items']>;
      listPublicAnnouncements: (limit?: number) => Promise<Awaited<ReturnType<typeof listPublicAnnouncementsPage>>['items']>;
      listPinnedPublicAnnouncements: () => Promise<Awaited<ReturnType<typeof listPinnedPublicAnnouncementsPage>>['items']>;
      /** Admin page reads go through these when present so tests can force refresh failures. */
      listManagedAnnouncementsPage?: typeof listManagedAnnouncementsPage;
      listManagedUsersPage?: typeof listManagedUsersPage;
      getManagedUser?: typeof getManagedUser;
      listUserRoleAuditsPage?: typeof listUserRoleAuditsPage;
      changeUserWebsiteRole?: typeof changeUserWebsiteRole;
      /** My 1907 / Save control hooks for delayed reads and partial section failures. */
      listSavedItemsPage?: (
        uid: string,
        pageSize?: number,
        cursor?: unknown,
      ) => Promise<{ items: Array<Record<string, unknown> & { id: string }>; nextCursor: unknown }>;
      listPublicCalendarEvents?: () => Promise<unknown[]>;
      isItemSaved?: (
        uid: string,
        type: string,
        sourceId: string,
        occurrenceId?: string | null,
      ) => Promise<boolean>;
    };
  }
}

if (typeof window !== 'undefined' && FIREBASE_USE_EMULATORS) {
  window.__1907TestAuth = {
    signInWithEmulatorGoogle,
    signOutCurrentUser,
    refreshAuthProfile,
    retryAuthInitialization,
    armAuthPersistenceFailureForTests,
    getAuthSession,
    createVolunteerOpportunity,
    updateVolunteerOpportunity,
    getVolunteerOpportunity,
    getMyRegistration,
    listMyRegistrations,
    listPublicVolunteerOpportunities,
    listOpportunityRegistrations,
    registerForOpportunity,
    cancelOpportunityRegistration,
    setVolunteerOpportunityStatus,
    saveVolunteerSeries,
    publishVolunteerSeries,
    getVolunteerSeriesState,
    listPublicSeriesOccurrences,
    armVolunteerSeriesFaultForTests,
    volunteerSeriesPausedForTests,
    releaseVolunteerSeriesPauseForTests,
    prepareVolunteerSeriesApproval,
    getVolunteerSkills,
    armVolunteerSkillsFaultForTests,
    volunteerSkillsPausedForTests,
    releaseVolunteerSkillsPauseForTests,
    saveVolunteerSkills,
    setVolunteerSkillsStatus,
    withdrawVolunteerSkills,
    newSkillsProfileId,
    newSkillsAttemptId,
    listMyInvitations,
    armVolunteerInvitationFaultForTests,
    volunteerInvitationPausedForTests,
    releaseVolunteerInvitationPauseForTests,
    armVolunteerAttendanceFaultForTests,
    createAnnouncement,
    updateAnnouncement,
    setAnnouncementStatus,
    getAnnouncement,
    listManagedAnnouncements: async (limit) => (await listManagedAnnouncementsPage(limit)).items,
    listPublicAnnouncements: async (limit) => (await listPublicAnnouncementsPage(limit)).items,
    listPinnedPublicAnnouncements: async () => (await listPinnedPublicAnnouncementsPage()).items,
    listManagedAnnouncementsPage,
    listManagedUsersPage,
    getManagedUser,
    listUserRoleAuditsPage,
    changeUserWebsiteRole,
  };
}
