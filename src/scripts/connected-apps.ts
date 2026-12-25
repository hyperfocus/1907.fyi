import { readyUid } from '../lib/ui/account-scope';
import {
  ConnectedAppsError,
  connectedAppsAvailable,
  disconnectApp,
  listConnectedApps,
  scopeLabels,
  type ConnectedApp,
} from '../lib/mcp/connected-apps';
import { signInWithGoogle, subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';

const root = document.querySelector<HTMLElement>('[data-connected-apps]');
const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

function part<T extends HTMLElement = HTMLElement>(name: string): T | null {
  return root?.querySelector<T>(`[data-connected-apps-${name}]`) ?? null;
}

function setStatus(message: string) {
  const status = part('status');
  if (status) status.textContent = message;
}

function describeApp(app: ConnectedApp, showMember: boolean, onDisconnect: (app: ConnectedApp, button: HTMLButtonElement) => void) {
  const item = document.createElement('li');
  item.className = 'rounded-xl border border-line px-4 py-3 dark:border-line-dark';
  const title = document.createElement('p');
  title.className = 'font-bold';
  title.textContent = app.clientName;
  const permissions = document.createElement('p');
  permissions.className = 'mt-1 text-sm';
  permissions.textContent = app.scopes.map((scope) => scopeLabels[scope]?.title ?? scope).join(' · ');
  const details = document.createElement('p');
  details.className = 'mt-1 text-sm text-muted dark:text-mist';
  const facts = [`Connected ${dateFormat.format(app.createdAt)}`, `last used ${dateFormat.format(app.lastUsedAt)}`];
  if (app.active) facts.push(`expires ${dateFormat.format(app.expiresAt)}`);
  else facts.push(app.revokedAt ? `disconnected ${dateFormat.format(app.revokedAt)}${app.revokedReason ? ` (${app.revokedReason})` : ''}` : 'expired');
  if (showMember) facts.push(`account ${app.memberUid}`);
  details.textContent = facts.join(', ');
  item.append(title, permissions, details);
  if (app.active) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary mt-3';
    button.textContent = 'Disconnect';
    button.addEventListener('click', () => onDisconnect(app, button));
    item.append(button);
  }
  return item;
}

if (root && connectedAppsAvailable()) {
  let session: AuthSession | null = null;
  let generation = 0;

  const refresh = async () => {
    const current = session;
    const uid = current ? readyUid(current) : null;
    if (!current?.user || !uid) return;
    const mine = ++generation;
    setStatus('Loading connections…');
    try {
      const all = part<HTMLInputElement>('all')?.checked ?? false;
      const { grants, administrator } = await listConnectedApps(await current.user.getIdToken(), all);
      if (mine !== generation) return;
      part('all-option')?.toggleAttribute('hidden', !administrator);
      const list = part('list')!;
      list.replaceChildren(...grants.map((app) => describeApp(app, all, disconnect)));
      part('empty')?.toggleAttribute('hidden', grants.length > 0);
      setStatus('');
    } catch (error) {
      if (mine !== generation) return;
      part('list')?.replaceChildren();
      setStatus(error instanceof ConnectedAppsError ? error.message : 'Connections could not be loaded. Try again.');
    }
  };

  const disconnect = async (app: ConnectedApp, button: HTMLButtonElement) => {
    const user = session?.user;
    if (!user) return;
    if (!window.confirm(`Disconnect ${app.clientName}? It will need your approval to connect again.`)) return;
    button.disabled = true;
    setStatus('Disconnecting…');
    try {
      await disconnectApp(await user.getIdToken(), app.grantId);
      await refresh();
      setStatus(`${app.clientName} was disconnected.`);
    } catch (error) {
      button.disabled = false;
      setStatus(error instanceof ConnectedAppsError ? error.message : 'The app could not be disconnected. Try again.');
    }
  };

  subscribeToAuthSession((next) => {
    const changed = readyUid(next) !== (session ? readyUid(session) : null);
    session = next;
    const signedOut = next.status === 'ready' && !next.user;
    part('signed-out')?.toggleAttribute('hidden', !signedOut);
    part('signed-in')?.toggleAttribute('hidden', !readyUid(next));
    if (changed) {
      generation += 1;
      part('list')?.replaceChildren();
      const all = part<HTMLInputElement>('all');
      if (all) all.checked = false;
      void refresh();
    }
  });

  part('sign-in')?.addEventListener('click', () => {
    signInWithGoogle().catch(() => setStatus('Sign-in did not finish. Try again.'));
  });
  part('all')?.addEventListener('change', () => void refresh());
}
