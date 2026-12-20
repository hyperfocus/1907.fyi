/**
 * Opaque evidence-recovery references for B5a. Private locator metadata must not live in
 * sessionStorage; restore only through authorized B4 evidence reads after the current access
 * fingerprint still permits evidence access.
 */

import { FIREBASE_USE_EMULATORS } from '../lib/firebase/config';

export type OpaquePendingEvidenceRef = {
  version: 2;
  pendingId: string;
  targetType: 'group' | 'settings';
  targetId: string;
  groupId: string | null;
  supersedesEvidenceId: string | null;
  /** True only after recordEvidence confirmed this pending id exists. */
  committed: boolean;
};

const STORAGE_PREFIX = '1907.org.pendingEvidence';

function groupKey(uid: string, groupId: string): string {
  return `${STORAGE_PREFIX}.v2.group.${uid}.${groupId}`;
}

function createKey(uid: string): string {
  return `${STORAGE_PREFIX}.v2.group.create.${uid}`;
}

function settingsKey(uid: string): string {
  return `${STORAGE_PREFIX}.v2.settings.${uid}`;
}

function parseOpaque(raw: string | null): OpaquePendingEvidenceRef | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<OpaquePendingEvidenceRef> & {
      kind?: string;
      locator?: string;
      observedDate?: string;
      reviewBy?: string;
    };
    // Reject legacy payloads that carried private locator metadata.
    if (parsed.kind || parsed.locator || parsed.observedDate || parsed.reviewBy) return null;
    if (parsed.version !== 2 || !parsed.pendingId || !parsed.targetType || !parsed.targetId) return null;
    if (parsed.targetType !== 'group' && parsed.targetType !== 'settings') return null;
    return {
      version: 2,
      pendingId: parsed.pendingId,
      targetType: parsed.targetType,
      targetId: parsed.targetId,
      groupId: parsed.groupId ?? null,
      supersedesEvidenceId: parsed.supersedesEvidenceId ?? null,
      committed: parsed.committed === true,
    };
  } catch {
    return null;
  }
}

/** Remove every pending-evidence key, including legacy locator payloads. */
export function purgeAllPendingEvidenceStorage(): void {
  if (typeof sessionStorage === 'undefined') return;
  const keys: string[] = [];
  for (let index = 0; index < sessionStorage.length; index += 1) {
    const key = sessionStorage.key(index);
    if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
  }
  for (const key of keys) sessionStorage.removeItem(key);
}

/** Drop legacy keys and any opaque refs that fail shape validation. */
export function purgeLegacyPendingEvidenceStorage(): void {
  if (typeof sessionStorage === 'undefined') return;
  const keys: string[] = [];
  for (let index = 0; index < sessionStorage.length; index += 1) {
    const key = sessionStorage.key(index);
    if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    if (!key.includes('.v2.')) {
      sessionStorage.removeItem(key);
      continue;
    }
    if (!parseOpaque(sessionStorage.getItem(key))) sessionStorage.removeItem(key);
  }
}

export function readGroupPendingRef(uid: string, groupId: string): OpaquePendingEvidenceRef | null {
  return parseOpaque(sessionStorage.getItem(groupKey(uid, groupId)));
}

export function readCreatePendingRef(uid: string): OpaquePendingEvidenceRef | null {
  return parseOpaque(sessionStorage.getItem(createKey(uid)));
}

export function readSettingsPendingRef(uid: string): OpaquePendingEvidenceRef | null {
  return parseOpaque(sessionStorage.getItem(settingsKey(uid)));
}

export function writeGroupPendingRef(
  uid: string,
  groupId: string,
  ref: OpaquePendingEvidenceRef | null,
  options: { creating?: boolean } = {},
): void {
  const key = groupKey(uid, groupId);
  const create = createKey(uid);
  if (!ref) {
    sessionStorage.removeItem(key);
    const existingCreate = readCreatePendingRef(uid);
    if (existingCreate?.targetId === groupId) sessionStorage.removeItem(create);
    return;
  }
  sessionStorage.setItem(key, JSON.stringify(ref));
  if (options.creating) sessionStorage.setItem(create, JSON.stringify(ref));
  else {
    const existingCreate = readCreatePendingRef(uid);
    if (existingCreate?.targetId === groupId) sessionStorage.removeItem(create);
  }
}

export function writeSettingsPendingRef(uid: string, ref: OpaquePendingEvidenceRef | null): void {
  const key = settingsKey(uid);
  if (!ref) {
    sessionStorage.removeItem(key);
    return;
  }
  sessionStorage.setItem(key, JSON.stringify(ref));
}

