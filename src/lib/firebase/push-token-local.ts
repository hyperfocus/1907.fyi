/** Browser-local push ownership markers. Survives refresh; not authoritative server state. */

const PENDING_DETACH_KEY = '1907.fyi:pending-push-detach';
const TOKEN_OWNER_KEY = '1907.fyi:push-token-owner';
/** Prior-token exclusion retained after cleanup until a distinct replacement enrolls. */
const EXCLUDED_TOKEN_KEY = '1907.fyi:excluded-push-token';

/** In-memory fallback when localStorage is unavailable (SSR / unit tests). */
const memoryStore = new Map<string, string>();

/**
 * Monotonic guard shared by detach, prepare, and device upserts so a stale
 * async completion cannot overwrite a newer owner's marker.
 */
let ownerMutationGeneration = 0;

export function nextOwnerMutationGeneration(): number {
  ownerMutationGeneration += 1;
  return ownerMutationGeneration;
}

export function ownerMutationStillCurrent(expected: number): boolean {
  return expected === ownerMutationGeneration;
}

export function currentOwnerMutationGeneration(): number {
  return ownerMutationGeneration;
}

/** Test-only: reset generation between cases. */
export function resetOwnerMutationGenerationForTests(): void {
  ownerMutationGeneration = 0;
}

export type PendingPushDetach = {
  uid: string;
  tokenFingerprint: string | null;
  token: string | null;
  at: number;
};

export type PushTokenOwner = {
  uid: string;
  tokenFingerprint: string;
};

/** Fingerprint (and optional token) that must not be re-associated until rotated. */
export type ExcludedPushToken = {
  uid: string;
  tokenFingerprint: string;
  token: string | null;
  at: number;
};

function storageGet(key: string): string | null {
  if (typeof localStorage !== 'undefined') {
    try {
      return localStorage.getItem(key);
    } catch {
      return memoryStore.get(key) ?? null;
    }
  }
  return memoryStore.get(key) ?? null;
}

function storageSet(key: string, value: string): void {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(key, value);
      return;
    } catch {
      // Fall through to memory.
    }
  }
  memoryStore.set(key, value);
}

function storageRemove(key: string): void {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(key);
    } catch {
      // Fall through.
    }
  }
  memoryStore.delete(key);
}

function readJson<T>(key: string): T | null {
  try {
    const raw = storageGet(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  storageSet(key, JSON.stringify(value));
}

function clearKey(key: string): void {
  storageRemove(key);
}

export function rememberPendingPushDetach(entry: PendingPushDetach): void {
  writeJson(PENDING_DETACH_KEY, entry);
}

export function readPendingPushDetach(): PendingPushDetach | null {
  const raw = readJson<PendingPushDetach>(PENDING_DETACH_KEY);
  if (!raw || typeof raw.uid !== 'string') return null;
  return raw;
}

export function clearPendingPushDetach(): void {
  clearKey(PENDING_DETACH_KEY);
}

/**
 * Persist a prior-token exclusion independent of pending cleanup completion.
 * Survives revoke/flush clearing the pending detach record.
 */
export function rememberExcludedPushToken(entry: ExcludedPushToken): void {
  if (!entry.tokenFingerprint) return;
  writeJson(EXCLUDED_TOKEN_KEY, entry satisfies ExcludedPushToken);
}

export function readExcludedPushToken(): ExcludedPushToken | null {
  const raw = readJson<ExcludedPushToken>(EXCLUDED_TOKEN_KEY);
  if (!raw || typeof raw.uid !== 'string' || typeof raw.tokenFingerprint !== 'string') return null;
  return raw;
}

export function clearExcludedPushToken(): void {
  clearKey(EXCLUDED_TOKEN_KEY);
}

/** Copy fingerprint exclusion out of a pending detach before clearing cleanup state. */
export function preserveExclusionFromPending(pending: PendingPushDetach | null | undefined): void {
  if (!pending?.uid || !pending.tokenFingerprint) return;
  rememberExcludedPushToken({
    uid: pending.uid,
    tokenFingerprint: pending.tokenFingerprint,
    token: pending.token,
    at: Date.now(),
  });
}

export function rememberPushTokenOwner(uid: string, tokenFingerprint: string): void {
  writeJson(TOKEN_OWNER_KEY, { uid, tokenFingerprint } satisfies PushTokenOwner);
}

export function clearPushTokenOwner(): void {
  clearKey(TOKEN_OWNER_KEY);
}

export function readPushTokenOwner(): PushTokenOwner | null {
  const raw = readJson<PushTokenOwner>(TOKEN_OWNER_KEY);
  if (!raw || typeof raw.uid !== 'string' || typeof raw.tokenFingerprint !== 'string') return null;
  return raw;
}
