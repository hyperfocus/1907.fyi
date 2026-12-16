import { canAccessAdminPortal } from '../lib/access';
import {
  authConfigured,
  signInWithGoogle,
  signOutCurrentUser,
  subscribeToAuthSession,
  type AuthSession,
} from '../lib/firebase/session';

function setText(el: Element | null, text: string): void {
  if (el) el.textContent = text;
}

function setHidden(el: Element | null, hidden: boolean): void {
  if (!(el instanceof HTMLElement)) return;
  el.hidden = hidden;
}

function applySession(session: AuthSession): void {
  window.__1907AuthSession = {
    configured: session.configured,
    signedIn: Boolean(session.user),
    role: session.role,
    displayName: session.profile?.displayName ?? session.user?.displayName ?? null,
  };

  const signedIn = Boolean(session.user);
  const label = session.profile?.displayName || session.user?.email || 'Account';

  document.querySelectorAll('[data-account-signed-out]').forEach((el) => setHidden(el, signedIn || !session.configured));
  document.querySelectorAll('[data-account-signed-in]').forEach((el) => setHidden(el, !signedIn));
  document.querySelectorAll('[data-account-unconfigured]').forEach((el) => setHidden(el, session.configured));
  document.querySelectorAll('[data-account-name]').forEach((el) => setText(el, label));
  document.querySelectorAll('[data-account-role]').forEach((el) => {
    setText(el, session.profile?.role ? session.profile.role.replace(/-/g, ' ') : '');
  });

  const adminVisible = signedIn && canAccessAdminPortal(session.role);
  document.querySelectorAll('[data-account-admin-link]').forEach((el) => setHidden(el, !adminVisible));

  document.dispatchEvent(new CustomEvent('1907:auth', { detail: session }));
}

export function initAccountControls(): void {
  if (!authConfigured()) {
    applySession({ user: null, profile: null, role: null, configured: false });
  } else {
    subscribeToAuthSession(applySession);
  }

  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const signIn = target.closest('[data-account-sign-in]');
    if (signIn) {
      event.preventDefault();
      void signInWithGoogle().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : 'Sign-in failed.';
        const status = document.querySelector('[data-account-status]');
        setText(status, message);
      });
      return;
    }

    const signOut = target.closest('[data-account-sign-out]');
    if (signOut) {
      event.preventDefault();
      void signOutCurrentUser();
    }
  });
}
