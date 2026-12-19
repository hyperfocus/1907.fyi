/**
 * Opaque evidence-recovery references for B5a. Private locator metadata must not live in
 * sessionStorage; restore only through authorized B4 evidence reads after the current access
 * fingerprint still permits evidence access.
 */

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
