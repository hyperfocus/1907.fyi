import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { signInWithGoogle, subscribeToAuthSession } from '../lib/firebase/session';
import {
  cancelOpportunityRegistration,
  enrichMyRegistrationRows,
  listMyRegistrationsPage,
  opportunityDetailHref,
} from '../lib/firebase/volunteer-opportunities';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { createAccountScope } from '../lib/ui/account-scope';
import type { VolunteerOpportunityDoc, VolunteerRegistrationDoc } from '../lib/volunteers/types';
import { attendanceStatusLabels, attendanceStatusOf, type VolunteerAttendanceDoc } from '../lib/volunteers/attendance';
import { getMyAttendance } from '../lib/firebase/volunteer-attendance';
import { installInterestTestDelay, interestTestPause } from './interest-test-delay';
import { buildHoursReport } from './volunteer-hours-report';
import { resolveSponsor } from './volunteer-sponsor';
import { commitmentRoleName, h, isOpportunityOver, kindLabel, opportunityWhen, setHidden, statusLabel } from './volunteer-ui';

type Bucket = 'upcoming' | 'completed' | 'cancelled';
/** A past commitment's attendance: the member's own record (null when not yet recorded), or a read failure. */
type AttendanceView = { record: VolunteerAttendanceDoc | null } | 'error';
interface Entry {
  registration: VolunteerRegistrationDoc;
  opportunity: VolunteerOpportunityDoc | null;
  attendance?: AttendanceView;
  sponsor?: string | null;
}

/** `?report=<opportunity id>`, from the optional reminder: open that item's reporting panel. */
function requestedReport(): string | null {
  const value = new URLSearchParams(location.search).get('report');
  return value && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

function attendanceLine(entry: Entry): HTMLElement | null {
  const view = entry.attendance;
  if (!view) return null;
  const line = h('p', 'mt-2');
  if (view === 'error') {
    line.setAttribute('data-mine-attendance', 'error');
    line.textContent = 'Attendance could not be loaded. Reload the page to try again.';
    return line;
  }
  const status = attendanceStatusOf(view.record);
  line.setAttribute('data-mine-attendance', status);
  line.append(h('strong', undefined, 'Attendance: '), document.createTextNode(attendanceStatusLabels[status]));
  if (status !== 'unrecorded') {
    line.append(document.createTextNode(' '));
    line.appendChild(
      h('span', 'text-sm text-muted dark:text-mist', 'If this looks wrong, contact the organizer of this opportunity.'),
    );
  }
  return line;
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
  li.appendChild(
    h(
      'p',
      'text-sm font-bold uppercase tracking-wide text-muted dark:text-mist',
      `${kindLabel(opportunity.kind)} · ${statusLabel(opportunity.status)}`,
    ),
  );
  const heading = h('h3', 'mt-1 font-sans text-xl text-navy-900 dark:text-fog');
  const link = h('a', 'no-underline', opportunity.title);
  link.href = opportunityDetailHref(opportunity.id);
  heading.appendChild(link);
  li.appendChild(heading);
  li.appendChild(h('p', 'mt-1', opportunityWhen(opportunity)));
  if (opportunity.location) li.appendChild(h('p', 'mt-1 text-muted dark:text-mist', opportunity.location));
  const role = commitmentRoleName(opportunity, registration);
  if (role) {
    const roleLine = h('p', 'mt-1', `Role: ${role}`);
    roleLine.setAttribute('data-mine-role', registration.roleId ?? '');
    li.appendChild(roleLine);
  }
  if (opportunity.seriesId) {
    li.appendChild(h('p', 'mt-1 text-sm text-muted dark:text-mist', 'One date of a repeating schedule. Other dates are separate sign-ups.'));
  }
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
  if (bucket === 'completed') {
    const line = attendanceLine(entry);
    if (line) li.appendChild(line);
    if (entry.attendance && entry.attendance !== 'error' && attendanceStatusOf(entry.attendance.record) === 'attended') {
      li.appendChild(
        buildHoursReport({
          opportunity,
          role: commitmentRoleName(opportunity, registration),
          sponsor: entry.sponsor ?? null,
          open: requestedReport() === opportunity.id,
        }),
      );
    }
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

/**
 * Past confirmed commitments get the member's own attendance record (rules allow reading only one's
 * own) and, when attended, the sponsor's public name for the reporting panel.
 */
async function withAttendance(entries: Entry[], uid: string): Promise<void> {
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.opportunity || bucketFor(entry) !== 'completed') return;
      try {
        entry.attendance = { record: await getMyAttendance(entry.opportunity.id, uid) };
      } catch {
        entry.attendance = 'error';
        return;
      }
      if (attendanceStatusOf(entry.attendance.record) === 'attended') {
        entry.sponsor = (await resolveSponsor(entry.opportunity.groupId))?.name ?? null;
      }
    }),
  );
}

