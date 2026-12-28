import { readyUid } from '../lib/ui/account-scope';
import {
  ConnectedAppsError,
  connectedAppsAvailable,
  decideConnectionRequest,
  approvedConnectionScopes,
  describeConnectionRequest,
  requestIdFromLocation,
  safeClientRedirect,
  scopeLabels,
  type ConnectionRequest,
} from '../lib/mcp/connected-apps';
import { signInWithGoogle, signOutCurrentUser, subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';

const root = document.querySelector<HTMLElement>('[data-connect-authorize]');

function show(name: string | null) {
  for (const part of ['signed-out', 'review', 'ineligible', 'stale']) {
    root?.querySelector<HTMLElement>(`[data-connect-${part}]`)?.toggleAttribute('hidden', part !== name);
  }
}

function setStatus(message: string) {
  const status = root?.querySelector<HTMLElement>('[data-connect-status]');
  if (status) status.textContent = message;
}

function setBusy(busy: boolean) {
  root?.querySelectorAll<HTMLButtonElement>('button').forEach((button) => (button.disabled = busy));
}

function renderScopes(request: ConnectionRequest) {
  const list = root!.querySelector<HTMLElement>('[data-connect-scopes]')!;
  list.replaceChildren(
    ...request.scopes
      .filter((scope) => scope !== 'offline_access')
      .map((scope) => {
        const item = document.createElement('li');
        item.className = 'rounded-xl border border-line px-4 py-3 dark:border-line-dark';
        const title = document.createElement('p');
        title.className = 'font-bold';
        title.textContent = scopeLabels[scope]?.title ?? scope;
        const detail = document.createElement('p');
        detail.className = 'mt-1 text-sm text-muted dark:text-mist';
        detail.textContent = scopeLabels[scope]?.detail ?? '';
        item.append(title, detail);
        return item;
      }),
  );
  const canNarrow =
    (request.scopes.includes('calendar.draft') && request.scopes.includes('calendar.read')) ||
    (request.scopes.includes('volunteer.draft') && request.scopes.includes('volunteer.read'));
  root!.querySelector<HTMLElement>('[data-connect-read-only-option]')?.toggleAttribute('hidden', !canNarrow);
  const stayConnected = root!.querySelector<HTMLInputElement>('[data-connect-stay-connected]');
  if (stayConnected) stayConnected.checked = true;
  root!.querySelector<HTMLElement>('[data-connect-stay-connected-option]')?.toggleAttribute('hidden', !request.scopes.includes('offline_access'));
}

function messageFor(error: unknown): string {
  if (error instanceof ConnectedAppsError) {
    if (error.code === 'invalid_request') return 'This request has expired or was already used. Return to the app and start connecting again.';
    return error.message;
  }
  return 'Something went wrong. Try again.';
}

if (root && connectedAppsAvailable()) {
  const request = requestIdFromLocation(location.hash);
  let session: AuthSession | null = null;
  let described: ConnectionRequest | null = null;
  let loadedFor: string | null = null;

  const decide = async (approve: boolean) => {
    const user = session?.user;
    if (!request || !user) return;
    setBusy(true);
    setStatus(approve ? 'Connecting…' : 'Declining…');
    try {
      const readOnly = root.querySelector<HTMLInputElement>('[data-connect-read-only]')?.checked === true;
      const stayConnected = root.querySelector<HTMLInputElement>('[data-connect-stay-connected]')?.checked !== false;
      const scopes = approve && described ? approvedConnectionScopes(described.scopes, { readOnly, stayConnected }) : undefined;
      const { redirect } = await decideConnectionRequest(await user.getIdToken(), request, approve, scopes);
      const target = safeClientRedirect(redirect);
      if (!target) throw new ConnectedAppsError('error', 'The app returned an unexpected address. Close this window and try again.');
      setStatus(approve ? 'Connected. Returning to the app…' : 'Declined. Returning to the app…');
      location.assign(target);
    } catch (error) {
      if (error instanceof ConnectedAppsError && error.code === 'login_required') show('stale');
      setStatus(messageFor(error));
      setBusy(false);
    }
  };

  const load = async (current: AuthSession) => {
    const uid = readyUid(current);
    if (!uid || !current.user || loadedFor === uid) return;
    loadedFor = uid;
    setStatus('Loading the request…');
    try {
      const result = await describeConnectionRequest(await current.user.getIdToken(), request!);
      if (readyUid(session ?? current) !== uid) return;
      described = result;
      root.querySelector<HTMLElement>('[data-connect-client]')!.textContent = result.clientName;
      root.querySelector<HTMLElement>('[data-connect-account]')!.textContent = current.user.email ?? current.profile?.displayName ?? '';
      if (!result.eligible) show('ineligible');
      else if (!result.signInFresh) show('stale');
      else {
        renderScopes(result);
        show('review');
      }
      setStatus('');
    } catch (error) {
      loadedFor = null;
      show(null);
      setStatus(messageFor(error));
    }
  };

  if (!request) {
    show(null);
    setStatus('This link is incomplete. Return to the app and start connecting again.');
  } else {
    subscribeToAuthSession((next) => {
      session = next;
      if (next.status === 'ready' && !next.user) {
        loadedFor = null;
        show('signed-out');
      } else void load(next);
    });

    root.querySelector('[data-connect-sign-in]')?.addEventListener('click', () => {
      setStatus('');
      signInWithGoogle().catch(() => setStatus('Sign-in did not finish. Try again.'));
    });
    root.querySelector('[data-connect-reauth]')?.addEventListener('click', async () => {
      loadedFor = null;
      await signOutCurrentUser();
      signInWithGoogle().catch(() => setStatus('Sign-in did not finish. Try again.'));
    });
    root.querySelector('[data-connect-approve]')?.addEventListener('click', () => void decide(true));
    root.querySelectorAll('[data-connect-deny]').forEach((button) => button.addEventListener('click', () => void decide(false)));
  }
}
