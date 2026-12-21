import { organizationPersistenceAvailable, type SiteRole } from '../lib/access';
import { FIREBASE_USE_EMULATORS } from '../lib/firebase/config';
import {
  activeOwnGrants,
  canActOnOrganizationGroup,
  configReadableGroupIds,
  coordinatorReviewGroupIds,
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

/** How a page should treat a subscription emission. */
export type OrganizationAccessMeta = {
  error?: string;
  /** True while an access check is in flight — hide private UI but keep local drafts until settled. */
  pending?: boolean;
  /** True when uid/role/grants/control fingerprint changed since the last settled emission. */
  accessChanged?: boolean;
  /** True when the settled fingerprint matches the previous settled emission. */
  sameAccess?: boolean;
};

export type OrganizationPageListener = (
  state: OrganizationRuntimeState | null,
  meta?: OrganizationAccessMeta,
) => void;

/** Lookup request token. Increments on every permission check so out-of-order results are dropped. */
let lookupGeneration = 0;
/** Authorization identity epoch. Increments only on sign-out, access-key change, or unverified loss. */
let accessEpoch = 0;
let authorizationPending = false;
let settledAccess: { uid: string; accessKey: string; epoch: number } | null = null;
let settleWaiters: Array<() => void> = [];
let accessCheckWaiters: Array<() => void> = [];

function notifyAuthorizationSettled(): void {
  const waiters = settleWaiters;
  settleWaiters = [];
  for (const resolve of waiters) resolve();
}

function installOrganizationAccessDelayHook(): void {
  if (!FIREBASE_USE_EMULATORS || typeof window === 'undefined' || window.__1907OrganizationAccessDelay) return;
  const gate: NonNullable<Window['__1907OrganizationAccessDelay']> = {
    holdChecks: false,
    checkWaiting: false,
    releaseChecks() {
      gate.holdChecks = false;
      gate.checkWaiting = false;
      const waiters = accessCheckWaiters;
      accessCheckWaiters = [];
      for (const resolve of waiters) resolve();
    },
  };
  window.__1907OrganizationAccessDelay = gate;
}

async function waitForOrganizationAccessCheckDelay(): Promise<void> {
  if (!FIREBASE_USE_EMULATORS) return;
  const gate = typeof window === 'undefined' ? undefined : window.__1907OrganizationAccessDelay;
  if (!gate?.holdChecks) return;
  gate.checkWaiting = true;
  await new Promise<void>((resolve) => accessCheckWaiters.push(resolve));
}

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

export function grantExpiresAtMs(grant: Pick<OrganizationGrantRecord, 'expiresAt'>): number | null {
  const expires = grant.expiresAt as { toMillis?: () => number } | Date | null | undefined;
  if (expires && typeof expires === 'object' && typeof (expires as { toMillis?: () => number }).toMillis === 'function') {
    return (expires as { toMillis: () => number }).toMillis();
  }
  if (expires instanceof Date) return expires.getTime();
  return null;
}

export function grantAccessKey(grants: readonly OrganizationGrantRecord[]): string {
  return [...grants]
    .map((grant) => {
      const expiresMs = grantExpiresAtMs(grant) ?? '';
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

/** Earliest active grant expiry, or null when none expire (administrators with no grants). */
export function earliestGrantExpiryMs(grants: readonly OrganizationGrantRecord[], nowMs = Date.now()): number | null {
  let earliest: number | null = null;
  for (const grant of activeOwnGrants(grants, nowMs)) {
    const ms = grantExpiresAtMs(grant);
    if (ms === null) continue;
    if (earliest === null || ms < earliest) earliest = ms;
  }
  return earliest;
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
  if (authorizationPending || !settledAccess) return false;
  return (
    snapshot.generation === accessEpoch &&
    snapshot.uid === settledAccess.uid &&
    snapshot.accessKey === settledAccess.accessKey
  );
}

export function organizationAuthorizationPending(): boolean {
  return authorizationPending;
}

export async function waitForOrganizationAuthorizationSettled(): Promise<void> {
  while (authorizationPending) {
    await new Promise<void>((resolve) => settleWaiters.push(resolve));
  }
}

export async function waitForSettledOrganizationAccess(snapshot: OrganizationAccessSnapshot): Promise<boolean> {
  await waitForOrganizationAuthorizationSettled();
  return accessSnapshotMatches(snapshot);
}

export async function loadOrganizationRuntime(session: AuthSession): Promise<OrganizationRuntimeState | null> {
  if (!session.user || !session.role) return null;
  const generation = ++lookupGeneration;
  await waitForOrganizationAccessCheckDelay();
  if (generation !== lookupGeneration) return null;
  const persistenceAvailable = organizationPersistenceAvailable();
  const mutationsAllowed = operationalMutationsAllowed();
  let grants: OrganizationGrantRecord[] = [];
  let operationsEnabled = false;
  let controlKnown = false;

  if (persistenceAvailable) {
    // Permission decisions must use authoritative server reads. Default getDoc/getDocs can
    // succeed from the offline cache after a server-side revocation or control change.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('Organization access cannot be verified while offline.');
    }
    const {
      organizationClientDb,
      listOwnGrantsFromServer,
      getOrganizationControlFromServer,
      getOrganizationGroupFromServer,
    } = await import('../lib/firebase/organization');
    const db = organizationClientDb();
    const grantPage = await listOwnGrantsFromServer(db, session.user.uid);
    if (generation !== lookupGeneration) return null;
    grants = activeOwnGrants(grantPage.items, Date.now());

    if (session.role === 'administrator') {
      const control = await getOrganizationControlFromServer(db);
      if (generation !== lookupGeneration) return null;
      operationsEnabled = control?.enabled === true;
      controlKnown = true;
    } else {
      // Delegated group reads require read-group-config. An evidence-only first grant would deny
      // the probe even when operations are on and another group is config-readable. A coordinator
      // with only 'review-interest' probes with a one-row read of their own interest queue instead,
      // which needs no access to group configuration.
      const probeId = configReadableGroupIds(grants, Date.now())[0];
      const queueProbeId = probeId ? undefined : coordinatorReviewGroupIds(grants, Date.now())[0];
      if (!probeId && !queueProbeId) {
        operationsEnabled = false;
        controlKnown = true;
      } else {
        try {
          if (probeId) {
            await getOrganizationGroupFromServer(db, probeId);
          } else {
            const { listCoordinatorInterests } = await import('../lib/firebase/organization-interest');
            await listCoordinatorInterests(db, queueProbeId!, null, 1);
          }
          if (generation !== lookupGeneration) return null;
          operationsEnabled = true;
          controlKnown = true;
        } catch (error) {
          if (generation !== lookupGeneration) return null;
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
    generation: accessEpoch,
    accessKey: organizationAccessKey({
      uid: session.user.uid,
      role,
      operationsEnabled,
      grants,
    }),
  };
}

export function isCurrentRuntime(state: OrganizationRuntimeState): boolean {
  return settledAccess !== null && state.generation === accessEpoch && state.uid === settledAccess.uid;
}

export function settleOrganizationAuthorization(state: OrganizationRuntimeState, accessChanged: boolean): OrganizationRuntimeState {
  if (accessChanged || !settledAccess) accessEpoch += 1;
  const settled = { ...state, generation: accessEpoch };
  settledAccess = { uid: settled.uid, accessKey: settled.accessKey, epoch: accessEpoch };
  authorizationPending = false;
  notifyAuthorizationSettled();
  return settled;
}

export function beginOrganizationAuthorizationCheck(): void {
  authorizationPending = true;
}

export function invalidateOrganizationRuntime(): void {
  lookupGeneration += 1;
  accessEpoch += 1;
  settledAccess = null;
  authorizationPending = false;
  notifyAuthorizationSettled();
}

export function currentRuntimeGeneration(): number {
  return accessEpoch;
}

let revalidationHook: (() => void) | null = null;

/**
 * Start a fresh authoritative access lookup now. Callers then await
 * `waitForSettledOrganizationAccess`; a changed fingerprint fails their snapshot closed.
 */
export function requestOrganizationRevalidation(): boolean {
  if (!revalidationHook) return false;
  revalidationHook();
  return true;
}

export function currentLookupGeneration(): number {
  return lookupGeneration;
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

export function clearDerivedOrganizationText(root: ParentNode = document): void {
  root
    .querySelectorAll(
      '[data-org-current-evidence], [data-org-settings-current-evidence], [data-org-settings-dependents], [data-organization-group-source], [data-organization-access-summary], [data-organization-grant-list], [data-org-evidence-recovery-text], [data-org-settings-evidence-recovery-text]',
    )
    .forEach((node) => {
      if (node instanceof HTMLElement) {
        if (node.tagName === 'UL' || node.tagName === 'OL') {
          node.replaceChildren();
          return;
        }
        node.textContent = '';
      }
    });
  for (const id of ['org-group-evidence-recovery', 'org-settings-evidence-recovery']) {
    const box = root instanceof Document ? root.getElementById(id) : root.querySelector(`#${id}`);
    if (box instanceof HTMLElement) box.hidden = true;
  }
}

/**
 * Subscribe to organization access for an admin page.
 * - Emits `pending` (state null) before every unsettled access check so private UI hides immediately.
 * - Settled emissions report `accessChanged` / `sameAccess` so pages can preserve dirty drafts on
 *   unchanged access and fully clear on change.
 * - Schedules grant-expiry wakeups and a visible-tab recheck so expiry/revocation do not wait for focus.
 */
export function subscribeOrganizationPage(onChange: OrganizationPageListener): () => void {
  let lastSession: AuthSession | null = null;
  let lastSettledKey: string | null = null;
  let lastSettledGrants: OrganizationGrantRecord[] = [];
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let loadToken = 0;

  const clearExpiryTimer = (): void => {
    if (expiryTimer) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
  };

  const clearPollTimer = (): void => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const clearAndEmit = (error?: string): void => {
    loadToken += 1;
    invalidateOrganizationRuntime();
    lastSettledKey = null;
    lastSettledGrants = [];
    clearExpiryTimer();
    onChange(null, { error, accessChanged: true });
  };

  const scheduleExpiryWakeup = (grants: readonly OrganizationGrantRecord[]): void => {
    clearExpiryTimer();
    const earliest = earliestGrantExpiryMs(grants);
    if (earliest === null) return;
    const delay = Math.max(0, earliest - Date.now()) + 25;
    expiryTimer = setTimeout(() => {
      if (lastSession) emitForSession(lastSession, true);
    }, Math.min(delay, 2_147_000_000));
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

    // Hide private UI before the unsettled access check. Pages keep local drafts until settled.
    beginOrganizationAuthorizationCheck();
    onChange(null, { pending: true });

    const token = ++loadToken;
    void loadOrganizationRuntime(session)
      .then((state) => {
        if (token !== loadToken) return;
        if (!state) {
          // Stale lookup — fail closed when the session identity changed or access was invalidated.
          if (lastSession?.user?.uid !== session.user?.uid || !authorizationPending) clearAndEmit();
          else onChange(null, { pending: true });
          return;
        }

        const accessChanged = state.accessKey !== lastSettledKey;
        const sameAccess = lastSettledKey !== null && state.accessKey === lastSettledKey;
        const settled = settleOrganizationAuthorization(state, accessChanged || lastSettledKey === null);
        if (!force && sameAccess) {
          onChange(settled, { accessChanged: false, sameAccess: true });
          scheduleExpiryWakeup(settled.grants);
          return;
        }

        lastSettledKey = settled.accessKey;
        lastSettledGrants = settled.grants;
        onChange(settled, { accessChanged, sameAccess });
        scheduleExpiryWakeup(settled.grants);
      })
      .catch((error) => {
        if (token !== loadToken) return;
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

  // Visible-tab recheck catches revocation/control changes without waiting for focus.
  const POLL_MS = 15_000;
  pollTimer = setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    if (!lastSession || !organizationReadyVisible()) return;
    emitForSession(lastSession, true);
  }, POLL_MS);

  document.addEventListener('visibilitychange', revalidate);
  window.addEventListener('focus', revalidate);
  const onOffline = (): void => {
    clearAndEmit('Organization access cannot be verified while offline.');
  };
  const onOnline = (): void => {
    if (lastSession) emitForSession(lastSession, true);
  };
  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);

  const unsubscribe = subscribeToAuthSession((session) => {
    lastSession = session;
    emitForSession(session, true);
  });

  installOrganizationAccessDelayHook();

  const forceRevalidate = (): void => {
    if (lastSession) emitForSession(lastSession, true);
  };
  revalidationHook = forceRevalidate;

  // Emulator/browser tests can force an access recheck without a focus event.
  const testApi = window as Window & { __1907OrganizationRevalidate?: () => void };
  testApi.__1907OrganizationRevalidate = forceRevalidate;

  return () => {
    observer?.disconnect();
    document.removeEventListener('visibilitychange', revalidate);
    window.removeEventListener('focus', revalidate);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('online', onOnline);
    clearExpiryTimer();
    clearPollTimer();
    loadToken += 1;
    if (revalidationHook === forceRevalidate) revalidationHook = null;
    if (testApi.__1907OrganizationRevalidate) delete testApi.__1907OrganizationRevalidate;
    unsubscribe();
    void lastSettledGrants;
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
