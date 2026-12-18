import { organizationPersistenceAvailable, type SiteRole } from '../lib/access';
import {
  activeOwnGrants,
  canActOnOrganizationGroup,
  grantForGroup,
} from '../lib/organization/operations/admin-access';
import type { OrganizationAction } from '../lib/organization/operations/permissions';
import type { OrganizationGrantRecord } from '../lib/organization/operations/types';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { humanizeError } from '../lib/ui/errors';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';

/**
 * Organization admin runtime helpers (B5a). Private rows and forms must clear on every access
 * transition. Async loads and saves capture an immutable access snapshot and abort when it no
 * longer matches the live generation.
 */

export type OrganizationRuntimeState = {
  session: AuthSession;
  role: SiteRole;
  uid: string;
  grants: OrganizationGrantRecord[];
  operationsEnabled: boolean;
  persistenceAvailable: boolean;
  mutationsAllowed: boolean;
  controlKnown: boolean;
  generation: number;
  /** Stable fingerprint of uid/role/grants/control used to detect same-UID access changes. */
  accessKey: string;
};

export type OrganizationAccessSnapshot = {
  uid: string;
  role: SiteRole;
  generation: number;
  accessKey: string;
  operationsEnabled: boolean;
  grants: readonly OrganizationGrantRecord[];
};

export type OrganizationStatusTone = 'info' | 'success' | 'error' | 'warning';

let runtimeGeneration = 0;

export function setOrganizationStatus(
  el: HTMLElement | null,
  message: string,
  tone: OrganizationStatusTone = 'info',
): void {
  if (!el) return;
  el.textContent = message;
  el.dataset.tone = tone;
  el.hidden = !message;
}

export function organizationReadyVisible(): boolean {
  const ready = document.querySelector('[data-admin-ready]');
  return ready instanceof HTMLElement && !ready.hidden;
}

