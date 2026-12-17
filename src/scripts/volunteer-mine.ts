import { isFirebaseConfigured } from '../lib/firebase/config';
import { signInWithGoogle, subscribeToAuthSession } from '../lib/firebase/session';
import {
  cancelOpportunityRegistration,
  listMyRegistrations,
  opportunityDetailHref,
} from '../lib/firebase/volunteer-opportunities';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';
import type { VolunteerOpportunityDoc, VolunteerRegistrationDoc } from '../lib/volunteers/types';
import { h, isOpportunityOver, kindLabel, opportunityWhen, setHidden, statusLabel } from './volunteer-ui';

type Bucket = 'upcoming' | 'completed' | 'cancelled';
interface Entry {
  registration: VolunteerRegistrationDoc;
  opportunity: VolunteerOpportunityDoc | null;
}

function bucketFor(entry: Entry, today?: string): Bucket {
  const { registration, opportunity } = entry;
  if (registration.status === 'cancelled') return 'cancelled';
  if (!opportunity) return 'cancelled';
  if (opportunity.status === 'cancelled') return 'cancelled';
  if (opportunity.status === 'completed' || opportunity.status === 'archived') return 'completed';
  if (isOpportunityOver(opportunity, today)) return 'completed';
  return 'upcoming';
}

function buildRow(entry: Entry, bucket: Bucket, onCancel: (entry: Entry) => void, canCancel: boolean): HTMLElement {
  const { registration, opportunity } = entry;
  const li = h('li', 'rounded-2xl border border-line bg-cream p-4 dark:border-line-dark dark:bg-night-2');
  li.setAttribute('data-mine-item', registration.opportunityId);
  if (!opportunity) {
    li.appendChild(h('p', 'font-bold', 'Opportunity no longer available'));
    return li;
  }
  li.appendChild(h('p', 'text-sm font-bold uppercase tracking-wide text-muted dark:text-mist', `${kindLabel(opportunity.kind)} · ${statusLabel(opportunity.status)}`));
  const heading = h('h3', 'mt-1 font-sans text-xl text-navy-900 dark:text-fog');
  const link = h('a', 'no-underline', opportunity.title);
  link.href = opportunityDetailHref(opportunity.id);
  heading.appendChild(link);
  li.appendChild(heading);
  li.appendChild(h('p', 'mt-1', opportunityWhen(opportunity)));
  if (opportunity.location) li.appendChild(h('p', 'mt-1 text-muted dark:text-mist', opportunity.location));
  if (bucket === 'cancelled') {
    li.appendChild(
      h(
        'p',
        'mt-2 font-bold',
        registration.status === 'cancelled'
          ? 'You cancelled this registration.'
          : opportunity.cancellationNotice || 'The organizer cancelled this opportunity.',
      ),
    );
  }
  if (bucket === 'upcoming' && canCancel) {
    const button = h('button', 'btn btn-secondary mt-3', 'Cancel my registration');
    button.type = 'button';
    button.setAttribute('data-mine-cancel', registration.opportunityId);
    button.addEventListener('click', () => onCancel(entry));
    li.appendChild(button);
  }
  return li;
}

function initVolunteerMine(root: HTMLElement) {
  const status = root.querySelector('[data-mine-status]');
  const signedOut = root.querySelector('[data-mine-signed-out]');
  const ready = root.querySelector('[data-mine-ready]');
  const lock = new OperationLock();
  let uid: string | null = null;

  const setStatus = (text: string, isError = false) => {
    if (!(status instanceof HTMLElement)) return;
    status.textContent = text;
    status.classList.toggle('text-red-800', isError);
    status.classList.toggle('dark:text-red-200', isError);
  };

  const render = (entries: Entry[]) => {
    const buckets: Record<Bucket, Entry[]> = { upcoming: [], completed: [], cancelled: [] };
    for (const entry of entries) buckets[bucketFor(entry)].push(entry);
    buckets.upcoming.sort((a, b) => (a.opportunity?.startDate ?? '').localeCompare(b.opportunity?.startDate ?? ''));
    buckets.completed.sort((a, b) => (b.opportunity?.startDate ?? '').localeCompare(a.opportunity?.startDate ?? ''));
    buckets.cancelled.sort((a, b) => (b.opportunity?.startDate ?? '').localeCompare(a.opportunity?.startDate ?? ''));
    const canCancel = operationalMutationsAllowed();
    for (const bucket of ['upcoming', 'completed', 'cancelled'] as const) {
      const list = root.querySelector(`[data-mine-list="${bucket}"]`);
      const empty = root.querySelector(`[data-mine-empty="${bucket}"]`);
      if (!(list instanceof HTMLElement)) continue;
      list.replaceChildren();
      for (const entry of buckets[bucket]) {
        list.appendChild(buildRow(entry, bucket, (target) => void cancel(target), canCancel));
      }
      setHidden(empty, buckets[bucket].length > 0);
    }
  };

  const load = async () => {
    if (!uid) return;
    setStatus('Loading your commitments…');
    try {
      const entries = await listMyRegistrations(uid);
      render(entries);
      setHidden(ready, false);
      setStatus(entries.length === 0 ? 'You have no volunteer registrations yet.' : '');
    } catch (error) {
      setHidden(ready, true);
      setStatus(`Could not load your commitments (${humanizeError(error)}).`, true);
    }
  };

  const cancel = async (entry: Entry) => {
    if (!uid) return;
    const title = entry.opportunity?.title ?? 'this opportunity';
    if (!window.confirm(`Cancel your registration for “${title}”? Your place will be released.`)) return;
    await lock.run(async () => {
      for (const button of root.querySelectorAll<HTMLButtonElement>('[data-mine-cancel]')) button.disabled = true;
      try {
        await cancelOpportunityRegistration(entry.registration.opportunityId, uid!);
        notify('Your registration was cancelled.', 'success');
        await load();
        setStatus('Your registration was cancelled.');
      } catch (error) {
        const text = humanizeError(error);
        setStatus(text, true);
        notify(text, 'error');
        for (const button of root.querySelectorAll<HTMLButtonElement>('[data-mine-cancel]')) button.disabled = false;
      }
    });
  };

  root.querySelector('[data-mine-sign-in]')?.addEventListener('click', () => {
    void signInWithGoogle().catch((error: unknown) => setStatus(humanizeError(error), true));
  });

  if (!isFirebaseConfigured()) {
    setHidden(signedOut, true);
    setHidden(ready, true);
    setStatus('Commitments are available when Firebase is configured for this build.');
    return;
  }

  let lastUid: string | null | undefined;
  subscribeToAuthSession((session) => {
    if (session.status === 'initializing' || session.status === 'idle') {
      setStatus('Checking your account…');
      return;
    }
    if (!session.user) {
      uid = null;
      lastUid = null;
      setHidden(ready, true);
      setHidden(signedOut, false);
      setStatus('You are signed out.');
      return;
    }
    if (session.status === 'error' || !session.profile) {
      setHidden(ready, true);
      setStatus(session.error || 'Your profile could not be loaded. Sign out and sign in again.', true);
      return;
    }
    setHidden(signedOut, true);
    uid = session.user.uid;
    if (uid !== lastUid) {
      lastUid = uid;
      void load();
    }
  });
}

const page = document.querySelector('[data-volunteer-mine]');
if (page instanceof HTMLElement) initVolunteerMine(page);
