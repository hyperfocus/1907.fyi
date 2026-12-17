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

const root = document.querySelector('[data-admin-users]');
if (root) {
  const opLock = new OperationLock();
  const refreshAction = createAsyncAction(el<HTMLButtonElement>('users-refresh'), { busy: 'Refreshing…' }, opLock);
  const loadMoreAction = createAsyncAction(el<HTMLButtonElement>('users-load-more'), { busy: 'Loading…' }, opLock);
  const saveAction = createAsyncAction(el<HTMLButtonElement>('users-role-save'), { busy: 'Saving…' }, opLock);
  const auditMoreAction = createAsyncAction(el<HTMLButtonElement>('users-audit-more'), { busy: 'Loading…' }, opLock);

  let actorUid: string | null = null;
  let loaded: ManagedUserProfile[] = [];
  let listCursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let auditCursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let selected: ManagedUserProfile | null = null;
  let loadedUpdatedAt = 0;
  let audits: (UserRoleAuditRecord & { id: string })[] = [];
  let ready = false;

  const listEl = el<HTMLUListElement>('users-list');
  const emptyEl = el<HTMLElement>('users-empty');
  const detailEl = document.querySelector('[data-users-detail]') as HTMLElement;
  const rolePanel = document.querySelector('[data-users-role-panel]') as HTMLElement;
  const roleReadonly = el<HTMLElement>('users-role-readonly');
  const roleDiff = el<HTMLElement>('users-role-diff');
  const roleError = el<HTMLElement>('users-role-error');

  const currentQuery = () => ({
    role: (el<HTMLSelectElement>('users-filter-role').value || '') as SiteRole | '',
    sort: el<HTMLSelectElement>('users-sort').value as UserListSort,
  });

  const searchNeedle = () => el<HTMLInputElement>('users-search').value.trim().toLowerCase();

  const visibleUsers = () => loaded.filter((user) => matchesSearch(user, searchNeedle()));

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
    const next = el<HTMLSelectElement>('users-next-role').value as AssignableWebsiteRole;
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

  const showDetail = async (user: ManagedUserProfile) => {
    selected = user;
    loadedUpdatedAt = timestampMillis(user.updatedAt);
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

    if (canAssign) {
      el<HTMLSelectElement>('users-next-role').value = user.role;
      el<HTMLTextAreaElement>('users-role-reason').value = '';
      roleError.hidden = true;
      updateRoleDiff();
    }

    audits = [];
    auditCursor = null;
    try {
      const page = await listUserRoleAuditsPage(user.uid);
      audits = page.items;
      auditCursor = page.nextCursor;
      renderAudits(Boolean(page.nextCursor));
    } catch (error) {
      renderAudits(false);
      setStatus(`Account loaded, but role history could not load (${humanizeError(error)}).`, true);
    }

    renderList(Boolean(listCursor));
  };

  const reloadList = async (reset: boolean) => {
    if (reset) {
      loaded = [];
      listCursor = null;
    }
    const page = await readListPage({
      ...currentQuery(),
      cursor: reset ? null : listCursor,
    });
    loaded = reset ? page.items : [...loaded, ...page.items];
    listCursor = page.nextCursor;
    renderList(Boolean(page.nextCursor));
    if (selected) {
      const fresh = loaded.find((row) => row.uid === selected!.uid);
      if (fresh) selected = fresh;
    }
  };

  const applyCommit = async (result: UserRoleCommitResult, message: string) => {
    const index = loaded.findIndex((row) => row.uid === result.value.uid);
    if (index >= 0) loaded[index] = result.value;
    else loaded.unshift(result.value);
    await showDetail(result.value);
    if (result.refreshError) {
      setStatus(
        `${message} The list or record could not refresh (${result.refreshError}). Do not save again — the write already succeeded.`,
        true,
      );
      notify('Saved, but refresh failed. Do not duplicate the change.', 'error');
      return;
    }
    setStatus(message);
    notify(message, 'success');
  };

  root.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest('[data-user-id]');
    if (!(button instanceof HTMLElement)) return;
    const uid = button.getAttribute('data-user-id');
    if (!uid) return;
    const user = loaded.find((row) => row.uid === uid);
    if (!user) return;
    void showDetail(user);
  });

  el<HTMLInputElement>('users-search').addEventListener('input', () => {
    renderList(Boolean(listCursor));
  });

  el<HTMLSelectElement>('users-filter-role').addEventListener('change', () => {
    void refreshAction.run(async () => {
      try {
        await reloadList(true);
        setStatus('Website accounts refreshed.');
      } catch (error) {
        setStatus(`Could not load website accounts (${humanizeError(error)}).`, true);
      }
    });
  });

  el<HTMLSelectElement>('users-sort').addEventListener('change', () => {
    void refreshAction.run(async () => {
      try {
        await reloadList(true);
        setStatus('Website accounts refreshed.');
      } catch (error) {
        setStatus(`Could not load website accounts (${humanizeError(error)}).`, true);
      }
    });
  });

  el<HTMLSelectElement>('users-next-role').addEventListener('change', () => updateRoleDiff());

  el<HTMLButtonElement>('users-refresh').addEventListener('click', () => {
    void refreshAction.run(async () => {
      try {
        await reloadList(true);
        if (selected) {
          const latest = await readUser(selected.uid);
          if (latest) await showDetail(latest);
        }
        setStatus('Website accounts refreshed.');
      } catch (error) {
        setStatus(`Refresh failed (${humanizeError(error)}).`, true);
        notify(humanizeError(error), 'error');
      }
    });
  });

  el<HTMLButtonElement>('users-load-more').addEventListener('click', () => {
    void loadMoreAction.run(async () => {
      try {
        await reloadList(false);
        setStatus(`Loaded ${loaded.length} website accounts.`);
      } catch (error) {
        setStatus(`Could not load more accounts (${humanizeError(error)}).`, true);
      }
    });
  });

  el<HTMLButtonElement>('users-audit-more').addEventListener('click', () => {
    if (!selected) return;
    void auditMoreAction.run(async () => {
      try {
        const page = await listUserRoleAuditsPage(selected!.uid, undefined, auditCursor);
        audits = [...audits, ...page.items];
        auditCursor = page.nextCursor;
        renderAudits(Boolean(page.nextCursor));
      } catch (error) {
        setStatus(`Could not load more role history (${humanizeError(error)}).`, true);
      }
    });
  });

  el<HTMLButtonElement>('users-role-save').addEventListener('click', () => {
    void saveAction.run(async () => {
      roleError.hidden = true;
      if (!selected || !actorUid) return;
      if (!isAssignableWebsiteRole(selected.role)) {
        roleError.textContent = 'Administrator accounts stay read-only in this tool.';
        roleError.hidden = false;
        return;
      }
      const nextRole = el<HTMLSelectElement>('users-next-role').value as AssignableWebsiteRole;
      const reason = el<HTMLTextAreaElement>('users-role-reason').value.trim();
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

      try {
        const result = await changeUserWebsiteRole({
          targetUid: selected.uid,
          actorUid,
          nextRole,
          reason,
          expectedUpdatedAtMs: loadedUpdatedAt,
          expectedRole: selected.role,
        });
        await applyCommit(result, `Updated website role for ${result.value.displayName} to ${roleLabel(result.value.role)}.`);
      } catch (error) {
        if (isStaleUserRoleError(error)) {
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
      ready = false;
      actorUid = null;
      loaded = [];
      selected = null;
      listEl.replaceChildren();
      detailEl.hidden = true;
      setStatus('Website account administration requires the administrator role.');
      return;
    }
    actorUid = session.user.uid;
    if (ready) return;
    ready = true;
    void refreshAction.run(async () => {
      try {
        await reloadList(true);
        setStatus('Ready. Select a website account to review roles and history.');
      } catch (error) {
        setStatus(`Could not load website accounts (${humanizeError(error)}).`, true);
      }
    });
  });
}

