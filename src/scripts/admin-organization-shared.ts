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
      // Control is administrator-only. Delegates learn enablement by probing a granted group path:
      // hasOrgCapability requires control.enabled, so permission-denied means operations are off.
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

  return {
    session,
    role: session.role as SiteRole,
    uid: session.user.uid,
    grants,
    operationsEnabled,
    persistenceAvailable,
    mutationsAllowed,
    controlKnown,
    generation,
  };
}

export function isCurrentRuntime(state: OrganizationRuntimeState): boolean {
  return state.generation === runtimeGeneration;
}

export function invalidateOrganizationRuntime(): void {
  runtimeGeneration += 1;
}

export function actorCan(
  state: OrganizationRuntimeState,
  action: OrganizationAction,
  groupId: string | null,
): boolean {
  const grant = groupId ? grantForGroup(state.grants, groupId, Date.now()) : null;
  return canActOnOrganizationGroup({
    role: state.role,
    action,
    groupId,
    grant,
    nowMs: Date.now(),
    operationsEnabled: state.operationsEnabled,
  });
}

export function writeBlockedReason(state: OrganizationRuntimeState): string | null {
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
      : 'Organization operations are off. Scoped grants cannot read or write private organization records until an administrator enables them.';
  }
  if (!state.mutationsAllowed) {
    return 'Operations are enabled in Firestore, but this Hosting preview domain cannot mutate organization records. Emulator testing remains the authorized path.';
  }
  return 'Organization operations are enabled for this emulator or authorized environment. Website permissions are not lodge authority.';
}

export function subscribeOrganizationPage(
  onChange: (state: OrganizationRuntimeState | null, error?: string) => void,
): () => void {
  let lastSession: AuthSession | null = null;

  const emitForSession = (session: AuthSession): void => {
    if (session.status === 'initializing' || session.status === 'idle') {
      onChange(null);
      return;
    }
    if (!organizationReadyVisible()) {
      // Grant holders wait on an async gate check. Stay idle until [data-admin-ready] appears;
      // a MutationObserver below re-runs this once the gate opens.
      onChange(null);
      return;
    }
    if (!session.user || !session.role) {
      invalidateOrganizationRuntime();
      onChange(null);
      return;
    }
    void loadOrganizationRuntime(session)
      .then((state) => {
        if (state && !isCurrentRuntime(state)) return;
        onChange(state);
      })
      .catch((error) => {
        onChange(null, humanizeError(error));
      });
  };

  const ready = document.querySelector('[data-admin-ready]');
  let observer: MutationObserver | null = null;
  if (ready) {
    observer = new MutationObserver(() => {
      if (lastSession) emitForSession(lastSession);
    });
    observer.observe(ready, { attributes: true, attributeFilter: ['hidden'] });
  }

  const unsubscribe = subscribeToAuthSession((session) => {
    lastSession = session;
    emitForSession(session);
  });

  return () => {
    observer?.disconnect();
    unsubscribe();
  };
}

export function groupDetailHref(groupId: string): string {
  return `/admin/organization/group/?id=${encodeURIComponent(groupId)}`;
}
