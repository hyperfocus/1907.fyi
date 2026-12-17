import {
  isAssignableWebsiteRole,
  permissionChangeSummary,
  roleLabel,
  type AssignableWebsiteRole,
  type SiteRole,
} from '../lib/access';
import { FIREBASE_USE_EMULATORS } from '../lib/firebase/config';
import {
  changeUserWebsiteRole,
  getManagedUser,
  isStaleUserRoleError,
  listManagedUsersPage,
  listUserRoleAuditsPage,
  type UserPage,
  type UserRoleCommitResult,
} from '../lib/firebase/users';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { createAsyncAction } from '../lib/ui/async-action';
import { humanizeError } from '../lib/ui/errors';
import { FormController } from '../lib/ui/form-controller';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';
import type { ManagedUserProfile, UserListSort, UserRoleAuditRecord } from '../lib/users/types';
import { Timestamp, type DocumentData, type QueryDocumentSnapshot } from 'firebase/firestore';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function setStatus(message: string, isError = false) {
  const node = el<HTMLElement>('users-admin-status');
  node.textContent = message;
  node.classList.toggle('text-red-800', isError);
  node.classList.toggle('dark:text-red-200', isError);
}

function timestampMillis(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (value && typeof value === 'object' && typeof (value as { toMillis?: () => number }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis();
  }
  return Number.NaN;
}

function formatWhen(value: unknown): string {
  const ms = timestampMillis(value);
  if (!Number.isFinite(ms)) return 'Unknown';
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/New_York',
  }).format(new Date(ms));
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}

function mergeByUid(existing: ManagedUserProfile[], incoming: ManagedUserProfile[]): ManagedUserProfile[] {
  const map = new Map(existing.map((user) => [user.uid, user]));
  for (const user of incoming) map.set(user.uid, user);
  return [...map.values()];
}

function readListPage(
  options: Parameters<typeof listManagedUsersPage>[0],
): Promise<UserPage<ManagedUserProfile>> {
  if (FIREBASE_USE_EMULATORS) {
    const hook = window.__1907TestAuth?.listManagedUsersPage;
    if (hook) return hook(options);
  }
  return listManagedUsersPage(options);
}

function readUser(uid: string): Promise<ManagedUserProfile | null> {
  if (FIREBASE_USE_EMULATORS) {
    const hook = window.__1907TestAuth?.getManagedUser;
    if (hook) return hook(uid);
  }
  return getManagedUser(uid);
}

