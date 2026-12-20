import {
  canAccessAdminPath,
  adminNavFor,
  organizationPersistenceAvailable,
  type SiteRole,
} from '../lib/access';
import { canAccessOrganizationAdminPath, isOrganizationAdminPath } from '../lib/organization/operations/admin-access';
import type { OrganizationGrantRecord } from '../lib/organization/operations/types';
import { authConfigured, retryAuthInitialization, subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';

function setHidden(el: Element | null, hidden: boolean): void {
  if (!(el instanceof HTMLElement)) return;
  el.hidden = hidden;
}

function setText(el: Element | null, text: string): void {
  if (el) el.textContent = text;
}

let grantLoadGeneration = 0;

async function loadOwnGrants(uid: string): Promise<OrganizationGrantRecord[]> {
  if (!organizationPersistenceAvailable()) return [];
  const { organizationClientDb, listOwnGrants } = await import('../lib/firebase/organization');
  const page = await listOwnGrants(organizationClientDb(), uid);
  return page.items;
}

function applyAdminNav(role: SiteRole, grantScoped: boolean): void {
  if (grantScoped) {
    // Grant holders keep their site role. Only the Organization nav item is shown; other admin
    // surfaces stay hidden and remain denied by canAccessAdminPath / Firestore rules.
    document.querySelectorAll('[data-admin-nav-item]').forEach((item) => {
      if (!(item instanceof HTMLElement)) return;
      const href = item.getAttribute('href') || '';
      setHidden(item, href !== '/admin/organization/');
    });
    return;
  }

  const allowedHrefs = new Set(adminNavFor(role).map((item) => item.href));
  document.querySelectorAll('[data-admin-nav-item]').forEach((item) => {
    if (!(item instanceof HTMLElement)) return;
    const href = item.getAttribute('href') || '';
    setHidden(item, !allowedHrefs.has(href));
  });
}

function showDenied(reason: string): void {
  const loading = document.querySelector('[data-admin-loading]');
  const denied = document.querySelector('[data-admin-denied]');
  const ready = document.querySelector('[data-admin-ready]');
  const unconfigured = document.querySelector('[data-admin-unconfigured]');
  const errorBox = document.querySelector('[data-admin-error]');
  setHidden(loading, true);
  setHidden(unconfigured, true);
  setHidden(errorBox, true);
  setHidden(ready, true);
  setHidden(denied, false);
  setText(denied?.querySelector('[data-admin-denied-reason]') ?? null, reason);
}

function showReady(session: AuthSession, role: SiteRole, grantScoped: boolean): void {
  const loading = document.querySelector('[data-admin-loading]');
  const denied = document.querySelector('[data-admin-denied]');
  const ready = document.querySelector('[data-admin-ready]');
  const unconfigured = document.querySelector('[data-admin-unconfigured]');
  const errorBox = document.querySelector('[data-admin-error]');
  setHidden(loading, true);
  setHidden(unconfigured, true);
  setHidden(denied, true);
  setHidden(errorBox, true);
  setHidden(ready, false);
  setText(document.querySelector('[data-admin-role-label]'), role.replace(/-/g, ' '));
  setText(
    document.querySelector('[data-admin-user-label]'),
    session.profile?.displayName || session.user?.email || 'Signed in',
  );
  applyAdminNav(role, grantScoped);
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
    const generation = ++grantLoadGeneration;

    if (session.status === 'initializing' || session.status === 'idle') {
      setHidden(loading, false);
      setHidden(denied, true);
      setHidden(ready, true);
      setHidden(unconfigured, true);
      setHidden(errorBox, true);
      return;
    }

    setHidden(unconfigured, true);

    if (session.status === 'error' && !session.user) {
      setHidden(loading, true);
      setHidden(ready, true);
      setHidden(denied, true);
      setHidden(errorBox, false);
      setText(errorBox?.querySelector('[data-admin-error-reason]') ?? null, session.error || 'Authentication failed.');
      return;
    }

    if (!session.user) {
      setHidden(loading, true);
      setHidden(ready, true);
      setHidden(errorBox, true);
      setHidden(denied, false);
      setText(denied?.querySelector('[data-admin-denied-reason]') ?? null, 'Sign in with Google to continue.');
      return;
    }

    if (session.status === 'error' || !session.role) {
      setHidden(loading, true);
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

    if (canAccessAdminPath(pathname, role)) {
      showReady(session, role, false);
      return;
    }

    // Narrow exception: organization paths may open for active grant holders without elevating their site role.
    if (isOrganizationAdminPath(pathname)) {
      setHidden(loading, false);
      setHidden(denied, true);
      setHidden(ready, true);
      setHidden(errorBox, true);

      void (async () => {
        try {
          const grants = await loadOwnGrants(session.user!.uid);
          if (generation !== grantLoadGeneration) return;
          const allowed = canAccessOrganizationAdminPath({
            pathname,
            role,
            grants,
            nowMs: Date.now(),
            persistenceAvailable: organizationPersistenceAvailable(),
          });
          if (!allowed) {
            showDenied('This account does not have permission for this administrative page.');
            return;
          }
          showReady(session, role, true);
        } catch {
          if (generation !== grantLoadGeneration) return;
          showDenied('Organization access could not be verified for this account.');
        }
      })();
      return;
    }

    showDenied('This account does not have permission for this administrative page.');
  });
}
