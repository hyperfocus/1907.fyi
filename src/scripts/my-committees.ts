import { organizationPersistenceAvailable } from '../lib/access';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import type { Firestore } from 'firebase/firestore';
import type { InterestWithId } from '../lib/firebase/organization-interest';
import { coordinatorReviewGroupIds } from '../lib/organization/operations/admin-access';
import {
  groupProfileHref,
  interestAvailability,
  interestHref,
  interestModeLabels,
  interestSharingNote,
  interestSharingStatus,
  interestStatusLabels,
  sharedWithCoordinators,
} from '../lib/organization/operations/interest';
import type { InterestContact, OrganizationPublicGroupRecord } from '../lib/organization/operations/types';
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
  const queueLink = root.querySelector<HTMLElement>('[data-my-committees-queue]');
  let uid: string | null = null;
  let epoch = 0;
  let loadToken = 0;
  let lock = new OperationLock();
  /** Name and sign-in email of the ready account, the only contact a member can share. */
  let readyContact: { uid: string; contact: InterestContact | null } | null = null;

  const current = (token: number, forUid: string) => token === epoch && uid === forUid;
  const shared = (interest: InterestWithId) => sharedWithCoordinators(interest);
  const contactFor = (forUid: string): InterestContact | null =>
    readyContact?.uid === forUid ? readyContact.contact : null;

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

    if (interest.status === 'submitted') {
      const sharing = document.createElement('p');
      sharing.className = 'mt-1 text-sm';
      sharing.dataset.interestSharing = shared(interest) ? 'shared' : 'not-shared';
      sharing.textContent = interestSharingStatus(shared(interest));
      item.append(sharing);
    }

    const actions = document.createElement('p');
    actions.className = 'mt-3 flex flex-wrap gap-2';
    const target = name ? ` in the ${name}` : '';

    /** One account-owned action on this request. Every step re-checks that the account is unchanged. */
    const addAction = (input: {
      label: string;
      busy: string;
      ariaLabel: string;
      dataKey: string;
      confirmText: string;
      success: string;
      pause: 'withdraw' | 'sharing';
      work: (db: Firestore) => Promise<unknown>;
    }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `btn ${input.pause === 'withdraw' ? 'btn-danger' : 'btn-secondary'}`;
      button.textContent = input.label;
      button.setAttribute('aria-label', input.ariaLabel);
      button.dataset[input.dataKey] = interest.groupId;
      const action = createAsyncAction(button, { busy: input.busy }, lock, {
        owns: () => current(token, forUid) && button.isConnected,
      });
      button.addEventListener('click', () => {
        if (!current(token, forUid) || action.busy) return;
        if (!window.confirm(input.confirmText)) return;
        void action.run(async () => {
          let conflict: string | null = null;
          try {
            const { organizationDb } = await import('../lib/firebase/organization');
            if (!current(token, forUid)) return;
            await input.work(organizationDb());
            await interestTestPause(input.pause);
            if (!current(token, forUid)) return;
            notify(input.success, 'success');
          } catch (error) {
            if (!current(token, forUid)) return;
            const text = humanizeError(error);
            if (error instanceof Error && error.name === 'InterestRevisionConflictError') conflict = text;
            notify(text, 'error');
          }
          // A conflict reloads the authoritative request and leaves the decision to the member.
          await load(token, forUid);
          if (conflict && current(token, forUid)) status.textContent = conflict;
        });
      });
      actions.append(button);
    };

    if (interest.status === 'submitted' && operationalMutationsAllowed()) {
      addAction({
        label: 'Withdraw',
        busy: 'Withdrawing…',
        ariaLabel: `Withdraw interest${target}`,
        dataKey: 'withdrawInterest',
        confirmText: `Withdraw your interest${target}? Coordinators will no longer see it.`,
        success: 'Your interest was withdrawn.',
        pause: 'withdraw',
        work: async (db) => {
          const { withdrawInterest } = await import('../lib/firebase/organization-interest');
          await withdrawInterest(db, forUid, interest.groupId);
        },
      });
      if (shared(interest)) {
        addAction({
          label: 'Stop sharing with coordinators',
          busy: 'Updating…',
          ariaLabel: `Stop sharing your interest${target} with its website coordinators`,
          dataKey: 'unshareInterest',
          confirmText: `Stop sharing your name and email with the website coordinators${name ? ` of the ${name}` : ''}? Your request stays active for website administrators.`,
          success: 'Coordinators can no longer see this request.',
          pause: 'sharing',
          work: async (db) => {
            const { setInterestSharing } = await import('../lib/firebase/organization-interest');
            await setInterestSharing(db, forUid, interest.groupId, null, interest.version);
          },
        });
      } else {
        addAction({
          label: 'Share with coordinators',
          busy: 'Updating…',
          ariaLabel: `Share your interest${target} with its website coordinators`,
          dataKey: 'shareInterest',
          confirmText: `Share your name and email with the website coordinators${name ? ` of the ${name}` : ''} so they can contact you? ${interestSharingNote}`,
          success: 'This request is now shared with the group’s website coordinators.',
          pause: 'sharing',
          work: async (db) => {
            const contact = contactFor(forUid);
            if (!contact) throw new Error('Your account needs an email before it can be shared.');
            const { setInterestSharing } = await import('../lib/firebase/organization-interest');
            await setInterestSharing(db, forUid, interest.groupId, contact, interest.version);
          },
        });
      }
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
      const [interests, displays, reviewGroups] = await Promise.all([
        listMyInterests(db, forUid),
        listPublicGroups(db).catch(() => [] as OrganizationPublicGroupRecord[]),
        coordinatorGroups(db, forUid),
      ]);
      await interestTestPause('my-committees');
      if (!fresh()) return;
      if (queueLink) queueLink.hidden = reviewGroups.length === 0;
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
    if (next && session.user?.email) {
      const email = session.user.email;
      readyContact = { uid: next, contact: { name: session.profile?.displayName || session.user.displayName || email, email } };
    } else {
      readyContact = next ? { uid: next, contact: null } : null;
    }
    if (next === uid && next) return;
    if (next !== uid) {
      epoch += 1;
      uid = next;
      lock = new OperationLock();
    }
    list.replaceChildren();
    empty.hidden = true;
    status.textContent = '';
    if (queueLink) queueLink.hidden = true;
    if (!next) return;
    void load(epoch, next);
  });
}

/** Groups this account may review as a website coordinator. Any failure hides the link. */
async function coordinatorGroups(db: Firestore, uid: string): Promise<string[]> {
  try {
    const { listOwnGrantsFromServer } = await import('../lib/firebase/organization');
    const page = await listOwnGrantsFromServer(db, uid);
    return coordinatorReviewGroupIds(page.items, Date.now());
  } catch {
    return [];
  }
}

const section = document.querySelector('[data-my-committees]');
if (section instanceof HTMLElement && organizationPersistenceAvailable()) initMyCommittees(section);