function readAudits(
  targetUid: string,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<UserPage<UserRoleAuditRecord & { id: string }>> {
  if (FIREBASE_USE_EMULATORS) {
    const hook = window.__1907TestAuth?.listUserRoleAuditsPage;
    if (hook) return hook(targetUid, undefined, cursor);
  }
  return listUserRoleAuditsPage(targetUid, undefined, cursor);
}

function writeRoleChange(
  input: Parameters<typeof changeUserWebsiteRole>[0],
): Promise<UserRoleCommitResult> {
  if (FIREBASE_USE_EMULATORS) {
    const hook = window.__1907TestAuth?.changeUserWebsiteRole;
    if (hook) return hook(input);
  }
  return changeUserWebsiteRole(input);
}

function avatarMarkup(user: ManagedUserProfile): string {
  if (user.photoURL) {
    return `<img src="${escapeAttr(user.photoURL)}" alt="" class="h-12 w-12 rounded-full object-cover bg-paper-2 dark:bg-night-3" width="48" height="48" loading="lazy" />`;
  }
  return `<span class="inline-flex h-12 w-12 items-center justify-center rounded-full bg-navy-900 text-sm font-bold text-cream dark:bg-fog dark:text-night" aria-hidden="true">${escapeHtml(initials(user.displayName || user.email))}</span>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replaceAll("'", '&#39;');
}

function matchesSearch(user: ManagedUserProfile, needle: string): boolean {
  if (!needle) return true;
  const hay = `${user.displayName} ${user.email}`.toLowerCase();
  return hay.includes(needle);
}

const DISCARD_ROLE_EDITS =
  'Discard unsaved website role changes for this account? Your proposed role and reason will be lost.';

const root = document.querySelector('[data-admin-users]');
if (root) {
  const opLock = new OperationLock();
  const refreshAction = createAsyncAction(el<HTMLButtonElement>('users-refresh'), { busy: 'Refreshing…' }, opLock);
  const loadMoreAction = createAsyncAction(el<HTMLButtonElement>('users-load-more'), { busy: 'Loading…' }, opLock);
  const saveAction = createAsyncAction(el<HTMLButtonElement>('users-role-save'), { busy: 'Saving…' }, opLock);
  const auditMoreAction = createAsyncAction(el<HTMLButtonElement>('users-audit-more'), { busy: 'Loading…' }, opLock);

  const roleForm = el<HTMLFormElement>('users-role-form');
  const nextRoleEl = el<HTMLSelectElement>('users-next-role');
  const reasonEl = el<HTMLTextAreaElement>('users-role-reason');
  const formUi = new FormController({
    form: roleForm,
    summary: el<HTMLElement>('users-role-form-summary'),
    fieldMap: {
      role: 'users-next-role',
      reason: 'users-role-reason',
    },
    snapshot: () =>
      JSON.stringify({
        role: nextRoleEl.value,
        reason: reasonEl.value,
      }),
  });
  const releaseUnload = formUi.guardUnload(true);
  window.addEventListener('pagehide', () => releaseUnload());

  let actorUid: string | null = null;
  let loaded: ManagedUserProfile[] = [];
  let listCursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let auditCursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let selected: ManagedUserProfile | null = null;
  let loadedUpdatedAt = 0;
  let audits: (UserRoleAuditRecord & { id: string })[] = [];
  let ready = false;
  let selectionGeneration = 0;
  /** Bumps when administrator access is revoked or replaced; stale async work must stop. */
  let authGeneration = 0;
  let lastRoleFilter = '';
  let lastSort = 'displayName-asc';

  const listEl = el<HTMLUListElement>('users-list');
  const emptyEl = el<HTMLElement>('users-empty');
  const detailEl = document.querySelector('[data-users-detail]') as HTMLElement;
  const rolePanel = document.querySelector('[data-users-role-panel]') as HTMLElement;
  const roleReadonly = el<HTMLElement>('users-role-readonly');
  const roleDiff = el<HTMLElement>('users-role-diff');
  const roleError = el<HTMLElement>('users-role-error');

  const isAuthorized = (expectedAuthGeneration: number) =>
    ready && expectedAuthGeneration === authGeneration && Boolean(actorUid);

  const currentQuery = () => ({
    role: (el<HTMLSelectElement>('users-filter-role').value || '') as SiteRole | '',
    sort: el<HTMLSelectElement>('users-sort').value as UserListSort,
  });

  const searchNeedle = () => el<HTMLInputElement>('users-search').value.trim().toLowerCase();

  const visibleUsers = () => loaded.filter((user) => matchesSearch(user, searchNeedle()));

  const setControlsBusy = (busy: boolean) => {
    for (const id of ['users-refresh', 'users-load-more', 'users-role-save', 'users-audit-more']) {
      const node = document.getElementById(id);
      if (node instanceof HTMLButtonElement) node.disabled = busy || node.classList.contains('is-loading');
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-user-id]')) {
      button.disabled = busy;
    }
    el<HTMLSelectElement>('users-filter-role').disabled = busy;
    el<HTMLSelectElement>('users-sort').disabled = busy;
  };
  opLock.subscribe(setControlsBusy);

  const updateListNote = (hasMore: boolean) => {
    const note = el<HTMLElement>('users-list-note');
    const roleFilter = el<HTMLSelectElement>('users-filter-role').value;
    const searching = Boolean(searchNeedle());
    const parts = [
      `Loaded ${loaded.length} website account${loaded.length === 1 ? '' : 's'}${hasMore ? ' (more available)' : ''}.`,
    ];
    if (roleFilter) {
      parts.push(`Role filter is applied in Firestore for each page.`);
    }
    if (searching) {
      parts.push(`Name/email search applies only to accounts already loaded.`);
    }
    note.textContent = parts.join(' ');
  };

  const renderList = (hasMore: boolean) => {
    const items = visibleUsers();
    el<HTMLElement>('users-list-count').textContent = `${items.length} shown`;
    emptyEl.hidden = items.length > 0;
    listEl.replaceChildren();
    for (const user of items) {
      const li = document.createElement('li');
      const selectedClass =
        selected?.uid === user.uid
          ? 'border-navy-900 dark:border-fog'
          : 'border-line dark:border-line-dark';
      li.innerHTML = `
        <button type="button" class="flex w-full items-start gap-3 rounded-2xl border ${selectedClass} bg-cream p-4 text-left no-underline dark:bg-night-2" data-user-id="${escapeAttr(user.uid)}">
          ${avatarMarkup(user)}
          <span class="min-w-0 flex-1">
            <span class="block font-sans text-xl text-navy-900 dark:text-fog">${escapeHtml(user.displayName || 'Unnamed')}</span>
            <span class="mt-1 block break-all text-sm text-muted dark:text-mist">${escapeHtml(user.email)}</span>
            <span class="mt-2 inline-flex rounded-lg bg-paper-2 px-2 py-1 text-xs font-bold dark:bg-night-3">${escapeHtml(roleLabel(user.role))}</span>
            <span class="mt-2 block text-xs text-muted dark:text-mist">Created ${escapeHtml(formatWhen(user.createdAt))}</span>
          </span>
        </button>
      `;
      listEl.append(li);
    }
    el<HTMLButtonElement>('users-load-more').hidden = !hasMore;
    updateListNote(hasMore);
    setControlsBusy(opLock.isBusy);
  };

  const clearAuditsUi = () => {
    audits = [];
    auditCursor = null;
    renderAudits(false);
  };

  const renderAudits = (hasMore: boolean) => {
    const list = el<HTMLUListElement>('users-audit-list');
    const empty = el<HTMLElement>('users-audit-empty');
    list.replaceChildren();
    empty.hidden = audits.length > 0;
    for (const row of audits) {
      const li = document.createElement('li');
      li.className = 'rounded-xl border border-line px-3 py-2 dark:border-line-dark';
      li.innerHTML = `
        <p class="font-bold">${escapeHtml(roleLabel(row.beforeRole))} → ${escapeHtml(roleLabel(row.afterRole))}</p>
        <p class="mt-1 text-muted dark:text-mist">${escapeHtml(formatWhen(row.at))}</p>
        <p class="mt-1">${escapeHtml(row.reason)}</p>
        <p class="mt-1 font-mono text-xs text-muted dark:text-mist">by ${escapeHtml(row.byUid)}</p>
      `;
      list.append(li);
    }
    el<HTMLButtonElement>('users-audit-more').hidden = !hasMore;
  };

  const updateRoleDiff = () => {
    if (!selected || !isAssignableWebsiteRole(selected.role)) {
      roleDiff.hidden = true;
      return;
    }
    const next = nextRoleEl.value as AssignableWebsiteRole;
    if (next === selected.role) {
      roleDiff.hidden = true;
      return;
    }
    const summary = permissionChangeSummary(selected.role, next);
    const gained =
      summary.gained.length > 0
        ? `<p><span class="font-bold">Permissions gained</span>: ${escapeHtml(summary.gained.join('; '))}</p>`
        : `<p><span class="font-bold">Permissions gained</span>: none</p>`;
    const removed =
      summary.removed.length > 0
        ? `<p class="mt-2"><span class="font-bold">Permissions removed</span>: ${escapeHtml(summary.removed.join('; '))}</p>`
        : `<p class="mt-2"><span class="font-bold">Permissions removed</span>: none</p>`;
    roleDiff.innerHTML = gained + removed;
    roleDiff.hidden = false;
  };

  const resetRoleForm = (user: ManagedUserProfile, canAssign: boolean) => {
    formUi.clearErrors();
    roleError.hidden = true;
    if (canAssign && isAssignableWebsiteRole(user.role)) {
      nextRoleEl.value = user.role;
      reasonEl.value = '';
      updateRoleDiff();
    } else {
      roleDiff.hidden = true;
    }
    formUi.markClean();
  };

  const paintDetailChrome = (user: ManagedUserProfile) => {
    detailEl.hidden = false;
    el<HTMLElement>('users-detail-name').textContent = user.displayName || 'Unnamed';
    el<HTMLElement>('users-detail-email').textContent = user.email;
    el<HTMLElement>('users-detail-role').textContent = roleLabel(user.role);
    el<HTMLElement>('users-detail-created').textContent = formatWhen(user.createdAt);
    el<HTMLElement>('users-detail-updated').textContent = formatWhen(user.updatedAt);
    el<HTMLElement>('users-detail-uid').textContent = user.uid;

    const photo = el<HTMLImageElement>('users-detail-photo');
    if (user.photoURL) {
      photo.hidden = false;
      photo.src = user.photoURL;
      photo.alt = '';
    } else {
      photo.hidden = true;
      photo.removeAttribute('src');
    }

    const isSelf = Boolean(actorUid && user.uid === actorUid);
    const isAdminTarget = user.role === 'administrator';
    const canAssign = !isSelf && !isAdminTarget && isAssignableWebsiteRole(user.role);

    rolePanel.hidden = !canAssign;
    roleReadonly.hidden = canAssign;
    if (isSelf) {
      roleReadonly.textContent = 'You cannot change your own website role.';
    } else if (isAdminTarget) {
      roleReadonly.textContent =
        'Administrator accounts are read-only here. Elevation and recovery use the privileged bootstrap script.';
    } else {
      roleReadonly.textContent = '';
    }

    el<HTMLElement>('users-detail-notes').textContent = canAssign
      ? 'Changing this website role updates navigation and write access for the signed-in person on their next profile sync. It does not verify Moose membership.'
      : 'This account cannot receive an in-portal role change.';

    return canAssign;
  };

  const showDetail = async (user: ManagedUserProfile, options: { resetForm?: boolean } = {}) => {
    const authGen = authGeneration;
    if (!isAuthorized(authGen)) return;
    const generation = ++selectionGeneration;
    const resetForm = options.resetForm !== false;
    selected = user;
    loadedUpdatedAt = timestampMillis(user.updatedAt);

    clearAuditsUi();
    const canAssign = paintDetailChrome(user);
    if (resetForm) resetRoleForm(user, canAssign);
    else updateRoleDiff();

    renderList(Boolean(listCursor));

    try {
      const page = await readAudits(user.uid);
      if (!isAuthorized(authGen) || generation !== selectionGeneration || selected?.uid !== user.uid) {
        return;
      }
      audits = page.items;
      auditCursor = page.nextCursor;
      renderAudits(Boolean(page.nextCursor));
    } catch (error) {
      if (!isAuthorized(authGen) || generation !== selectionGeneration || selected?.uid !== user.uid) {
        return;
      }
      renderAudits(false);
      setStatus(`Account loaded, but role history could not load (${humanizeError(error)}).`, true);
    }
  };

  const confirmDiscardEdits = (message = DISCARD_ROLE_EDITS): boolean => {
    if (!formUi.isDirty()) return true;
    return window.confirm(message);
  };

  const reloadList = async (reset: boolean, authGen = authGeneration): Promise<boolean> => {
    if (!isAuthorized(authGen)) return false;
    if (reset) {
      loaded = [];
      listCursor = null;
    }
    const page = await readListPage({
      ...currentQuery(),
      cursor: reset ? null : listCursor,
    });
    if (!isAuthorized(authGen)) return false;
    loaded = reset ? page.items : mergeByUid(loaded, page.items);
    listCursor = page.nextCursor;
    renderList(Boolean(page.nextCursor));
    if (selected) {
      const fresh = loaded.find((row) => row.uid === selected!.uid);
      if (fresh) selected = fresh;
    }
    return true;
  };

  const reconcileLoadedAfterRoleChange = (user: ManagedUserProfile) => {
    const roleFilter = el<HTMLSelectElement>('users-filter-role').value;
    const matchesFilter = !roleFilter || user.role === roleFilter;
    const without = loaded.filter((row) => row.uid !== user.uid);
    loaded = matchesFilter ? mergeByUid(without, [user]) : without;
  };

  const applyCommit = async (
    result: UserRoleCommitResult,
    message: string,
    authGen: number,
  ): Promise<boolean> => {
    if (!isAuthorized(authGen)) return false;
    reconcileLoadedAfterRoleChange(result.value);
    await showDetail(result.value, { resetForm: true });
    if (!isAuthorized(authGen)) return false;
    formUi.markClean();
    if (result.refreshError) {
      setStatus(
        `${message} The list or record could not refresh (${result.refreshError}). Do not save again — the write already succeeded.`,
        true,
      );
      notify('Saved, but refresh failed. Do not duplicate the change.', 'error');
      return true;
    }
    setStatus(message);
    notify(message, 'success');
    return true;
  };

  const selectAccount = async (uid: string) => {
    const authGen = authGeneration;
    if (!isAuthorized(authGen)) return;
    if (selected?.uid === uid && !formUi.isDirty()) return;
    if (!confirmDiscardEdits()) return;
    if (!isAuthorized(authGen)) return;
    const user = loaded.find((row) => row.uid === uid);
    if (!user) return;
    await showDetail(user, { resetForm: true });
    if (!isAuthorized(authGen)) return;
    setStatus(`Reviewing ${user.displayName || user.email}.`);
  };

  const wipeRestrictedDetails = () => {
    el<HTMLElement>('users-detail-name').textContent = '';
    el<HTMLElement>('users-detail-email').textContent = '';
    el<HTMLElement>('users-detail-role').textContent = '';
    el<HTMLElement>('users-detail-created').textContent = '';
    el<HTMLElement>('users-detail-updated').textContent = '';
    el<HTMLElement>('users-detail-uid').textContent = '';
    el<HTMLElement>('users-detail-notes').textContent = '';
    const photo = el<HTMLImageElement>('users-detail-photo');
    photo.hidden = true;
    photo.removeAttribute('src');
    rolePanel.hidden = true;
    roleReadonly.hidden = true;
    roleReadonly.textContent = '';
    roleDiff.hidden = true;
    roleDiff.replaceChildren();
    roleError.hidden = true;
    roleError.textContent = '';
    if (nextRoleEl.options.length > 0) nextRoleEl.selectedIndex = 0;
    reasonEl.value = '';
    formUi.clearErrors();
    formUi.markClean();
  };

  const clearAdministration = (message: string) => {
    authGeneration += 1;
    selectionGeneration += 1;
    ready = false;
    actorUid = null;
    loaded = [];
    listCursor = null;
    selected = null;
    loadedUpdatedAt = 0;
    clearAuditsUi();
    wipeRestrictedDetails();
    listEl.replaceChildren();
    detailEl.hidden = true;
    emptyEl.hidden = true;
    el<HTMLButtonElement>('users-load-more').hidden = true;
    el<HTMLElement>('users-list-count').textContent = '';
    el<HTMLElement>('users-list-note').textContent = '';
    setStatus(message);
  };

  root.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest('[data-user-id]');
    if (!(button instanceof HTMLElement)) return;
    const uid = button.getAttribute('data-user-id');
    if (!uid) return;
    void opLock.run(() => selectAccount(uid));
  });

  el<HTMLInputElement>('users-search').addEventListener('input', () => {
    renderList(Boolean(listCursor));
  });

  el<HTMLSelectElement>('users-filter-role').addEventListener('change', () => {
    void refreshAction.run(async () => {
      const authGen = authGeneration;
      if (!isAuthorized(authGen)) return;
      if (!confirmDiscardEdits()) {
        el<HTMLSelectElement>('users-filter-role').value = lastRoleFilter;
        return;
      }
      lastRoleFilter = el<HTMLSelectElement>('users-filter-role').value;
      try {
        const loadedOk = await reloadList(true, authGen);
        if (!loadedOk || !isAuthorized(authGen)) return;
        if (selected) {
          await showDetail(selected, { resetForm: true });
          if (!isAuthorized(authGen)) return;
        }
        setStatus('Website accounts refreshed.');
      } catch (error) {
        if (!isAuthorized(authGen)) return;
        setStatus(`Could not load website accounts (${humanizeError(error)}).`, true);
      }
    });
  });

  el<HTMLSelectElement>('users-sort').addEventListener('change', () => {
    void refreshAction.run(async () => {
      const authGen = authGeneration;
      if (!isAuthorized(authGen)) return;
      if (!confirmDiscardEdits()) {
        el<HTMLSelectElement>('users-sort').value = lastSort;
        return;
      }
      lastSort = el<HTMLSelectElement>('users-sort').value;
      try {
        const loadedOk = await reloadList(true, authGen);
        if (!loadedOk || !isAuthorized(authGen)) return;
        if (selected) {
          await showDetail(selected, { resetForm: true });
          if (!isAuthorized(authGen)) return;
        }
        setStatus('Website accounts refreshed.');
      } catch (error) {
        if (!isAuthorized(authGen)) return;
        setStatus(`Could not load website accounts (${humanizeError(error)}).`, true);
      }
    });
  });

  nextRoleEl.addEventListener('change', () => updateRoleDiff());

  el<HTMLButtonElement>('users-refresh').addEventListener('click', () => {
    void refreshAction.run(async () => {
      const authGen = authGeneration;
      if (!isAuthorized(authGen)) return;
      try {
        if (selected) {
          if (
            !confirmDiscardEdits(
              'Reload the selected account and discard unsaved website role changes?',
            )
          ) {
            const kept = await reloadList(true, authGen);
            if (!kept || !isAuthorized(authGen)) return;
            setStatus('List refreshed. Your website role edits were kept.');
            return;
          }
        }
        if (!isAuthorized(authGen)) return;
        const loadedOk = await reloadList(true, authGen);
        if (!loadedOk || !isAuthorized(authGen)) return;
        if (selected) {
          const latest = await readUser(selected.uid);
          if (!isAuthorized(authGen)) return;
          if (latest) await showDetail(latest, { resetForm: true });
          if (!isAuthorized(authGen)) return;
        }
        setStatus('Website accounts refreshed.');
      } catch (error) {
        if (!isAuthorized(authGen)) return;
        setStatus(`Refresh failed (${humanizeError(error)}).`, true);
        notify(humanizeError(error), 'error');
      }
    });
  });

  el<HTMLButtonElement>('users-load-more').addEventListener('click', () => {
    void loadMoreAction.run(async () => {
      const authGen = authGeneration;
      if (!isAuthorized(authGen)) return;
      try {
        const loadedOk = await reloadList(false, authGen);
        if (!loadedOk || !isAuthorized(authGen)) return;
        setStatus(`Loaded ${loaded.length} website accounts.`);
      } catch (error) {
        if (!isAuthorized(authGen)) return;
        setStatus(`Could not load more accounts (${humanizeError(error)}).`, true);
      }
    });
  });

  el<HTMLButtonElement>('users-audit-more').addEventListener('click', () => {
    if (!selected) return;
    void auditMoreAction.run(async () => {
      const authGen = authGeneration;
      if (!isAuthorized(authGen)) return;
      const uid = selected!.uid;
      const generation = selectionGeneration;
      try {
        const page = await readAudits(uid, auditCursor);
        if (!isAuthorized(authGen) || generation !== selectionGeneration || selected?.uid !== uid) {
          return;
        }
        audits = [...audits, ...page.items];
        auditCursor = page.nextCursor;
        renderAudits(Boolean(page.nextCursor));
      } catch (error) {
        if (!isAuthorized(authGen) || generation !== selectionGeneration || selected?.uid !== uid) {
          return;
        }
        setStatus(`Could not load more role history (${humanizeError(error)}).`, true);
      }
    });
  });

  el<HTMLButtonElement>('users-role-save').addEventListener('click', () => {
    void saveAction.run(async () => {
      const authGen = authGeneration;
      roleError.hidden = true;
      formUi.clearErrors();
      if (!isAuthorized(authGen) || !selected || !actorUid) return;
      if (!isAssignableWebsiteRole(selected.role)) {
        roleError.textContent = 'Administrator accounts stay read-only in this tool.';
        roleError.hidden = false;
        return;
      }
      const nextRole = nextRoleEl.value as AssignableWebsiteRole;
      const reason = reasonEl.value.trim();
      if (!isAssignableWebsiteRole(nextRole)) {
        roleError.textContent = 'Choose a valid website role.';
        roleError.hidden = false;
        return;
      }
      if (nextRole === selected.role) {
        roleError.textContent = 'Choose a different website role before saving.';
        roleError.hidden = false;
        return;
      }
      if (reason.length < 3) {
        roleError.textContent = 'Enter a short administrative reason (at least 3 characters).';
        roleError.hidden = false;
        return;
      }

      const summary = permissionChangeSummary(selected.role, nextRole);
      const confirmed = window.confirm(
        [
          'Confirm website role change',
          '',
          `Account: ${selected.displayName} <${selected.email}>`,
          `Current role: ${roleLabel(selected.role)}`,
          `Proposed role: ${roleLabel(nextRole)}`,
          `Permissions gained: ${summary.gained.length ? summary.gained.join('; ') : 'none'}`,
          `Permissions removed: ${summary.removed.length ? summary.removed.join('; ') : 'none'}`,
          `Reason: ${reason}`,
          '',
          'Save this website role change?',
        ].join('\n'),
      );
      if (!confirmed) return;
      if (!isAuthorized(authGen)) return;

      try {
        const result = await writeRoleChange({
          targetUid: selected.uid,
          actorUid,
          nextRole,
          reason,
          expectedUpdatedAtMs: loadedUpdatedAt,
          expectedRole: selected.role,
        });
        if (!isAuthorized(authGen)) return;
        await applyCommit(
          result,
          `Updated website role for ${result.value.displayName} to ${roleLabel(result.value.role)}.`,
          authGen,
        );
      } catch (error) {
        if (!isAuthorized(authGen)) return;
        if (isStaleUserRoleError(error)) {
          // Keep proposed role + reason so the administrator can refresh and retry.
          setStatus('This account changed since you opened it. Refresh, then try again.', true);
          notify('Account changed since you opened it. Refresh before retrying.', 'error');
          return;
        }
        roleError.textContent = humanizeError(error);
        roleError.hidden = false;
        setStatus(humanizeError(error), true);
        notify(humanizeError(error), 'error');
      }
    });
  });

  subscribeToAuthSession((session: AuthSession) => {
    if (session.status === 'initializing' || session.status === 'idle') return;
    if (!session.user || session.role !== 'administrator') {
      clearAdministration('Website account administration requires the administrator role.');
      return;
    }
    const nextActor = session.user.uid;
    if (ready && actorUid === nextActor) return;
    if (ready && actorUid && actorUid !== nextActor) {
      clearAdministration('Website account administration requires the administrator role.');
    }
    actorUid = nextActor;
    authGeneration += 1;
    const authGen = authGeneration;
    ready = true;
    lastRoleFilter = el<HTMLSelectElement>('users-filter-role').value;
    lastSort = el<HTMLSelectElement>('users-sort').value;
    void refreshAction.run(async () => {
      try {
        const loadedOk = await reloadList(true, authGen);
        if (!loadedOk || !isAuthorized(authGen)) return;
        setStatus('Ready. Select a website account to review roles and history.');
      } catch (error) {
        if (!isAuthorized(authGen)) return;
        setStatus(`Could not load website accounts (${humanizeError(error)}).`, true);
      }
    });
  });
}
