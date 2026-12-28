import type { App } from 'firebase-admin/app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseSessionProvider } from './session.js';

const state = vi.hoisted(() => ({
  apps: new Map<string, { name: string }>(),
  created: 0,
  sign: async (): Promise<string> => 'custom-token',
  deleteDelay: async (): Promise<void> => undefined,
}));

vi.mock('firebase/app', () => ({
  initializeApp: (_config: unknown, name: string) => {
    if (state.apps.has(name)) throw new Error('duplicate app');
    const app = { name };
    state.apps.set(name, app);
    state.created += 1;
    return app;
  },
  deleteApp: async (app: { name: string }) => {
    await state.deleteDelay();
    if (state.apps.get(app.name) === app) state.apps.delete(app.name);
  },
}));
vi.mock('firebase/auth', () => ({
  connectAuthEmulator: () => undefined,
  inMemoryPersistence: {},
  initializeAuth: () => ({}),
  signInWithCustomToken: async () => undefined,
}));
vi.mock('firebase/firestore', () => ({
  connectFirestoreEmulator: () => undefined,
  initializeFirestore: (app: { name: string }) => ({ app }),
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ createCustomToken: () => state.sign() }),
}));

const principal = { memberUid: 'member', grantId: 'grant', scopes: ['calendar.read'] };

beforeEach(() => {
  state.apps.clear();
  state.created = 0;
  state.sign = async () => 'custom-token';
  state.deleteDelay = async () => undefined;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('Firebase member sessions', () => {
  it('shares one initialization among concurrent requests and recreates an idle session', async () => {
    let now = 0;
    const provider = new FirebaseSessionProvider({} as App, { apiKey: 'key', projectId: 'demo' }, () => now);
    const [a, b, c] = await Promise.all([provider.firestore(principal), provider.firestore(principal), provider.firestore(principal)]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(state.created).toBe(1);

    now = 21 * 60 * 1000;
    const [d, e] = await Promise.all([provider.firestore(principal), provider.firestore(principal)]);
    expect(d).not.toBe(a);
    expect(d).toBe(e);
    expect(state.created).toBe(2);
  });

  it('cleans up a failed initialization once and allows a later retry', async () => {
    const provider = new FirebaseSessionProvider({} as App, { apiKey: 'key', projectId: 'demo' });
    state.sign = async () => {
      throw new Error('signing unavailable');
    };
    const failed = await Promise.allSettled([provider.firestore(principal), provider.firestore(principal), provider.firestore(principal)]);
    expect(failed.every((result) => result.status === 'rejected')).toBe(true);
    expect(state.created).toBe(1);
    expect(state.apps.size).toBe(0);

    state.sign = async () => 'custom-token';
    const [a, b] = await Promise.all([provider.firestore(principal), provider.firestore(principal)]);
    expect(a).toBe(b);
    expect(state.created).toBe(2);
    expect(await provider.firestore(principal)).toBe(a);
  });

  it('does not let a late failure from an evicted session remove its replacement', async () => {
    const provider = new FirebaseSessionProvider({} as App, { apiKey: 'key', projectId: 'demo' });
    let rejectOld!: (error: Error) => void;
    state.sign = () =>
      new Promise<string>((_, reject) => {
        rejectOld = reject;
      });
    const old = provider.firestore(principal);
    const oldResult = expect(old).rejects.toThrow('old failure');
    await vi.waitFor(() => expect(rejectOld).toBeTypeOf('function'));

    await provider.evict(principal.grantId);
    state.sign = async () => 'custom-token';
    const replacement = await provider.firestore(principal);
    rejectOld(new Error('old failure'));
    await oldResult;

    expect(await provider.firestore(principal)).toBe(replacement);
    expect(state.created).toBe(2);
    expect(state.apps.size).toBe(1);
  });

  it('waits for an eviction to finish before creating another app with the same name', async () => {
    const provider = new FirebaseSessionProvider({} as App, { apiKey: 'key', projectId: 'demo' });
    await provider.firestore(principal);
    let release!: () => void;
    state.deleteDelay = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const eviction = provider.evict(principal.grantId);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const next = provider.firestore(principal);
    release();
    await eviction;
    await expect(next).resolves.toBeDefined();
    expect(state.created).toBe(2);
  });
});
