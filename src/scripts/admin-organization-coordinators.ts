import type { OrganizationGrantRecord } from '../lib/organization/operations/types';
import {
  coordinatorReviewLapsed,
  planCoordinatorRemoval,
} from '../lib/organization/operations/admin-access';
import { grantIsActive } from '../lib/organization/operations/permissions';
import {
  COORDINATOR_REVIEW_CAPABILITY,
  DEFAULT_GRANT_DAYS,
  MAX_GRANT_DAYS,
  isGroupId,
} from '../lib/organization/operations/types';
import { createAsyncAction } from '../lib/ui/async-action';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';
import {
  accessSnapshotMatches,
  grantExpiresAtMs,
  snapshotAccess,
  writeBlockedReason,
  type OrganizationAccessMeta,
  type OrganizationAccessSnapshot,
  type OrganizationRuntimeState,
} from './admin-organization-shared';

/**
 * Administrator-only website coordinator access for one existing group (milestone 1B). Lists the
 * accounts whose grant for this group includes coordinator review, and grants, renews or removes it
 * through the grant adapter (version-checked, audited, transactional). It never edits other
 * capabilities, and it is not a general grant editor.
 *
 * It follows the group page's access subscription: a pending check hides the section and cancels any
 * read; unchanged access resumes an interrupted read; any other change clears everything and retires
 * operations from the earlier access.
 */

type GrantRow = OrganizationGrantRecord & { id: string; version: number };
type Account = { displayName?: string | null; email?: string | null; role?: string } | null;

function dateText(ms: number | null): string {
  return ms === null ? 'an unknown date' : new Date(ms).toLocaleDateString('en-US', { dateStyle: 'medium' });
}

