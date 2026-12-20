/**
 * Opaque recovery references for B5a. Private locator metadata must not live in sessionStorage;
 * restore only through authorized B4 reads after the current access fingerprint still permits them.
 *
 * A reference is removed only when its outcome is authoritative (linked, provably unused, or
 * resolved), when the member clears it, or when access is lost. A failed read never removes one.
 */

import { FIREBASE_USE_EMULATORS } from '../lib/firebase/config';
import type { SaveFaults } from '../lib/firebase/organization-save';
import type { TrackedTargetType } from '../lib/organization/operations/save-lifecycle';
import { isLocalGroupId } from '../lib/organization/operations/types';

export type OpaquePendingEvidenceRef = {
  version: 2;
  pendingId: string;
  targetType: 'group' | 'settings';
  targetId: string;
  groupId: string | null;
  supersedesEvidenceId: string | null;
  /** A hint only: restore reads the reserved id from the server whether or not this was set. */
  committed: boolean;
};

/** A target write whose outcome has not yet been read back. Ids and versions only. */
export type PendingWriteRef = {
  version: 1;
  targetType: TrackedTargetType;
  targetId: string;
  groupId: string | null;
  baseVersion: number | null;
  baseAuditId: string | null;
  auditIds: string[];
};

const STORAGE_PREFIX = '1907.org.pendingEvidence';
const WRITE_PREFIX = '1907.org.pendingWrite';

function writeKey(uid: string, targetType: TrackedTargetType, targetId: string): string {
  return `${WRITE_PREFIX}.v1.${uid}.${targetType}.${targetId}`;
}

function parseWriteRef(raw: string | null): PendingWriteRef | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingWriteRef>;
    if (parsed.version !== 1 || (parsed.targetType !== 'group' && parsed.targetType !== 'settings')) return null;
    if (typeof parsed.targetId !== 'string' || !Array.isArray(parsed.auditIds)) return null;
    const auditIds = parsed.auditIds.filter((id): id is string => typeof id === 'string' && /^oa_[A-Za-z0-9]+$/.test(id));
    if (!auditIds.length) return null;
    return {
      version: 1,
      targetType: parsed.targetType,
      targetId: parsed.targetId,
      groupId: typeof parsed.groupId === 'string' ? parsed.groupId : null,
      baseVersion: typeof parsed.baseVersion === 'number' ? parsed.baseVersion : null,
      baseAuditId: typeof parsed.baseAuditId === 'string' ? parsed.baseAuditId : null,
      auditIds,
    };
  } catch {
    return null;
  }
}

export function readPendingWriteRef(uid: string, targetType: TrackedTargetType, targetId: string): PendingWriteRef | null {
  if (typeof sessionStorage === 'undefined') return null;
  return parseWriteRef(sessionStorage.getItem(writeKey(uid, targetType, targetId)));
}

export function writePendingWriteRef(uid: string, ref: PendingWriteRef): void {
  sessionStorage.setItem(writeKey(uid, ref.targetType, ref.targetId), JSON.stringify(ref));
}

/**
 * Clear the write journal only while its latest attempt is still `latestAuditId`. A journal that a
 * newer operation has since extended belongs to that operation and is kept.
 */
export function clearPendingWriteRef(
  uid: string,
  targetType: TrackedTargetType,
  targetId: string,
  latestAuditId: string,
): void {
  const stored = readPendingWriteRef(uid, targetType, targetId);
  if (!stored || stored.auditIds[stored.auditIds.length - 1] !== latestAuditId) return;
  sessionStorage.removeItem(writeKey(uid, targetType, targetId));
}

/**
 * The local group a `?new=1` create is writing, so an ambiguous create can be reconciled after a
 * reload whether or not it carried evidence. Account-scoped; holds the opaque group id only.
 */
type PendingCreateRef = { version: 1; targetId: string };

function createWriteKey(uid: string): string {
  return `${WRITE_PREFIX}.create.v1.${uid}`;
}

function parseCreateRef(raw: string | null): PendingCreateRef | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingCreateRef>;
    if (parsed.version !== 1 || typeof parsed.targetId !== 'string' || !isLocalGroupId(parsed.targetId)) return null;
    return { version: 1, targetId: parsed.targetId };
  } catch {
    return null;
  }
}

export function readPendingCreate(uid: string): string | null {
  if (typeof sessionStorage === 'undefined') return null;
  return parseCreateRef(sessionStorage.getItem(createWriteKey(uid)))?.targetId ?? null;
}

export function writePendingCreate(uid: string, groupId: string): void {
  sessionStorage.setItem(createWriteKey(uid), JSON.stringify({ version: 1, targetId: groupId } satisfies PendingCreateRef));
}