export function clearGroupPendingRef(uid: string, groupId: string): void {
  writeGroupPendingRef(uid, groupId, null);
}

export function clearSettingsPendingRef(uid: string): void {
  writeSettingsPendingRef(uid, null);
}

/** Reuse a stored attempt only when target and pending id both match this save. */
export function matchingGroupPendingRef(
  uid: string,
  groupId: string,
  pendingId: string,
  creating: boolean,
): OpaquePendingEvidenceRef | null {
  const groupRef = readGroupPendingRef(uid, groupId);
  if (groupRef?.targetType === 'group' && groupRef.targetId === groupId && groupRef.pendingId === pendingId) {
    return groupRef;
  }
  if (!creating) return null;
  const createRef = readCreatePendingRef(uid);
  if (createRef?.targetType === 'group' && createRef.targetId === groupId && createRef.pendingId === pendingId) {
    return createRef;
  }
  return null;
}

export function matchingSettingsPendingRef(uid: string, pendingId: string): OpaquePendingEvidenceRef | null {
  const stored = readSettingsPendingRef(uid);
  if (stored?.targetType === 'settings' && stored.targetId === 'lodge' && stored.pendingId === pendingId) {
    return stored;
  }
  return null;
}

type EvidenceDelayGate = NonNullable<Window['__1907OrganizationEvidenceDelay']>;

let readWaiters: Array<() => void> = [];
let writeWaiters: Array<() => void> = [];
let targetWriteWaiters: Array<() => void> = [];
let targetResponseWaiters: Array<() => void> = [];

/** Emulator-only delay gate so browser tests can settle evidence reads/writes after access loss. */
export function installOrganizationEvidenceDelayHook(): void {
  if (FIREBASE_USE_EMULATORS && typeof window !== 'undefined' && !window.__1907OrganizationEvidenceDelay) {
    const gate: EvidenceDelayGate = {
      holdReads: false,
      holdWrites: false,
      holdTargetWrites: false,
      holdTargetResponses: false,
      readWaiting: false,
      writeWaiting: false,
      targetWriteWaiting: false,
      targetResponseWaiting: false,
      releaseReads() {
        gate.holdReads = false;
        gate.readWaiting = false;
        const waiters = readWaiters;
        readWaiters = [];
        for (const resolve of waiters) resolve();
      },
      releaseWrites() {
        gate.holdWrites = false;
        gate.writeWaiting = false;
        const waiters = writeWaiters;
        writeWaiters = [];
        for (const resolve of waiters) resolve();
      },
      releaseTargetWrites() {
        gate.holdTargetWrites = false;
        gate.targetWriteWaiting = false;
        const waiters = targetWriteWaiters;
        targetWriteWaiters = [];
        for (const resolve of waiters) resolve();
      },
      releaseTargetResponses() {
        gate.holdTargetResponses = false;
        gate.targetResponseWaiting = false;
        const waiters = targetResponseWaiters;
        targetResponseWaiters = [];
        for (const resolve of waiters) resolve();
      },
    };
    window.__1907OrganizationEvidenceDelay = gate;
  }
}

export async function waitForOrganizationEvidenceDelay(kind: 'read' | 'write'): Promise<void> {
  if (FIREBASE_USE_EMULATORS) {
    const gate = typeof window === 'undefined' ? undefined : window.__1907OrganizationEvidenceDelay;
    if (!gate) return;
    if (kind === 'read' && gate.holdReads) {
      gate.readWaiting = true;
      await new Promise<void>((resolve) => readWaiters.push(resolve));
      return;
    }
    if (kind === 'write' && gate.holdWrites) {
      gate.writeWaiting = true;
      await new Promise<void>((resolve) => writeWaiters.push(resolve));
    }
  }
}

/** Emulator-only hold of the final group or Trustee write after evidence has already succeeded. */
export async function waitForOrganizationTargetWriteDelay(): Promise<void> {
  if (FIREBASE_USE_EMULATORS) {
    const gate = typeof window === 'undefined' ? undefined : window.__1907OrganizationEvidenceDelay;
    if (!gate?.holdTargetWrites) return;
    gate.targetWriteWaiting = true;
    await new Promise<void>((resolve) => targetWriteWaiters.push(resolve));
  }
}

/** Emulator-only hold of the target-write response after the server has already committed. */
export async function waitForOrganizationTargetResponseDelay(): Promise<void> {
  if (FIREBASE_USE_EMULATORS) {
    const gate = typeof window === 'undefined' ? undefined : window.__1907OrganizationEvidenceDelay;
    if (!gate?.holdTargetResponses) return;
    gate.targetResponseWaiting = true;
    await new Promise<void>((resolve) => targetResponseWaiters.push(resolve));
  }
}