export function createCoordinatorAccessSection(): {
  handle: (state: OrganizationRuntimeState | null, meta?: OrganizationAccessMeta) => void;
} {
  const root = document.querySelector<HTMLElement>('[data-coordinator-access]');
  const status = root?.querySelector<HTMLElement>('[data-coordinator-status]') ?? null;
  const list = root?.querySelector<HTMLElement>('[data-coordinator-list]') ?? null;
  const findForm = root?.querySelector<HTMLFormElement>('[data-coordinator-find]') ?? null;
  const emailInput = root?.querySelector<HTMLInputElement>('[data-coordinator-email]') ?? null;
  const candidateBox = root?.querySelector<HTMLElement>('[data-coordinator-candidate]') ?? null;
  const candidateText = root?.querySelector<HTMLElement>('[data-coordinator-candidate-text]') ?? null;
  const daysInput = root?.querySelector<HTMLInputElement>('[data-coordinator-days]') ?? null;
  const grantButton = root?.querySelector<HTMLButtonElement>('[data-coordinator-grant]') ?? null;
  if (!root || !status || !list || !findForm || !emailInput || !candidateBox || !candidateText || !grantButton) {
    return { handle: () => undefined };
  }

  const rawId = new URLSearchParams(window.location.search).get('id')?.trim() ?? '';
  const groupId = isGroupId(rawId) ? rawId : null;

  let access: OrganizationAccessSnapshot | null = null;
  let writeBlocked: string | null = 'Checking organization access…';
  /** Increments whenever access changes; operations from an earlier epoch change nothing. */
  let epoch = 0;
  let readToken = 0;
  let loaded = false;
  let inFlight = false;
  let interrupted = false;
  let lock = new OperationLock();
  let candidate: { uid: string; label: string } | null = null;

  const owns = (mine: number) => mine === epoch && access !== null && accessSnapshotMatches(access);

  const grantAction = () => {
    const mine = epoch;
    return createAsyncAction(grantButton, { busy: 'Granting…' }, lock, { owns: () => mine === epoch });
  };
  let grantHandle = grantAction();

  const clearCandidate = () => {
    candidate = null;
    candidateBox.hidden = true;
    candidateText.textContent = '';
  };

  const clearAll = () => {
    grantHandle.reset();
    epoch += 1;
    readToken += 1;
    lock = new OperationLock();
    grantHandle = grantAction();
    access = null;
    loaded = false;
    inFlight = false;
    interrupted = false;
    list.replaceChildren();
    status.textContent = '';
    emailInput.value = '';
    if (daysInput) daysInput.value = String(DEFAULT_GRANT_DAYS);
    clearCandidate();
    root.hidden = true;
  };

  const days = (): number => {
    const value = Number(daysInput?.value ?? DEFAULT_GRANT_DAYS);
    return Number.isInteger(value) && value >= 1 && value <= MAX_GRANT_DAYS ? value : DEFAULT_GRANT_DAYS;
  };

  const actor = () => (access ? { uid: access.uid } : null);

  /** Runs one mutation for this epoch, then reloads the list if the epoch is unchanged. */
  const mutate = async (mine: number, work: () => Promise<string>) => {
    if (!owns(mine)) return;
    if (writeBlocked) {
      status.textContent = writeBlocked;
      return;
    }
    // A result that lands during an access check is not shown; the list reloads once access settles unchanged.
    const settleLater = () => {
      if (mine === epoch) interrupted = true;
    };
    try {
      const message = await work();
      if (!owns(mine)) return settleLater();
      notify(message, 'success');
      status.textContent = message;
    } catch (error) {
      if (!owns(mine)) return settleLater();
      const text = humanizeError(error);
      status.textContent = text;
      notify(text, 'error');
    }
    if (owns(mine)) await load(mine);
    else settleLater();
  };

  const rowFor = (grant: GrantRow, account: Account, mine: number): HTMLLIElement => {
    const item = document.createElement('li');
    item.className = 'rounded-lg border border-line p-3 dark:border-line-dark';
    item.dataset.coordinatorRow = grant.uid;
    const nowMs = Date.now();
    const active = grantIsActive(grant, nowMs);
    const state = active ? 'active' : grant.status === 'revoked' ? 'removed' : 'expired';
    item.dataset.coordinatorState = state;

    const who = document.createElement('p');
    who.className = 'font-bold break-all';
    who.textContent = account ? [account.displayName, account.email].filter(Boolean).join(' · ') : 'Account not found';
    const when = document.createElement('p');
    when.className = 'text-sm text-muted dark:text-mist';
    const expires = dateText(grantExpiresAtMs(grant));
    when.textContent =
      state === 'active' ? `Active until ${expires}` : state === 'expired' ? `Expired on ${expires}` : 'Removed';
    item.append(who, when);
    const others = grant.capabilities.filter((capability) => capability !== COORDINATOR_REVIEW_CAPABILITY).length;
    if (others > 0) {
      const note = document.createElement('p');
      note.className = 'text-sm text-muted dark:text-mist';
      note.textContent = `This account also holds ${others} other capabilit${others === 1 ? 'y' : 'ies'} for this group. They are not changed here.`;
      item.append(note);
    }

    const actions = document.createElement('p');
    actions.className = 'mt-2 flex flex-wrap gap-2';
    const button = (label: string, busy: string, key: string, run: () => Promise<string>, confirmText?: string) => {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = 'btn btn-secondary text-sm';
      node.textContent = label;
      node.dataset[key] = grant.uid;
      node.disabled = Boolean(writeBlocked);
      const handle = createAsyncAction(node, { busy }, lock, { owns: () => owns(mine) && node.isConnected });
      node.addEventListener('click', () => {
        if (!owns(mine) || handle.busy) return;
        if (confirmText && !window.confirm(confirmText)) return;
        void handle.run(() => mutate(mine, run));
      });
      actions.append(node);
    };
    const name = account?.displayName || account?.email || 'this account';
    if (coordinatorReviewLapsed(grant, nowMs)) {
      button('Renew coordinator access', 'Renewing…', 'coordinatorRenew', async () => {
        const { organizationDb, renewCoordinatorReview } = await import('../lib/firebase/organization');
        const by = actor();
        if (!by) throw new Error('Organization access changed.');
        await renewCoordinatorReview(organizationDb(), by, grant.id, grant.version, days());
        return `Coordinator access renewed for ${name}. Lapsed capabilities other than coordinator review were not restored.`;
      });
    }
    if (planCoordinatorRemoval(grant, nowMs).kind !== 'inactive') {
      button(
        'Remove coordinator access',
        'Removing…',
        'coordinatorRemove',
        async () => {
          const { organizationDb, removeCoordinatorReview } = await import('../lib/firebase/organization');
          const by = actor();
          if (!by) throw new Error('Organization access changed.');
          const outcome = await removeCoordinatorReview(organizationDb(), by, grant.id, grant.version);
          return outcome === 'revoked'
            ? `Coordinator access removed for ${name}.`
            : `Coordinator access removed for ${name}. Their other capabilities for this group are unchanged.`;
        },
        `Remove coordinator access for ${name}? They will no longer see shared expressions of interest for this group.`,
      );
    }
    if (actions.childElementCount > 0) item.append(actions);
    return item;
  };

  const load = async (mine: number) => {
    if (!groupId || !owns(mine)) return;
    const token = ++readToken;
    inFlight = true;
    status.textContent = 'Loading website coordinators…';
    const fresh = () => token === readToken && owns(mine);
    try {
      const [{ listGroupGrants, organizationClientDb }, { getManagedUser }] = await Promise.all([
        import('../lib/firebase/organization'),
        import('../lib/firebase/users'),
      ]);
      const grants = (await listGroupGrants(organizationClientDb(), groupId)).filter((grant) =>
        grant.capabilities.includes(COORDINATOR_REVIEW_CAPABILITY),
      ) as GrantRow[];
      const accounts = await Promise.all(grants.map((grant) => getManagedUser(grant.uid).catch(() => null)));
      if (!fresh()) return;
      inFlight = false;
      loaded = true;
      list.replaceChildren(...grants.map((grant, index) => rowFor(grant, accounts[index] ?? null, mine)));
      status.textContent =
        grants.length === 0
          ? 'No website coordinators for this group.'
          : writeBlocked ?? `${grants.length} website coordinator record${grants.length === 1 ? '' : 's'}.`;
    } catch (error) {
      if (!fresh()) return;
      inFlight = false;
      status.textContent = humanizeError(error);
    }
  };

  findForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const mine = epoch;
    if (!owns(mine) || lock.isBusy) return;
    clearCandidate();
    const email = emailInput.value.trim();
    if (!email) {
      status.textContent = 'Enter the email of a registered website account.';
      return;
    }
    status.textContent = 'Finding the account…';
    void (async () => {
      try {
        const { findManagedUserByEmail } = await import('../lib/firebase/users');
        const found = await findManagedUserByEmail(email);
        if (!owns(mine)) return;
        if (!found) {
          status.textContent = 'No registered account uses that email. The person must sign in to this site once first.';
          return;
        }
        if (found.role === 'administrator') {
          status.textContent = 'Website administrators already review every group’s expressions of interest.';
          return;
        }
        if (found.uid === access?.uid) {
          status.textContent = 'You cannot grant access to yourself.';
          return;
        }
        candidate = { uid: found.uid, label: [found.displayName, found.email].filter(Boolean).join(' · ') };
        candidateText.textContent = `${candidate.label} (website role: ${found.role.replace(/-/g, ' ')})`;
        candidateBox.hidden = false;
        grantButton.disabled = Boolean(writeBlocked);
        status.textContent = writeBlocked ?? '';
      } catch (error) {
        if (!owns(mine)) return;
        status.textContent = humanizeError(error);
      }
    })();
  });

  grantButton.addEventListener('click', () => {
    const mine = epoch;
    const target = candidate;
    if (!groupId || !target || !owns(mine) || grantHandle.busy) return;
    void grantHandle.run(() =>
      mutate(mine, async () => {
        const { grantCoordinatorReview, organizationDb } = await import('../lib/firebase/organization');
        const by = actor();
        if (!by) throw new Error('Organization access changed.');
        const outcome = await grantCoordinatorReview(organizationDb(), by, { uid: target.uid, groupId, days: days() });
        if (owns(mine)) {
          clearCandidate();
          emailInput.value = '';
        }
        switch (outcome) {
          case 'created':
            return `Coordinator access granted to ${target.label}.`;
          case 'added':
            return `Coordinator review added for ${target.label}. Their other capabilities and expiry date are unchanged.`;
          case 'renewed':
            return `Coordinator access renewed for ${target.label}. Lapsed capabilities other than coordinator review were not restored.`;
          default:
            return `${target.label} already has coordinator access for this group.`;
        }
      }),
    );
  });

  return {
    handle(state, meta) {
      if (meta?.pending) {
        root.hidden = true;
        if (inFlight) {
          interrupted = true;
          inFlight = false;
          readToken += 1;
        }
        return;
      }
      if (!state || meta?.error || state.role !== 'administrator' || !groupId || !state.persistenceAvailable) {
        clearAll();
        return;
      }
      const sameAccess = Boolean(meta?.sameAccess) && access !== null && access.uid === state.uid && access.accessKey === state.accessKey;
      if (!sameAccess) clearAll();
      access = snapshotAccess(state);
      writeBlocked = writeBlockedReason(state);
      grantButton.disabled = Boolean(writeBlocked) || grantHandle.busy;
      root.hidden = false;
      const resume = interrupted || !loaded;
      interrupted = false;
      if (resume && !lock.isBusy) void load(epoch);
    },
  };
}
