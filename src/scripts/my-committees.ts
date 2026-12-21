import { organizationPersistenceAvailable } from '../lib/access';
import { subscribeToAuthSession } from '../lib/firebase/session';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import type { InterestWithId } from '../lib/firebase/organization-interest';
import {
  groupProfileHref,
  interestAvailability,
  interestHref,
  interestModeLabels,
  interestStatusLabels,
  publicGroupCurrent,
} from '../lib/organization/operations/interest';
import type { OrganizationPublicGroupRecord } from '../lib/organization/operations/types';
import { createAsyncAction } from '../lib/ui/async-action';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';

/**
 * My committees: the signed-in account's own expressions of interest. The list clears on sign-out and
 * whenever the account changes, and late results for an earlier account are dropped.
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

export function initMyCommittees(root: HTMLElement): void {
  const status = root.querySelector<HTMLElement>('[data-my-committees-status]');
  const list = root.querySelector<HTMLElement>('[data-my-committees-list]');
  const empty = root.querySelector<HTMLElement>('[data-my-committees-empty]');
  if (!status || !list || !empty) return;

  const names = standingNames();
  const lock = new OperationLock();
  let uid: string | null = null;
  let generation = 0;

  const clear = (text = '') => {
    generation += 1;
    list.replaceChildren();
    empty.hidden = true;
    status.textContent = text;
  };

  const row = (interest: InterestWithId, display: OrganizationPublicGroupRecord | null, token: number): HTMLLIElement => {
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
      const action = createAsyncAction(button, { busy: 'Withdrawing…' }, lock);
      button.addEventListener('click', () => {
        if (!window.confirm(`Withdraw your interest${name ? ` in the ${name}` : ''}?`)) return;
        void action.run(async () => {
          try {
            const [{ withdrawInterest }, { organizationDb }] = await Promise.all([
              import('../lib/firebase/organization-interest'),
              import('../lib/firebase/organization'),
            ]);
            if (token !== generation || !uid) return;
            await withdrawInterest(organizationDb(), uid, interest.groupId);
            notify('Your interest was withdrawn.', 'success');
          } catch (error) {
            notify(humanizeError(error), 'error');
          }
          if (token === generation && uid) await load(uid);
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

  const load = async (forUid: string) => {
    const token = ++generation;
    status.textContent = 'Loading your requests…';
    try {
      const [{ listMyInterests }, { listPublicGroups, organizationClientDb }] = await Promise.all([
        import('../lib/firebase/organization-interest'),
        import('../lib/firebase/organization'),
      ]);
      const db = organizationClientDb();
      const [mine, displays] = await Promise.all([
        listMyInterests(db, forUid),
        listPublicGroups(db).catch(() => [] as OrganizationPublicGroupRecord[]),
      ]);
      if (token !== generation || forUid !== uid) return;
      const now = new Date();
      const byId = new Map(displays.filter((row) => publicGroupCurrent(row, now)).map((row) => [row.groupId, row]));
      list.replaceChildren(...mine.map((interest) => row(interest, byId.get(interest.groupId) ?? null, token)));
      empty.hidden = mine.length > 0;
      status.textContent = '';
    } catch (error) {
      if (token !== generation) return;
      list.replaceChildren();
      status.textContent = humanizeError(error);
    }
  };

  subscribeToAuthSession((session) => {
    if (session.status === 'initializing' || session.status === 'idle') return;
    const next = session.user?.uid ?? null;
    if (!next || session.status === 'error' || !session.profile) {
      uid = null;
      clear();
      return;
    }
    if (next === uid) return;
    uid = next;
    clear('Loading your requests…');
    void load(next);
  });
}

const section = document.querySelector('[data-my-committees]');
if (section instanceof HTMLElement && organizationPersistenceAvailable()) initMyCommittees(section);