export function readStandingLabels(): { id: string; name: string }[] {
  const node = document.getElementById('organization-standing-labels');
  if (!(node instanceof HTMLScriptElement) || !node.textContent) return [];
  try {
    const parsed = JSON.parse(node.textContent) as { id: string; name: string }[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function grantAccessKey(grants: readonly OrganizationGrantRecord[]): string {
  return [...grants]
    .map((grant) => {
      const expires = grant.expiresAt as { toMillis?: () => number } | null | undefined;
      const expiresMs = typeof expires?.toMillis === 'function' ? expires.toMillis() : '';
      return `${grant.groupId}:${[...grant.capabilities].sort().join(',')}:${grant.status}:${expiresMs}`;
    })
    .sort()
    .join('|');
}

export function organizationAccessKey(input: {
  uid: string;
  role: SiteRole;
  operationsEnabled: boolean;
  grants: readonly OrganizationGrantRecord[];
}): string {
  return [input.uid, input.role, input.operationsEnabled ? '1' : '0', grantAccessKey(input.grants)].join('::');
}

export function snapshotAccess(state: OrganizationRuntimeState): OrganizationAccessSnapshot {
  return {
    uid: state.uid,
    role: state.role,
    generation: state.generation,
    accessKey: state.accessKey,
    operationsEnabled: state.operationsEnabled,
    grants: state.grants,
  };
}

export function accessSnapshotMatches(snapshot: OrganizationAccessSnapshot): boolean {
  return snapshot.generation === runtimeGeneration;
}

export async function loadOrganizationRuntime(session: AuthSession): Promise<OrganizationRuntimeState | null> {
  if (!session.user || !session.role) return null;
  const generation = ++runtimeGeneration;
  const persistenceAvailable = organizationPersistenceAvailable();
  const mutationsAllowed = operationalMutationsAllowed();
  let grants: OrganizationGrantRecord[] = [];
  let operationsEnabled = false;
  let controlKnown = false;

  if (persistenceAvailable) {
    const {
      organizationClientDb,
      listOwnGrants,
      getOrganizationControl,
      getOrganizationGroup,
    } = await import('../lib/firebase/organization');
    const db = organizationClientDb();
    const grantPage = await listOwnGrants(db, session.user.uid);
    if (generation !== runtimeGeneration) return null;
    grants = activeOwnGrants(grantPage.items, Date.now());

    if (session.role === 'administrator') {
      const control = await getOrganizationControl(db);
      if (generation !== runtimeGeneration) return null;
      operationsEnabled = control?.enabled === true;
      controlKnown = true;
    } else {
      const probeId = grants[0]?.groupId;
      if (!probeId) {
        operationsEnabled = false;
        controlKnown = true;
      } else {
        try {
          await getOrganizationGroup(db, probeId);
          if (generation !== runtimeGeneration) return null;
          operationsEnabled = true;
          controlKnown = true;
        } catch (error) {
          if (generation !== runtimeGeneration) return null;
          const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined;
          if (code === 'permission-denied') {
            operationsEnabled = false;
            controlKnown = true;
          } else {
            throw error;
          }
        }
      }
    }
  }

  const role = session.role as SiteRole;
  return {
    session,
    role,
    uid: session.user.uid,
    grants,
    operationsEnabled,
    persistenceAvailable,
    mutationsAllowed,
    controlKnown,
    generation,
    accessKey: organizationAccessKey({
      uid: session.user.uid,
      role,
      operationsEnabled,
      grants,
    }),
  };
}

export function isCurrentRuntime(state: OrganizationRuntimeState): boolean {
  return state.generation === runtimeGeneration;
}

export function invalidateOrganizationRuntime(): void {
  runtimeGeneration += 1;
}

export function currentRuntimeGeneration(): number {
  return runtimeGeneration;
}

export function actorCan(
  state: Pick<OrganizationRuntimeState, 'role' | 'grants' | 'operationsEnabled'>,
  action: OrganizationAction,
  groupId: string | null,
  nowMs = Date.now(),
): boolean {
  const grant = groupId ? grantForGroup(state.grants, groupId, nowMs) : null;
  return canActOnOrganizationGroup({
    role: state.role,
    action,
    groupId,
    grant,
    nowMs,
    operationsEnabled: state.operationsEnabled,
  });
}

export function writeBlockedReason(
  state: Pick<OrganizationRuntimeState, 'persistenceAvailable' | 'mutationsAllowed' | 'operationsEnabled'>,
): string | null {
  if (!state.persistenceAvailable) {
    return 'Organization operations are not enabled in this build (PUBLIC_ORGANIZATION_OPERATIONS).';
  }
  if (!state.mutationsAllowed) {
    return 'Organization writes are disabled on Hosting preview domains. Use the Firebase emulators for mutation testing.';
  }
  if (!state.operationsEnabled) {
    return 'Organization operations are switched off (organizationSettings/control.enabled is absent or false). Administrators may still read records.';
  }
  return null;
}

export function controlBannerText(state: OrganizationRuntimeState): string {
  if (!state.persistenceAvailable) {
    return 'This build has organization screens available for layout review, but private organization records are not enabled. No production data is loaded.';
  }
  if (!state.controlKnown) {
    return 'Checking whether organization operations are enabled…';
  }
  if (!state.operationsEnabled) {
    return state.role === 'administrator'
      ? 'Organization writes and delegated reads are off. You can review existing records; configuration saves stay blocked until Scott enables control with the Admin SDK.'
      : 'Organization operations are switched off. Scoped grants cannot read or write private organization records until an administrator enables them.';
  }
  if (!state.mutationsAllowed) {
    return 'Operations are enabled in Firestore, but this Hosting preview domain cannot mutate organization records. Emulator testing remains the authorized path.';
  }
  return 'Organization operations are enabled for this emulator or authorized environment. Website permissions are not lodge authority.';
}

/**
 * Queue the latest authorized refresh. If a refresh is already running, the newest callback replaces
 * any pending one so lock contention never drops the latest access transition.
 */
export function createLatestRefreshQueue(): {
  schedule: (work: () => Promise<void>) => void;
} {
  let running = false;
  let pending: (() => Promise<void>) | null = null;

  const pump = (): void => {
    if (running) return;
    const next = pending;
    pending = null;
    if (!next) return;
    running = true;
    void next()
      .catch(() => undefined)
      .finally(() => {
        running = false;
        if (pending) pump();
      });
  };

  return {
    schedule(work) {
      pending = work;
      pump();
    },
  };
}

export function clearFormControls(form: HTMLFormElement | null): void {
  if (!form) return;
  form.hidden = true;
  form.querySelectorAll('input, select, textarea').forEach((node) => {
    if (node instanceof HTMLInputElement) {
      if (node.type === 'checkbox' || node.type === 'radio') {
        node.checked = false;
        return;
      }
      node.value = '';
      return;
    }
    if (node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement) {
      node.value = '';
    }
  });
}

export function subscribeOrganizationPage(
  onChange: (state: OrganizationRuntimeState | null, error?: string) => void,
): () => void {
  let lastSession: AuthSession | null = null;
  let lastEmittedKey: string | null = null;

  const clearAndEmit = (error?: string): void => {
    invalidateOrganizationRuntime();
    lastEmittedKey = null;
    onChange(null, error);
  };

  const emitForSession = (session: AuthSession, force = false): void => {
    if (session.status === 'initializing' || session.status === 'idle') {
      clearAndEmit();
      return;
    }
    if (!organizationReadyVisible()) {
      clearAndEmit();
      return;
    }
    if (!session.user || !session.role) {
      clearAndEmit();
      return;
    }

    void loadOrganizationRuntime(session)
      .then((state) => {
        if (!state) {
          // Stale generation or missing profile mid-load — fail closed if we no longer match.
          if (lastSession?.user?.uid !== session.user?.uid) clearAndEmit();
          return;
        }
        if (!isCurrentRuntime(state)) return;
        if (!force && state.accessKey === lastEmittedKey) {
          onChange(state);
          return;
        }
        lastEmittedKey = state.accessKey;
        onChange(state);
      })
      .catch((error) => {
        clearAndEmit(humanizeError(error));
      });
  };

  const ready = document.querySelector('[data-admin-ready]');
  let observer: MutationObserver | null = null;
  if (ready) {
    observer = new MutationObserver(() => {
      if (lastSession) emitForSession(lastSession, true);
    });
    observer.observe(ready, { attributes: true, attributeFilter: ['hidden'] });
  }

  const revalidate = (): void => {
    if (document.visibilityState === 'hidden') return;
    if (lastSession) emitForSession(lastSession, true);
  };

  document.addEventListener('visibilitychange', revalidate);
  window.addEventListener('focus', revalidate);

  const unsubscribe = subscribeToAuthSession((session) => {
    lastSession = session;
    emitForSession(session, true);
  });

  return () => {
    observer?.disconnect();
    document.removeEventListener('visibilitychange', revalidate);
    window.removeEventListener('focus', revalidate);
    unsubscribe();
  };
}

export function groupDetailHref(groupId: string): string {
  return `/admin/organization/group/?id=${encodeURIComponent(groupId)}`;
}

/** Deliberate administrator review intent: first stamp or explicit re-stamp checkbox. */
export function deliberateReviewIntent(input: {
  nextVerification: string;
  nextPublication?: string;
  beforeVerification?: string | null;
  beforePublication?: string | null;
  reverify: boolean;
  reapprove?: boolean;
}): { verify?: boolean; approve?: boolean } {
  const verify =
    input.nextVerification === 'verified' &&
    (input.beforeVerification !== 'verified' || input.reverify);
  const approve =
    input.nextPublication === 'approved' &&
    (input.beforePublication !== 'approved' || Boolean(input.reapprove));
  return {
    ...(verify ? { verify: true } : {}),
    ...(approve ? { approve: true } : {}),
  };
}
