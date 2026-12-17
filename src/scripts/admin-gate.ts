import { canAccessAdminPath, adminNavFor, type SiteRole } from '../lib/access';
import { authConfigured, retryAuthInitialization, subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';

function setHidden(el: Element | null, hidden: boolean): void {
  if (!(el instanceof HTMLElement)) return;
  el.hidden = hidden;
}

function setText(el: Element | null, text: string): void {
  if (el) el.textContent = text;
}

export function initAdminGate(): void {
  const pathname = window.location.pathname.endsWith('/')
    ? window.location.pathname
    : `${window.location.pathname}/`;

  const loading = document.querySelector('[data-admin-loading]');
  const denied = document.querySelector('[data-admin-denied]');
  const ready = document.querySelector('[data-admin-ready]');
  const unconfigured = document.querySelector('[data-admin-unconfigured]');
  const errorBox = document.querySelector('[data-admin-error]');
  const retry = document.querySelector('[data-admin-retry]');

  retry?.addEventListener('click', () => {
    void retryAuthInitialization();
  });

  if (!authConfigured()) {
    setHidden(loading, true);
    setHidden(denied, true);
    setHidden(ready, true);
    setHidden(errorBox, true);
    setHidden(unconfigured, false);
    return;
  }

  subscribeToAuthSession((session: AuthSession) => {
    if (session.status === 'initializing' || session.status === 'idle') {
      setHidden(loading, false);
      setHidden(denied, true);
      setHidden(ready, true);
      setHidden(unconfigured, true);
      setHidden(errorBox, true);
      return;
    }

    setHidden(loading, true);
    setHidden(unconfigured, true);

    if (session.status === 'error' && !session.user) {
      setHidden(ready, true);
      setHidden(denied, true);
      setHidden(errorBox, false);
      setText(errorBox?.querySelector('[data-admin-error-reason]') ?? null, session.error || 'Authentication failed.');
      return;
    }

    if (!session.user) {
      setHidden(ready, true);
      setHidden(errorBox, true);
      setHidden(denied, false);
      setText(denied?.querySelector('[data-admin-denied-reason]') ?? null, 'Sign in with Google to continue.');
      return;
    }

    if (session.status === 'error' || !session.role) {
      setHidden(ready, true);
      setHidden(denied, true);
      setHidden(errorBox, false);
      setText(
        errorBox?.querySelector('[data-admin-error-reason]') ?? null,
        session.error || 'Your profile could not be loaded. Retry or sign out and sign in again.',
      );
      return;
    }

    const role = session.role as SiteRole;
    if (!canAccessAdminPath(pathname, role)) {
      setHidden(ready, true);
      setHidden(errorBox, true);
      setHidden(denied, false);
      setText(
        denied?.querySelector('[data-admin-denied-reason]') ?? null,
        'This account does not have permission for this administrative page.',
      );
      // Hide the ready shell so a live demotion cannot leave restricted UI visible.
      // Do not destroy the DOM; page scripts still need their mounts.
      return;
    }

    setHidden(denied, true);
    setHidden(errorBox, true);
    setHidden(ready, false);
    setText(document.querySelector('[data-admin-role-label]'), role.replace(/-/g, ' '));
    setText(
      document.querySelector('[data-admin-user-label]'),
      session.profile?.displayName || session.user.email || 'Signed in',
    );

    const allowedHrefs = new Set(adminNavFor(role).map((item) => item.href));
    document.querySelectorAll('[data-admin-nav-item]').forEach((item) => {
      if (!(item instanceof HTMLElement)) return;
      const href = item.getAttribute('href') || '';
      setHidden(item, !allowedHrefs.has(href));
    });
  });
}
