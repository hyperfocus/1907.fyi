import { organizationPersistenceAvailable } from '../lib/access';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import type { InterestWithId } from '../lib/firebase/organization-interest';
import {
  groupProfileHref,
  interestAvailability,
  interestHref,
  interestModeLabels,
  interestStatusLabels,
} from '../lib/organization/operations/interest';
import type { OrganizationPublicGroupRecord } from '../lib/organization/operations/types';
import { createAsyncAction } from '../lib/ui/async-action';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';
import { installInterestTestDelay, interestTestPause } from './interest-test-delay';

/**
 * My committees: the signed-in account's own expressions of interest. Every change to the ready account
 * (sign-in, sign-out, switch, a failed or reloading profile) starts a new epoch that clears the list at
 * once. Work from an earlier epoch cannot render, notify or hold the new account's lock.
 */

function standingNames(): Map<string, string> {
  try {
    const rows = JSON.parse(document.getElementById('committee-names')?.textContent ?? '[]') as { id: string; name: string }[];
    return new Map(rows.map((row) => [row.id, row.name]));
  } catch {
    return new Map();
  }
}

function dateOf(value: unknown): string {
  const stamp = value as { toDate?: () => Date } | null;
  const date = stamp && typeof stamp.toDate === 'function' ? stamp.toDate() : null;
  return date ? date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '';
}

function readyUid(session: AuthSession): string | null {
  return session.status === 'ready' && session.user && session.profile ? session.user.uid : null;
}

export function initMyCommittees(root: HTMLElement): void {
  const status = root.querySelector<HTMLElement>('[data-my-committees-status]');
  const list = root.querySelector<HTMLElement>('[data-my-committees-list]');
  const empty = root.querySelector<HTMLElement>('[data-my-committees-empty]');
  if (!status || !list || !empty) return;
  installInterestTestDelay();

  const names = standingNames();
  let uid: string | null = null;
  let epoch = 0;
  let loadToken = 0;
  let lock = new OperationLock();

  const current = (token: number, forUid: string) => token === epoch && uid === forUid;

  const row = (interest: InterestWithId, display: OrganizationPublicGroupRecord | null, token: number, forUid: string): HTMLLIElement => {
    const item = document.createElement('li');
    item.className = 'rounded-xl border border-line bg-cream p-4 dark:border-line-dark dark:bg-night-2';
    item.dataset.myCommittee = interest.groupId;
    item.dataset.interestStatus = interest.status;

    const name = names.get(interest.groupId) ?? display?.name ?? null;
    const title = document.createElement('p');
    title.className = 'font-bold';
    if (name) {
      const link = document.createElement('a');
      link.className = 'underline underline-offset-4';
      link.href = groupProfileHref(interest.groupId);
      link.textContent = name;
      title.append(link);
    } else {
      title.textContent = 'A group no longer listed on this site';
    }

    const meta = document.createElement('p');
    meta.className = 'mt-1 text-sm text-muted dark:text-mist';
    const when = interest.status === 'withdrawn' ? dateOf(interest.withdrawnAt) : dateOf(interest.submittedAt);
    meta.textContent = `${interestModeLabels[interest.mode]} · ${interestStatusLabels[interest.status]}${when ? ` · ${when}` : ''}`;
    item.append(title, meta);

    const actions = document.createElement('p');
    actions.className = 'mt-3 flex flex-wrap gap-2';
    if (interest.status === 'submitted' && operationalMutationsAllowed()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-secondary';
      button.textContent = 'Withdraw';
      button.setAttribute('aria-label', `Withdraw interest${name ? ` in the ${name}` : ''}`);
      button.dataset.withdrawInterest = interest.groupId;
      const action = createAsyncAction(button, { busy: 'Withdrawing…' }, lock, {
        owns: () => current(token, forUid) && button.isConnected,
      });
      button.addEventListener('click', () => {
        if (!current(token, forUid) || action.busy) return;
        if (!window.confirm(`Withdraw your interest${name ? ` in the ${name}` : ''}?`)) return;
        void action.run(async () => {
          try {
            const [{ withdrawInterest }, { organizationDb }] = await Promise.all([
              import('../lib/firebase/organization-interest'),
              import('../lib/firebase/organization'),
            ]);
            if (!current(token, forUid)) return;
            await withdrawInterest(organizationDb(), forUid, interest.groupId);
            await interestTestPause('withdraw');
            if (!current(token, forUid)) return;
            notify('Your interest was withdrawn.', 'success');
          } catch (error) {
            if (!current(token, forUid)) return;
            notify(humanizeError(error), 'error');
          }
          await load(token, forUid);
        });
      });
      actions.append(button);
    }
    if (interest.status === 'withdrawn' && interestAvailability(display, new Date()).state === 'open') {
      const again = document.createElement('a');
      again.className = 'btn btn-secondary';
      again.href = interestHref(interest.groupId);
      again.textContent = 'Express interest again';
      actions.append(again);
    }
    if (actions.childElementCount > 0) item.append(actions);
    return item;
  };

  const load = async (token: number, forUid: string) => {
    if (!current(token, forUid)) return;
    const mine = ++loadToken;
    status.textContent = 'Loading your requests…';
    const fresh = () => mine === loadToken && current(token, forUid);
    try {
      const [{ listMyInterests }, { listPublicGroups, organizationClientDb }] = await Promise.all([
        import('../lib/firebase/organization-interest'),
        import('../lib/firebase/organization'),
      ]);
      const db = organizationClientDb();
      // Names and "express interest again" come only from current public displays read from the server.
      const [interests, displays] = await Promise.all([
        listMyInterests(db, forUid),
        listPublicGroups(db).catch(() => [] as OrganizationPublicGroupRecord[]),
      ]);
      await interestTestPause('my-committees');
      if (!fresh()) return;
      const byId = new Map(displays.map((display) => [display.groupId, display]));
      list.replaceChildren(...interests.map((interest) => row(interest, byId.get(interest.groupId) ?? null, token, forUid)));
      empty.hidden = interests.length > 0;
      status.textContent = '';
    } catch (error) {
      if (!fresh()) return;
      list.replaceChildren();
      empty.hidden = true;
      status.textContent = humanizeError(error);
    }
  };

  subscribeToAuthSession((session) => {
    const next = readyUid(session);
    if (next === uid && next) return;
    if (next !== uid) {
      epoch += 1;
      uid = next;
      lock = new OperationLock();
    }
    list.replaceChildren();
    empty.hidden = true;
    status.textContent = '';
    if (!next) return;
    void load(epoch, next);
  });
}

const section = document.querySelector('[data-my-committees]');
if (section instanceof HTMLElement && organizationPersistenceAvailable()) initMyCommittees(section);
