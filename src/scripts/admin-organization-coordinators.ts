import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { getAuthSession, subscribeToAuthSession } from '../lib/firebase/session';
import {
  coordinatorReviewLapsed,
  planCoordinatorRemoval,
  type StandaloneCapability,
} from '../lib/organization/operations/admin-access';
import { grantIsActive } from '../lib/organization/operations/permissions';
import {
  COORDINATOR_REVIEW_CAPABILITY,
  FIND_VOLUNTEERS_CAPABILITY,
  MAX_GRANT_DAYS,
  RECORD_ATTENDANCE_CAPABILITY,
  isGroupId,
  type OrganizationGrantRecord,
} from '../lib/organization/operations/types';
import { createAsyncAction, type AsyncActionHandle } from '../lib/ui/async-action';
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
import { installInterestTestDelay, interestTestPause } from './interest-test-delay';

/**
 * Administrator-only website coordinator access for one existing group (milestone 1B). Lists every
 * account whose grant for this group includes coordinator review (paged, from the server), and grants,
 * renews or removes it through the grant adapter (version-checked, audited, transactional). It never
 * edits other capabilities, and it is not a general grant editor.
 *
 * Lifecycle, following the group page's access subscription:
 * - A pending check hides the section and cancels any list read or account search in flight.
 * - Unchanged access resumes an interrupted read or search, and reloads the list after a change that
 *   finished during the check. A reload that has to wait for the operation lock runs when it is free.
 * - Any other change, or a different signed-in account, clears everything and retires earlier work.
 * - Each change captures who is acting, under which access check, for which account, group, grant
 *   revision and duration when it is started. After every asynchronous step it checks that all of that
 *   still holds and that the same account is signed in; otherwise it stops without writing.
 */

type GrantRow = OrganizationGrantRecord & { id: string; version: number };
type Account = { displayName?: string | null; email?: string | null; role?: string } | null;
type Cursor = QueryDocumentSnapshot<DocumentData> | null;

/** Everything a change depends on, fixed when the administrator starts it. */
type Operation = Readonly<{
  epoch: number;
  actorUid: string;
  generation: number;
  accessKey: string;
  groupId: string;
  targetUid: string;
  label: string;
  days: number | null;
  grantId: string | null;
  grantVersion: number | null;
}>;

const PAGE_SIZE = 100;

function dateText(ms: number | null): string {
  return ms === null ? 'an unknown date' : new Date(ms).toLocaleDateString('en-US', { dateStyle: 'medium' });
}

/** A whole number of days from 1 to the maximum, or null. Nothing is silently replaced by the default. */
export function parseGrantDays(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value >= 1 && value <= MAX_GRANT_DAYS ? value : null;
}

/** What one section grants, and how it describes it. */
export interface StandaloneAccessCopy {
  root: string;
  capability: StandaloneCapability;
  /** "Coordinator access", as a sentence subject. */
  access: string;
  /** "coordinator review", the capability itself. */
  capabilityName: string;
  /** "website coordinator", one listed account. */
  holder: string;
  /** What removal stops, completing "They will no longer …". */
  removal: string;
  /** Why administrators are not candidates. */
  administrators: string;
  /** Emulator test pause points: `${pauses}-list`, `-search`, `-start`, `-write`. */
  pauses: 'coordinator' | 'finder' | 'attendance';
}

export const coordinatorAccessCopy: StandaloneAccessCopy = {
  root: '[data-coordinator-access]',
  capability: COORDINATOR_REVIEW_CAPABILITY,
  access: 'Coordinator access',
  capabilityName: 'coordinator review',
  holder: 'website coordinator',
  removal: 'see shared expressions of interest for this group',
  administrators: 'Website administrators already review every group’s expressions of interest.',
  pauses: 'coordinator',
};

export const findVolunteersAccessCopy: StandaloneAccessCopy = {
  root: '[data-finder-access]',
  capability: FIND_VOLUNTEERS_CAPABILITY,
  access: 'Find volunteers access',
  capabilityName: 'find volunteers',
  holder: 'volunteer finder',
  removal: 'search this group’s opportunities for willing volunteers, send invitations or see invitations already sent',
  administrators:
    'Administrator accounts cannot hold group access. Ask the person to use an ordinary member account for volunteer search.',
  pauses: 'finder',
};

export const attendanceAccessCopy: StandaloneAccessCopy = {
  root: '[data-attendance-access]',
  capability: RECORD_ATTENDANCE_CAPABILITY,
  access: 'Attendance access',
  capabilityName: 'attendance recording',
  holder: 'attendance recorder',
  removal: 'see the roster of this group’s started volunteer dates or record attendance',
  administrators:
    'Administrator accounts cannot hold group access. Website administrators and volunteer organizers already record attendance.',
  pauses: 'attendance',
};

