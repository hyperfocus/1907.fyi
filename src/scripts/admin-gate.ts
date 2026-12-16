import { canAccessAdminPortal, canManageUserRoles, type SiteRole } from '../lib/access';
import { authConfigured, subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';

function setHidden(el: Element | null, hidden: boolean): void {
  if (!(el instanceof HTMLElement)) return;
  el.hidden = hidden;
}

function setText(el: Element | null, text: string): void {
  if (el) el.textContent = text;
}

export function initAdminGate(options: { requireUsersManager?: boolean } = {}): void {
  const loading = document.querySelector('[data-admin-loading]');
  const denied = document.querySelector('[data-admin-denied]');
  const ready = document.querySelector('[data-admin-ready]');
  const unconfigured = document.querySelector('[data-admin-unconfigured]');

  if (!authConfigured()) {
    setHidden(loading, true);
    setHidden(denied, true);
    setHidden(ready, true);
    setHidden(unconfigured, false);
    return;
  }

  subscribeToAuthSession((session: AuthSession) => {
    setHidden(loading, false);
    setHidden(unconfigured, true);

    if (!session.user || !session.role) {
      setHidden(ready, true);
      setHidden(denied, false);
      setText(denied?.querySelector('[data-admin-denied-reason]') ?? null, 'Sign in with Google to continue.');
      return;
    }

    const role = session.role as SiteRole;
    const allowed = options.requireUsersManager
      ? canManageUserRoles(role)
      : canAccessAdminPortal(role);

    if (!allowed) {
      setHidden(ready, true);
      setHidden(denied, false);
      setText(
        denied?.querySelector('[data-admin-denied-reason]') ?? null,
        'This account does not have administrative access.',
      );
      return;
    }

    setHidden(denied, true);
    setHidden(ready, false);
    setText(document.querySelector('[data-admin-role-label]'), role.replace(/-/g, ' '));
    setText(
      document.querySelector('[data-admin-user-label]'),
      session.profile?.displayName || session.user.email || 'Signed in',
    );

    document.querySelectorAll('[data-admin-nav-item]').forEach((item) => {
      if (!(item instanceof HTMLElement)) return;
      const roles = (item.dataset.roles || '').split(',').map((value) => value.trim()).filter(Boolean);
      setHidden(item, roles.length > 0 && !roles.includes(role));
    });
  });
}