function initVolunteerMine(root: HTMLElement) {
  const status = root.querySelector('[data-mine-status]');
  const signedOut = root.querySelector('[data-mine-signed-out]');
  const ready = root.querySelector('[data-mine-ready]');
  const loadMore = root.querySelector('[data-mine-load-more]');
  /** Lists and cancellations belong to one account epoch; see createAccountScope. */
  const scope = createAccountScope({});
  let entries: Entry[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let hasMore = false;

  const setStatus = (text: string, isError = false) => {
    if (!(status instanceof HTMLElement)) return;
    status.textContent = text;
    status.classList.toggle('text-red-800', isError);
    status.classList.toggle('dark:text-red-200', isError);
  };

  const setLoadMoreVisible = (visible: boolean) => {
    if (!(loadMore instanceof HTMLButtonElement)) return;
    loadMore.hidden = !visible;
    loadMore.disabled = false;
    loadMore.textContent = 'Load more commitments';
  };

  const clearLists = () => {
    for (const bucket of ['upcoming', 'completed', 'cancelled'] as const) {
      const list = root.querySelector(`[data-mine-list="${bucket}"]`);
      const empty = root.querySelector(`[data-mine-empty="${bucket}"]`);
      if (list instanceof HTMLElement) list.replaceChildren();
      setHidden(empty, false);
    }
    entries = [];
    cursor = null;
    hasMore = false;
    setLoadMoreVisible(false);
  };

  const render = () => {
    const buckets: Record<Bucket, Entry[]> = { upcoming: [], completed: [], cancelled: [] };
    for (const entry of entries) buckets[bucketFor(entry)].push(entry);
    buckets.upcoming.sort(
      (a, b) =>
        (a.opportunity?.startDate ?? '').localeCompare(b.opportunity?.startDate ?? '') ||
        (a.opportunity?.startTime ?? '').localeCompare(b.opportunity?.startTime ?? ''),
    );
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
    const none = entries.length === 0;
    setHidden(root.querySelector('[data-mine-none]'), !none);
    for (const section of root.querySelectorAll('[data-mine-section]')) setHidden(section, none);
    setLoadMoreVisible(hasMore);
  };

  const load = async (expectedUid: string, generation: number, append = false) => {
    setStatus(append ? 'Loading more commitments…' : 'Loading your commitments…');
    if (loadMore instanceof HTMLButtonElement && append) {
      loadMore.disabled = true;
      loadMore.textContent = 'Loading…';
    }
    try {
      const page = await listMyRegistrationsPage(expectedUid, undefined, append ? cursor : null);
      await interestTestPause('volunteer-mine');
      if (!scope.current(generation, expectedUid)) return;
      const nextEntries: Entry[] = await enrichMyRegistrationRows(page.items);
      if (!scope.current(generation, expectedUid)) return;
      await withAttendance(nextEntries, expectedUid);
      await interestTestPause('mine-attendance');
      if (!scope.current(generation, expectedUid)) return;
      if (append) {
        const seen = new Set(entries.map((entry) => entry.registration.opportunityId));
        for (const entry of nextEntries) {
          if (!seen.has(entry.registration.opportunityId)) entries.push(entry);
        }
      } else {
        entries = nextEntries;
      }
      cursor = page.nextCursor;
      hasMore = Boolean(page.nextCursor);
      render();
      const report = requestedReport();
      if (report && !append) {
        root.querySelector(`[data-mine-report="${report}"]`)?.scrollIntoView({ block: 'center' });
      }
      setHidden(ready, false);
      setStatus('');
    } catch (error) {
      if (!scope.current(generation, expectedUid)) return;
      if (!append) {
        setHidden(ready, true);
        clearLists();
      }
      setStatus(`Could not load your commitments (${humanizeError(error)}).`, true);
      setLoadMoreVisible(hasMore);
      throw error;
    }
  };

  const cancel = async (entry: Entry) => {
    const owner = scope.uid;
    const generation = scope.epoch;
    const lock = scope.lock;
    if (!owner || lock.isBusy) return;
    const ownsList = () => scope.current(generation, owner);
    const title = entry.opportunity?.title ?? 'this opportunity';
    const when = entry.opportunity ? opportunityWhen(entry.opportunity) : 'the scheduled date';
    const role = entry.opportunity ? commitmentRoleName(entry.opportunity, entry.registration) : null;
    const series = entry.opportunity?.seriesId
      ? 'Only this date is cancelled. Your sign-ups for other dates stay as they are.\n\n'
      : '';
    if (
      !window.confirm(
        `Cancel your registration${role ? ` as ${role}` : ''} for “${title}” on ${when}?\n\n${series}Choose OK to release your place, or Cancel to keep your registration.`,
      )
    ) {
      return;
    }
    await lock.run(async () => {
      if (!ownsList()) return;
      for (const button of root.querySelectorAll<HTMLButtonElement>('[data-mine-cancel]')) button.disabled = true;
      try {
        let result: Awaited<ReturnType<typeof cancelOpportunityRegistration>>;
        try {
          result = await cancelOpportunityRegistration(entry.registration.opportunityId, owner);
        } finally {
          await interestTestPause('volunteer-mine-cancel');
        }
        if (!ownsList()) return;
        notify('Your registration was cancelled.', 'success');
        setStatus('Your registration was cancelled.');
        try {
          await load(owner, generation, false);
          if (!ownsList()) return;
          if (result.refreshError) {
            setStatus(
              `Your registration was cancelled. The list could not refresh (${result.refreshError}). Do not cancel again.`,
              true,
            );
            notify('Cancelled, but the list could not refresh.', 'error');
          }
        } catch (refreshError) {
          if (!ownsList()) return;
          setStatus(
            `Your registration was cancelled. The list could not refresh (${humanizeError(refreshError)}). Do not cancel again.`,
            true,
          );
          notify('Cancelled, but the list could not refresh.', 'error');
        }
      } catch (error) {
        if (!ownsList()) return;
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
  loadMore?.addEventListener('click', () => {
    if (!scope.uid || !hasMore) return;
    void load(scope.uid, scope.epoch, true).catch(() => undefined);
  });

  if (!isFirebaseConfigured()) {
    setHidden(signedOut, true);
    setHidden(ready, true);
    setStatus('Commitments are available when Firebase is configured for this build.');
    return;
  }

  /** True once the list for the current epoch has been requested. */
  let requested = false;
  subscribeToAuthSession((session) => {
    if (scope.update(session)) {
      // Another account, none, or a profile that failed or is reloading: never leave the previous
      // commitments on screen, even while its work is still running.
      requested = false;
      clearLists();
      setHidden(ready, true);
    }
    if (session.status === 'initializing' || session.status === 'idle') {
      setStatus('Checking your account…');
      return;
    }
    if (!session.user) {
      setHidden(signedOut, false);
      setStatus('You are signed out.');
      return;
    }
    setHidden(signedOut, true);
    const uid = scope.uid;
    if (!uid) {
      setStatus(session.error || 'Your profile could not be loaded. Sign out and sign in again.', true);
      return;
    }
    if (!requested) {
      requested = true;
      void load(uid, scope.epoch, false).catch(() => undefined);
    }
  });
}

const page = document.querySelector('[data-volunteer-mine]');
if (page instanceof HTMLElement) {
  installInterestTestDelay();
  initVolunteerMine(page);
}