export function createCoordinatorAccessSection(copy: StandaloneAccessCopy = coordinatorAccessCopy): {
  handle: (state: OrganizationRuntimeState | null, meta?: OrganizationAccessMeta) => void;
} {
  const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  const root = document.querySelector<HTMLElement>(copy.root);
  const status = root?.querySelector<HTMLElement>('[data-coordinator-status]') ?? null;
  const list = root?.querySelector<HTMLElement>('[data-coordinator-list]') ?? null;
  const moreButton = root?.querySelector<HTMLButtonElement>('[data-coordinator-more]') ?? null;
  const findForm = root?.querySelector<HTMLFormElement>('[data-coordinator-find]') ?? null;
  const emailInput = root?.querySelector<HTMLInputElement>('[data-coordinator-email]') ?? null;
  const candidateBox = root?.querySelector<HTMLElement>('[data-coordinator-candidate]') ?? null;
  const candidateText = root?.querySelector<HTMLElement>('[data-coordinator-candidate-text]') ?? null;
  const daysInput = root?.querySelector<HTMLInputElement>('[data-coordinator-days]') ?? null;
  const grantButton = root?.querySelector<HTMLButtonElement>('[data-coordinator-grant]') ?? null;
  if (!root || !status || !list || !findForm || !emailInput || !candidateBox || !candidateText || !grantButton || !daysInput) {
    return { handle: () => undefined };
  }
  installInterestTestDelay();

  const rawId = new URLSearchParams(window.location.search).get('id')?.trim() ?? '';
  const groupId = isGroupId(rawId) ? rawId : null;
  const defaultDays = daysInput.value;

  let access: OrganizationAccessSnapshot | null = null;
  let writeBlocked: string | null = 'Checking organization access…';
  /** Increments whenever access changes; work from an earlier epoch changes nothing. */
  let epoch = 0;
  let lock = new OperationLock();

  // List reads.
  let readToken = 0;
  let loaded = false;
  /** Rows currently shown, so a reload keeps the pages the administrator opened. */
  let shown = 0;
  let cursor: Cursor = null;
  let readInFlight = false;
  /** A reload is owed: a read was interrupted, or a change finished during an access check. */
  let reloadOwed = false;

  // Account search.
  let searchToken = 0;
  let searchInFlight: string | null = null;
  let searchInterrupted: string | null = null;
  let candidate: { uid: string; label: string; email: string; epoch: number; search: number } | null = null;

  /** Settled access for this epoch, still current in the shared runtime. */
  const owns = (mine: number) => mine === epoch && access !== null && accessSnapshotMatches(access);

  /** Whether the change may still run: same epoch, same settled access, same signed-in administrator. */
  const stillAuthorized = (op: Operation) =>
    owns(op.epoch) &&
    access !== null &&
    access.uid === op.actorUid &&
    access.generation === op.generation &&
    access.accessKey === op.accessKey &&
    access.role === 'administrator' &&
    getAuthSession().user?.uid === op.actorUid &&
    !writeBlocked;

  const grantAction = () => {
    const mine = epoch;
    return createAsyncAction(grantButton, { busy: 'Granting…' }, lock, { owns: () => mine === epoch });
  };
  let grantHandle: AsyncActionHandle = grantAction();

  const clearCandidate = () => {
    candidate = null;
    candidateBox.hidden = true;
    candidateText.textContent = '';
  };

  const setMore = (visible: boolean, busy = false) => {
    if (!moreButton) return;
    moreButton.hidden = !visible;
    moreButton.disabled = busy;
    moreButton.textContent = busy
      ? 'Loading…'
      : copy === coordinatorAccessCopy
        ? 'Load more coordinators'
        : `Load more ${copy.holder}s`;
  };

  const clearAll = () => {
    grantHandle.reset();
    epoch += 1;
    readToken += 1;
    searchToken += 1;
    lock = new OperationLock();
    grantHandle = grantAction();
    access = null;
    loaded = false;
    shown = 0;
    cursor = null;
    readInFlight = false;
    reloadOwed = false;
    searchInFlight = null;
    searchInterrupted = null;
    list.replaceChildren();
    setMore(false);
    status.textContent = '';
    emailInput.value = '';
    daysInput.value = defaultDays;
    clearCandidate();
    root.hidden = true;
  };

  /** Runs an owed reload once nothing holds the lock and access is settled for this epoch. */
  const flushReload = () => {
    if (!reloadOwed || lock.isBusy || readInFlight || !owns(epoch)) return;
    reloadOwed = false;
    void load(epoch, 'reload');
  };

  const readDays = (): number | null => {
    const days = parseGrantDays(daysInput.value);
    if (days === null) {
      status.textContent = `Enter a whole number of days from 1 to ${MAX_GRANT_DAYS}.`;
      daysInput.focus();
    }
    return days;
  };

  /** A change fixed to this moment's administrator, access check, account, group and parameters. */
  const operation = (input: Omit<Operation, 'epoch' | 'actorUid' | 'generation' | 'accessKey' | 'groupId'>): Operation | null => {
    if (!groupId || !access || !owns(epoch) || access.role !== 'administrator') return null;
    return Object.freeze({
      ...input,
      epoch,
      actorUid: access.uid,
      generation: access.generation,
      accessKey: access.accessKey,
      groupId,
    });
  };

  /**
   * Runs one change. Nothing is written unless the operation is still authorized after the adapter
   * loads; the write uses the operation's own administrator identity. A result that lands during an
   * access check is not shown; the list reloads once access settles unchanged.
   */
  const mutate = async (
    op: Operation,
    work: (mod: typeof import('../lib/firebase/organization'), actor: { uid: string }) => Promise<string>,
  ) => {
    if (!stillAuthorized(op)) {
      if (op.epoch === epoch && writeBlocked) status.textContent = writeBlocked;
      return;
    }
    let started = false;
    try {
      const mod = await import('../lib/firebase/organization');
      await interestTestPause(`${copy.pauses}-start`);
      if (!stillAuthorized(op)) {
        if (op.epoch === epoch) {
          status.textContent = 'Organization access was being checked again, so nothing was changed. Try again once it finishes.';
        }
        return;
      }
      started = true;
      const message = await work(mod, { uid: op.actorUid });
      await interestTestPause(`${copy.pauses}-write`);
      if (op.epoch !== epoch) return;
      reloadOwed = true;
      if (!owns(op.epoch)) return;
      notify(message, 'success');
      status.textContent = message;
    } catch (error) {
      if (op.epoch !== epoch) return;
      if (started) reloadOwed = true;
      if (!owns(op.epoch)) return;
      const text = humanizeError(error);
      status.textContent = text;
      notify(text, 'error');
    }
  };

  /** Starts a change through an action handle, then runs any reload it owes once the lock is free. */
  const runChange = (handle: AsyncActionHandle, op: Operation, work: Parameters<typeof mutate>[1]) => {
    void handle.run(() => mutate(op, work)).finally(flushReload);
  };

  const rowFor = (grant: GrantRow, account: Account, mine: number): HTMLLIElement => {
    const item = document.createElement('li');
    item.className = 'rounded-lg border border-line p-3 dark:border-line-dark';
    item.dataset.coordinatorRow = grant.uid;
    const nowMs = Date.now();
    const active = grantIsActive(grant, nowMs);
    const state = active ? 'active' : grant.status === 'revoked' ? 'removed' : 'expired';
    item.dataset.coordinatorState = state;
    item.dataset.coordinatorVersion = String(grant.version);

    const who = document.createElement('p');
    who.className = 'font-bold break-all';
    who.textContent = account ? [account.displayName, account.email].filter(Boolean).join(' · ') : 'Account not found';
    const when = document.createElement('p');
    when.className = 'text-sm text-muted dark:text-mist';
    const expires = dateText(grantExpiresAtMs(grant));
    when.textContent =
      state === 'active' ? `Active until ${expires}` : state === 'expired' ? `Expired on ${expires}` : 'Removed';
    item.append(who, when);
    const others = grant.capabilities.filter((capability) => capability !== copy.capability).length;
    if (others > 0) {
      const note = document.createElement('p');
      note.className = 'text-sm text-muted dark:text-mist';
      note.textContent = `This account also holds ${others} other capabilit${others === 1 ? 'y' : 'ies'} for this group. They are not changed here.`;
      item.append(note);
    }

    const actions = document.createElement('p');
    actions.className = 'mt-2 flex flex-wrap gap-2';
    const name = account?.displayName || account?.email || 'this account';
    const button = (
      label: string,
      busy: string,
      key: string,
      start: () => Operation | null,
      work: Parameters<typeof mutate>[1],
      confirmText?: string,
    ) => {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = `btn ${key === 'coordinatorRemove' ? 'btn-danger' : 'btn-secondary'} text-sm`;
      node.textContent = label;
      node.dataset[key] = grant.uid;
      node.disabled = Boolean(writeBlocked);
      const handle = createAsyncAction(node, { busy }, lock, { owns: () => mine === epoch && node.isConnected });
      node.addEventListener('click', () => {
        if (!owns(mine) || handle.busy) return;
        const op = start();
        if (!op) return;
        if (confirmText && !window.confirm(confirmText)) return;
        runChange(handle, op, work);
      });
      actions.append(node);
    };
    const fixed = { targetUid: grant.uid, label: name, grantId: grant.id, grantVersion: grant.version };
    if (coordinatorReviewLapsed(grant, nowMs, copy.capability)) {
      let renewOp: Operation | null = null;
      button(
        `Renew ${copy.access.toLowerCase()}`,
        'Renewing…',
        'coordinatorRenew',
        () => {
          const days = readDays();
          renewOp = days === null ? null : operation({ ...fixed, days });
          return renewOp;
        },
        async (mod, actor) => {
          const op = renewOp!;
          await mod.renewCoordinatorReview(mod.organizationDb(), actor, op.grantId!, op.grantVersion!, op.days!, copy.capability);
          return `${copy.access} renewed for ${op.label} for ${op.days} days. Lapsed capabilities other than ${copy.capabilityName} were not restored.`;
        },
      );
    }
    if (planCoordinatorRemoval(grant, nowMs, copy.capability).kind !== 'inactive') {
      let removeOp: Operation | null = null;
      button(
        `Remove ${copy.access.toLowerCase()}`,
        'Removing…',
        'coordinatorRemove',
        () => {
          removeOp = operation({ ...fixed, days: null });
          return removeOp;
        },
        async (mod, actor) => {
          const op = removeOp!;
          const outcome = await mod.removeCoordinatorReview(mod.organizationDb(), actor, op.grantId!, op.grantVersion!, copy.capability);
          return outcome === 'revoked'
            ? `${copy.access} removed for ${op.label}.`
            : `${copy.access} removed for ${op.label}. Their other capabilities for this group are unchanged.`;
        },
        `Remove ${copy.access.toLowerCase()} for ${name}? They will no longer ${copy.removal}.`,
      );
    }
    if (actions.childElementCount > 0) item.append(actions);
    return item;
  };

  /**
   * `reload` reads again from the first page, at least as many rows as are shown, and replaces them.
   * `more` appends the next page. Every read cancels earlier ones.
   */
  const load = async (mine: number, kind: 'reload' | 'more') => {
    if (!groupId || !owns(mine)) return;
    const token = ++readToken;
    readInFlight = true;
    const depth = kind === 'more' ? 1 : Math.max(1, shown);
    const from = kind === 'more' ? cursor : null;
    if (kind === 'more') setMore(true, true);
    else if (!loaded) status.textContent = `Loading ${copy.holder}s…`;
    const fresh = () => token === readToken && owns(mine);
    try {
      const [{ listCoordinatorGrants, organizationClientDb }, { getManagedUserFromServer }] = await Promise.all([
        import('../lib/firebase/organization'),
        import('../lib/firebase/users'),
      ]);
      const grants: GrantRow[] = [];
      let next: Cursor = from;
      do {
        if (!fresh()) return;
        const page = await listCoordinatorGrants(organizationClientDb(), groupId, next, PAGE_SIZE, copy.capability);
        grants.push(...(page.items as GrantRow[]));
        next = page.nextCursor;
      } while (next && grants.length < depth);
      const accounts = await Promise.all(grants.map((grant) => getManagedUserFromServer(grant.uid).catch(() => null)));
      await interestTestPause(`${copy.pauses}-list`);
      if (!fresh()) return;
      readInFlight = false;
      loaded = true;
      cursor = next;
      const rows = grants.map((grant, index) => rowFor(grant, accounts[index] ?? null, mine));
      if (kind === 'more') {
        list.append(...rows);
        shown += rows.length;
      } else {
        list.replaceChildren(...rows);
        shown = rows.length;
      }
      setMore(Boolean(next));
      status.textContent =
        shown === 0
          ? `No ${copy.holder}s for this group.`
          : writeBlocked ??
            `${shown} ${copy.holder} record${shown === 1 ? '' : 's'}${next ? ' shown. More are available.' : '.'}`;
    } catch (error) {
      if (!fresh()) return;
      readInFlight = false;
      if (kind === 'more') setMore(Boolean(cursor));
      status.textContent = humanizeError(error);
    } finally {
      if (token === readToken) readInFlight = false;
      flushReload();
    }
  };

  moreButton?.addEventListener('click', () => {
    if (!owns(epoch) || !cursor || readInFlight) return;
    void load(epoch, 'more');
  });

  /** Only the latest search can fill the candidate, and only while its email is still in the box. */
  const search = (email: string) => {
    const mine = epoch;
    if (!owns(mine)) return;
    const token = ++searchToken;
    searchInFlight = email;
    searchInterrupted = null;
    clearCandidate();
    status.textContent = 'Finding the account…';
    const fresh = () => token === searchToken && owns(mine) && emailInput.value.trim() === email;
    void (async () => {
      try {
        const { findManagedUserByEmail } = await import('../lib/firebase/users');
        const found = await findManagedUserByEmail(email);
        await interestTestPause(`${copy.pauses}-search`);
        if (!fresh()) return;
        searchInFlight = null;
        if (!found) {
          status.textContent = 'No registered account uses that email. The person must sign in to this site once first.';
          return;
        }
        if (found.role === 'administrator') {
          status.textContent = copy.administrators;
          return;
        }
        if (found.uid === access?.uid) {
          status.textContent = 'You cannot grant access to yourself.';
          return;
        }
        const label = [found.displayName, found.email].filter(Boolean).join(' · ');
        candidate = { uid: found.uid, label, email, epoch: mine, search: token };
        candidateText.textContent = `${label} (website role: ${found.role.replace(/-/g, ' ')})`;
        candidateBox.hidden = false;
        grantButton.disabled = Boolean(writeBlocked) || grantHandle.busy;
        status.textContent = writeBlocked ?? '';
      } catch (error) {
        if (!fresh()) return;
        searchInFlight = null;
        status.textContent = humanizeError(error);
      }
    })();
  };

  emailInput.addEventListener('input', () => {
    // A different email invalidates the earlier search and its candidate.
    searchToken += 1;
    searchInFlight = null;
    searchInterrupted = null;
    if (candidate) {
      clearCandidate();
      status.textContent = '';
    }
  });

  findForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!owns(epoch)) return;
    const email = emailInput.value.trim();
    if (!email) {
      searchToken += 1;
      clearCandidate();
      status.textContent = 'Enter the email of a registered website account.';
      return;
    }
    search(email);
  });

  grantButton.addEventListener('click', () => {
    const target = candidate;
    if (!target || grantHandle.busy) return;
    if (target.epoch !== epoch || target.search !== searchToken || emailInput.value.trim() !== target.email) {
      clearCandidate();
      return;
    }
    const days = readDays();
    if (days === null) return;
    const op = operation({ targetUid: target.uid, label: target.label, days, grantId: null, grantVersion: null });
    if (!op) return;
    runChange(grantHandle, op, async (mod, actor) => {
      const outcome = await mod.grantCoordinatorReview(mod.organizationDb(), actor, {
        uid: op.targetUid,
        groupId: op.groupId,
        days: op.days!,
        capability: copy.capability,
      });
      if (op.epoch === epoch && candidate?.uid === op.targetUid) {
        clearCandidate();
        emailInput.value = '';
      }
      switch (outcome) {
        case 'created':
          return `${copy.access} granted to ${op.label} for ${op.days} days.`;
        case 'added':
          return `${capitalized(copy.capabilityName)} added for ${op.label}. Their other capabilities and expiry date are unchanged.`;
        case 'renewed':
          return `${copy.access} renewed for ${op.label} for ${op.days} days. Lapsed capabilities other than ${copy.capabilityName} were not restored.`;
        default:
          return `${op.label} already has ${copy.access.toLowerCase()} for this group.`;
      }
    });
  });

  // A different signed-in account clears everything at once, before the access check settles.
  subscribeToAuthSession((session) => {
    if (access && session.user?.uid !== access.uid) clearAll();
  });

  return {
    handle(state, meta) {
      if (meta?.pending) {
        root.hidden = true;
        if (readInFlight) {
          readInFlight = false;
          readToken += 1;
          reloadOwed = true;
          setMore(Boolean(cursor));
        }
        if (searchInFlight) {
          searchInterrupted = searchInFlight;
          searchInFlight = null;
          searchToken += 1;
        }
        return;
      }
      if (!state || meta?.error || state.role !== 'administrator' || !groupId || !state.persistenceAvailable) {
        clearAll();
        return;
      }
      const sameAccess =
        Boolean(meta?.sameAccess) && access !== null && access.uid === state.uid && access.accessKey === state.accessKey;
      if (!sameAccess) clearAll();
      access = snapshotAccess(state);
      writeBlocked = writeBlockedReason(state);
      grantButton.disabled = Boolean(writeBlocked) || grantHandle.busy;
      root.hidden = false;
      if (!loaded) reloadOwed = true;
      flushReload();
      const resumeSearch = searchInterrupted;
      searchInterrupted = null;
      if (resumeSearch && emailInput.value.trim() === resumeSearch) search(resumeSearch);
    },
  };
}