/** Clear the create pointer only while it still names `groupId`. */
export function clearPendingCreate(uid: string, groupId: string): void {
  if (readPendingCreate(uid) === groupId) sessionStorage.removeItem(createWriteKey(uid));
}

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

/** Remove every recovery key (evidence and write attempts), including legacy locator payloads. */
export function purgeAllPendingEvidenceStorage(): void {
  if (typeof sessionStorage === 'undefined') return;
  const keys: string[] = [];
  for (let index = 0; index < sessionStorage.length; index += 1) {
    const key = sessionStorage.key(index);
    if (key?.startsWith(STORAGE_PREFIX) || key?.startsWith(WRITE_PREFIX)) keys.push(key);
  }
  for (const key of keys) sessionStorage.removeItem(key);
}

/** Drop legacy keys and any opaque refs that fail shape validation. */
export function purgeLegacyPendingEvidenceStorage(): void {
  if (typeof sessionStorage === 'undefined') return;
  const keys: string[] = [];
  for (let index = 0; index < sessionStorage.length; index += 1) {
    const key = sessionStorage.key(index);
    if (key?.startsWith(STORAGE_PREFIX) || key?.startsWith(WRITE_PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    if (key.startsWith(WRITE_PREFIX)) {
      const raw = sessionStorage.getItem(key);
      const valid = key.startsWith(`${WRITE_PREFIX}.create.`) ? parseCreateRef(raw) : parseWriteRef(raw);
      if (!valid) sessionStorage.removeItem(key);
      continue;
    }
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

/** Clear a group evidence reference only when it still names `pendingId`. */
export function clearGroupPendingRef(uid: string, groupId: string, pendingId: string): void {
  if (readGroupPendingRef(uid, groupId)?.pendingId === pendingId) sessionStorage.removeItem(groupKey(uid, groupId));
  const createRef = readCreatePendingRef(uid);
  if (createRef?.targetId === groupId && createRef.pendingId === pendingId) sessionStorage.removeItem(createKey(uid));
}

/**
 * A proven create leaves `?new=1`: its evidence reference stays under the group's own key only, so a
 * later create draft never inherits it.
 */
export function detachCreatePendingRef(uid: string, groupId: string): void {
  if (readCreatePendingRef(uid)?.targetId === groupId) sessionStorage.removeItem(createKey(uid));
}

/** Clear the Trustee settings evidence reference only when it still names `pendingId`. */
export function clearSettingsPendingRef(uid: string, pendingId: string): void {
  if (readSettingsPendingRef(uid)?.pendingId === pendingId) writeSettingsPendingRef(uid, null);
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
      faults: {},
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

export type OrganizationFaultPoint =
  | 'evidenceAppendBefore'
  | 'evidenceAppendAfter'
  | 'targetWriteBefore'
  | 'targetWriteAfter'
  | 'evidenceRead'
  | 'targetRead'
  | 'auditRead';

/** Emulator-only: throw a simulated transport failure when a test armed this fault point. */
function injectFault(point: OrganizationFaultPoint): Promise<void> {
  if (!FIREBASE_USE_EMULATORS || typeof window === 'undefined') return Promise.resolve();
  const faults = window.__1907OrganizationEvidenceDelay?.faults;
  const remaining = faults?.[point] ?? 0;
  if (!faults || remaining <= 0) return Promise.resolve();
  faults[point] = remaining - 1;
  return Promise.reject(
    Object.assign(new Error(`Simulated transport failure at ${point} (emulator fault injection).`), { code: 'unavailable' }),
  );
}

/**
 * Fault and delay points for the tracked save. Delays keep their existing order: the evidence write
 * hold follows a committed append; the target hold precedes the transaction and the response hold
 * follows it. Outside the emulator every point is a no-op.
 */
export function organizationSaveFaults(options: { background?: boolean } = {}): SaveFaults {
  installOrganizationEvidenceDelayHook();
  return {
    beforeEvidenceAppend: () => injectFault('evidenceAppendBefore'),
    afterEvidenceAppend: async () => {
      await waitForOrganizationEvidenceDelay('write');
      await injectFault('evidenceAppendAfter');
    },
    beforeTargetWrite: async () => {
      await waitForOrganizationTargetWriteDelay();
      await injectFault('targetWriteBefore');
    },
    afterTargetWrite: async () => {
      await waitForOrganizationTargetResponseDelay();
      await injectFault('targetWriteAfter');
    },
    beforeEvidenceRead: async () => {
      await waitForOrganizationEvidenceDelay('read');
      await injectFault('evidenceRead');
    },
    beforeTargetRead: async () => {
      // Only background reconciliation holds here. A save's own reconciliation must never wait on a
      // test hold, because that would keep the save lock busy while the newer work is being checked.
      if (options.background) await waitForOrganizationEvidenceDelay('read');
      await injectFault('targetRead');
    },
    beforeAuditRead: () => injectFault('auditRead'),
  };
}
