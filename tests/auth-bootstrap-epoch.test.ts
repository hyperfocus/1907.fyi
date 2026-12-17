import { beforeEach, describe, expect, it, vi } from 'vitest';

const ensureAuthPersistence = vi.fn();
const resetAuthPersistencePromise = vi.fn();
const armAuthPersistenceFailureForTests = vi.fn();
const getFirebaseAuth = vi.fn(() => null);
const getFirestoreDb = vi.fn(() => ({ name: 'db' }));
const onAuthStateChanged = vi.fn((_auth: unknown, callback: (user: null) => void) => {
  callback(null);
  return () => undefined;
});

vi.mock('../src/lib/firebase/client', () => ({
  ensureAuthPersistence,
  resetAuthPersistencePromise,
  armAuthPersistenceFailureForTests,
  getFirebaseAuth,
  getFirestoreDb,
}));

vi.mock('../src/lib/firebase/config', () => ({
  FIREBASE_USE_EMULATORS: true,
  isFirebaseConfigured: () => true,
}));

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {
    setCustomParameters() {
      return undefined;
    }
  },
  onAuthStateChanged,
  signInWithCredential: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  onSnapshot: vi.fn(),
}));

describe('auth bootstrap epoch', () => {
  beforeEach(() => {
    vi.resetModules();
    ensureAuthPersistence.mockReset();
    resetAuthPersistencePromise.mockReset();
    onAuthStateChanged.mockClear();
    getFirestoreDb.mockReturnValue({ name: 'db' });
  });

  it('ignores a superseded bootstrap so a later retry can keep its error state', async () => {
    let releaseFirstPersistence: (() => void) | undefined;
    const firstPersistence = new Promise<void>((resolve) => {
      releaseFirstPersistence = resolve;
    });

    ensureAuthPersistence
      .mockImplementationOnce(async () => {
        await firstPersistence;
        return { name: 'auth' };
      })
      .mockRejectedValueOnce(new Error('Simulated Auth persistence failure'));

    const session = await import('../src/lib/firebase/session');
    const statuses: string[] = [];
    session.subscribeToAuthSession((current) => {
      statuses.push(current.status);
    });

    await vi.waitFor(() => {
      expect(statuses).toContain('initializing');
      expect(ensureAuthPersistence).toHaveBeenCalledTimes(1);
    });

    await session.retryAuthInitialization();
    expect(session.getAuthSession().status).toBe('error');
    expect(session.getAuthSession().error).toMatch(/Simulated Auth persistence failure/);
    expect(ensureAuthPersistence).toHaveBeenCalledTimes(2);

    releaseFirstPersistence?.();
    await firstPersistence;
    await Promise.resolve();
    await Promise.resolve();

    expect(session.getAuthSession().status).toBe('error');
    expect(session.getAuthSession().error).toMatch(/Simulated Auth persistence failure/);
    expect(onAuthStateChanged).not.toHaveBeenCalled();
  });
});
