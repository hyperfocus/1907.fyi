import { countUnreadNotifications } from '../lib/firebase/notification-inbox';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';

function paintBadge(count: number): void {
  document.querySelectorAll<HTMLElement>('[data-notification-badge]').forEach((badge) => {
    if (count <= 0) {
      badge.classList.add('hidden');
      badge.textContent = '';
      badge.removeAttribute('aria-label');
      return;
    }
    const label = count > 99 ? '99+' : String(count);
    badge.textContent = label;
    badge.classList.remove('hidden');
    badge.setAttribute('aria-label', `${label} unread`);
  });

  document.querySelectorAll<HTMLAnchorElement>('[data-notification-bell]').forEach((bell) => {
    bell.setAttribute('aria-label', count > 0 ? `Notifications, ${count} unread` : 'Notifications');
  });
}

export function initNotificationBell(): void {
  if (!isFirebaseConfigured()) {
    paintBadge(0);
    return;
  }

  let authGeneration = 0;
  let actorUid: string | null = null;

  const refresh = async (expected: number, uid: string) => {
    try {
      const count = await countUnreadNotifications(uid);
      if (expected !== authGeneration || actorUid !== uid) return;
      paintBadge(count);
    } catch {
      if (expected !== authGeneration || actorUid !== uid) return;
      paintBadge(0);
    }
  };

  const apply = (session: AuthSession) => {
    authGeneration += 1;
    const expected = authGeneration;
    if (!session.user) {
      actorUid = null;
      paintBadge(0);
      return;
    }
    actorUid = session.user.uid;
    if (!operationalMutationsAllowed()) {
      // Still allow reading inbox on preview; mutations are gated elsewhere.
    }
    void refresh(expected, session.user.uid);
  };

  subscribeToAuthSession(apply);

  window.addEventListener('1907:notifications-changed', () => {
    if (!actorUid) return;
    const expected = authGeneration;
    void refresh(expected, actorUid);
  });
}
