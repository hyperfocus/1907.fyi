import { beforeEach, describe, expect, it, vi } from 'vitest';

const setPersistence = vi.fn();
const getAuth = vi.fn();
const getApps = vi.fn(() => []);
const initializeApp = vi.fn(() => ({ name: 'test-app' }));
const getFirestore = vi.fn(() => ({ name: 'test-db' }));

vi.mock('firebase/app', () => ({
  getApps,
  initializeApp,
}));

vi.mock('firebase/auth', () => ({
  browserLocalPersistence: { type: 'LOCAL' },
  connectAuthEmulator: vi.fn(),
  getAuth,
  setPersistence,
}));

vi.mock('firebase/firestore', () => ({
  connectFirestoreEmulator: vi.fn(),
  getFirestore,
}));

vi.mock('../src/lib/firebase/config', () => ({
  getFirebasePublicConfig: () => ({
    apiKey: 'test',
    authDomain: 'localhost',
    projectId: 'demo-1907-fyi',
    storageBucket: 'demo.appspot.com',
    messagingSenderId: '1',
    appId: '1:1:web:test',
  }),
  FIREBASE_USE_EMULATORS: true,
  shouldUseFirebaseEmulators: () => true,
  isFirebaseConfigured: () => true,
}));

describe('auth persistence recovery', () => {
  beforeEach(() => {
    vi.resetModules();
    setPersistence.mockReset();
    getAuth.mockReset();
    getAuth.mockReturnValue({ name: 'auth' });
    setPersistence.mockResolvedValue(undefined);
  });

  it('clears a failed persistence promise so retries can recover', async () => {
    const client = await import('../src/lib/firebase/client');
    setPersistence.mockRejectedValueOnce(new Error('persist failed'));

    await expect(client.ensureAuthPersistence()).rejects.toThrow('persist failed');

    setPersistence.mockResolvedValueOnce(undefined);
    const auth = await client.ensureAuthPersistence();
    expect(auth).toEqual({ name: 'auth' });
    expect(setPersistence).toHaveBeenCalledTimes(2);
  });

  it('honors a one-shot armed persistence failure for emulator tests', async () => {
    const client = await import('../src/lib/firebase/client');
    client.armAuthPersistenceFailureForTests();
    await expect(client.ensureAuthPersistence()).rejects.toThrow('Simulated Auth persistence failure');

    setPersistence.mockResolvedValueOnce(undefined);
    const auth = await client.ensureAuthPersistence();
    expect(auth).toEqual({ name: 'auth' });
  });
});
