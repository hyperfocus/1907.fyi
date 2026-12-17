import {
  dismissNotification,
  listInboxNotificationsPage,
  markNotificationRead,
  markNotificationsRead,
  type InboxPage,
} from '../lib/firebase/notification-inbox';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';
import type { InboxNotificationDoc } from '../lib/notifications/types';
import { categoryLabels } from '../lib/notifications/labels';

function el<T extends HTMLElement>(selector: string): T | null {
  return document.querySelector(selector);
}

function formatWhen(value: unknown): string {
  if (!value) return '';
  const date =
    value instanceof Date
      ? value
      : typeof value === 'object' && value && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function'
        ? (value as { toDate: () => Date }).toDate()
        : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function initNotificationCenter(): void {
  const root = el<HTMLElement>('[data-notification-center]');
  if (!root || !isFirebaseConfigured()) return;

  const status = el<HTMLElement>('[data-notification-status]');
  const list = el<HTMLUListElement>('[data-notification-list]');
  const empty = el<HTMLElement>('[data-notification-empty]');
  const more = el<HTMLButtonElement>('[data-notification-more]');
  const markAll = el<HTMLButtonElement>('[data-notification-mark-all]');
  const signedOut = el<HTMLElement>('[data-notification-signed-out]');
  const signedIn = el<HTMLElement>('[data-notification-signed-in]');

  let authGeneration = 0;
  let actorUid: string | null = null;
  let cursor: InboxPage['nextCursor'] = null;
  let loaded: InboxNotificationDoc[] = [];
  const lock = new OperationLock();

  const setStatus = (message: string) => {
    if (status) status.textContent = message;
  };

  const clearPrivateUi = () => {
    cursor = null;
    loaded = [];
    setStatus('');
    paint();
    if (more) more.hidden = true;
  };

  const paint = () => {
    if (!list || !empty) return;
    list.replaceChildren();
    if (loaded.length === 0) {
      empty.hidden = false;
      if (markAll) markAll.hidden = true;
      return;
    }
    empty.hidden = true;
    if (markAll) markAll.hidden = false;

    for (const item of loaded) {
      const li = document.createElement('li');
      li.className =
        'rounded-xl border border-line px-4 py-3 dark:border-line-dark' +
        (item.readAt ? '' : ' bg-cream/60 dark:bg-night-2');
      li.dataset.notificationId = item.id;

      const header = document.createElement('div');
      header.className = 'flex items-start justify-between gap-3';

      const title = document.createElement(item.href ? 'a' : 'p');
      title.className = 'font-bold text-navy-900 dark:text-fog';
      title.textContent = item.title;
      if (item.href && title instanceof HTMLAnchorElement) {
        title.href = item.href;
        title.classList.add('underline-offset-4', 'hover:underline');
      }

      const when = document.createElement('p');
      when.className = 'shrink-0 text-xs text-muted dark:text-mist';
      when.textContent = formatWhen(item.createdAt);

      header.append(title, when);

      const body = document.createElement('p');
      body.className = 'mt-1 text-sm text-muted dark:text-mist';
      body.textContent = item.body;

      const meta = document.createElement('p');
      meta.className = 'mt-2 text-xs text-muted dark:text-mist';
      meta.textContent = categoryLabels[item.category] ?? item.category;

      const actions = document.createElement('div');
      actions.className = 'mt-3 flex flex-wrap gap-2';

      if (!item.readAt) {
        const readBtn = document.createElement('button');
        readBtn.type = 'button';
        readBtn.className = 'btn btn-secondary';
        readBtn.textContent = 'Mark read';
        readBtn.addEventListener('click', () => void onMarkRead(item.id));
        actions.append(readBtn);
      }

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'btn btn-secondary';
      dismissBtn.textContent = 'Dismiss';
      dismissBtn.addEventListener('click', () => void onDismiss(item.id));
      actions.append(dismissBtn);

      li.append(header, body, meta, actions);
      list.append(li);
    }
  };

  const loadPage = async (expected: number, uid: string, append: boolean) => {
    setStatus(append ? 'Loading more…' : 'Loading notifications…');
    try {
      const page = await listInboxNotificationsPage(uid, undefined, append ? cursor : null);
      if (expected !== authGeneration || actorUid !== uid) return;
      loaded = append ? [...loaded, ...page.items] : page.items;
      cursor = page.nextCursor;
      if (more) more.hidden = !page.nextCursor;
      setStatus('');
      paint();
      window.dispatchEvent(new CustomEvent('1907:notifications-changed'));
    } catch (error) {
      if (expected !== authGeneration || actorUid !== uid) return;
      setStatus(humanizeError(error));
      if (!append) {
        loaded = [];
        paint();
      }
      if (more) more.hidden = true;
    }
  };

  const onMarkRead = async (id: string) => {
    const markUid = actorUid;
    const markGen = authGeneration;
    if (!markUid || !operationalMutationsAllowed()) {
      notify('Notification updates are unavailable in this environment.');
      return;
    }
    await lock.run(async () => {
      if (markGen !== authGeneration || actorUid !== markUid) return;
      await markNotificationRead(markUid, id);
      if (markGen !== authGeneration || actorUid !== markUid) return;
      loaded = loaded.map((item) => (item.id === id ? { ...item, readAt: new Date() } : item));
      paint();
      window.dispatchEvent(new CustomEvent('1907:notifications-changed'));
    });
  };

  const onDismiss = async (id: string) => {
    const dismissUid = actorUid;
    const dismissGen = authGeneration;
    if (!dismissUid || !operationalMutationsAllowed()) {
      notify('Notification updates are unavailable in this environment.');
      return;
    }
    await lock.run(async () => {
      if (dismissGen !== authGeneration || actorUid !== dismissUid) return;
      await dismissNotification(dismissUid, id);
      if (dismissGen !== authGeneration || actorUid !== dismissUid) return;
      loaded = loaded.filter((item) => item.id !== id);
      paint();
      window.dispatchEvent(new CustomEvent('1907:notifications-changed'));
    });
  };

  markAll?.addEventListener('click', () => {
    const markUid = actorUid;
    const markGen = authGeneration;
    if (!markUid || !operationalMutationsAllowed()) {
      notify('Notification updates are unavailable in this environment.');
      return;
    }
    const ids = loaded.filter((item) => !item.readAt).map((item) => item.id);
    if (ids.length === 0) return;
    void lock.run(async () => {
      if (markGen !== authGeneration || actorUid !== markUid) return;
      await markNotificationsRead(markUid, ids);
      if (markGen !== authGeneration || actorUid !== markUid) return;
      loaded = loaded.map((item) => ({ ...item, readAt: item.readAt ?? new Date() }));
      paint();
      window.dispatchEvent(new CustomEvent('1907:notifications-changed'));
    });
  });

  more?.addEventListener('click', () => {
    const moreUid = actorUid;
    const moreGen = authGeneration;
    if (!moreUid || !cursor) return;
    void loadPage(moreGen, moreUid, true);
  });

  const apply = (session: AuthSession) => {
    authGeneration += 1;
    const expected = authGeneration;
    // Clear previous account UI immediately on every auth change, including direct switches.
    clearPrivateUi();
    if (!session.user) {
      actorUid = null;
      if (signedOut) signedOut.hidden = false;
      if (signedIn) signedIn.hidden = true;
      return;
    }
    actorUid = session.user.uid;
    if (signedOut) signedOut.hidden = true;
    if (signedIn) signedIn.hidden = false;
    void loadPage(expected, session.user.uid, false);
  };

  subscribeToAuthSession(apply);
}
