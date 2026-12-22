import { canManageVolunteers, organizationPersistenceAvailable, type SiteRole } from '../lib/access';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { getAuthSession, signInWithGoogle, subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { listAttendanceFromServer, listRosterFromServer, recordAttendance } from '../lib/firebase/volunteer-attendance';
import { getVolunteerOpportunityFromServer, opportunityDetailHref } from '../lib/firebase/volunteer-opportunities';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import type { OrganizationGrantRecord } from '../lib/organization/operations/types';
import { createAccountScope } from '../lib/ui/account-scope';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import {
  attendanceLossMessages,
  attendanceStatusLabels,
  attendanceStatusOf,
  attendanceSummary,
  attendanceVersionOf,
  checkAttendanceAccess,
  type AttendanceContext,
  type AttendanceRosterEntry,
  type AttendanceStatus,
  type VolunteerAttendanceDoc,
} from '../lib/volunteers/attendance';
import { FINDER_RECHECK_MS, finderFailureIsLoss, finderResultsMayStay } from '../lib/volunteers/finder-access';
import { remainingLabel } from '../lib/coordination';
import { hasNamedRoles, registrationRoleId, roleNameFor, type VolunteerOpportunityDoc } from '../lib/volunteers/types';
import { installInterestTestDelay, interestTestPause } from './interest-test-delay';
import { h, opportunityWhen, setHidden } from './volunteer-ui';
import { resolveSponsor } from './volunteer-sponsor';

type Step = 'checking' | 'signed-out' | 'denied' | 'ready';
type Verdict = 'ok' | 'lost' | 'unverified' | 'stale';

const choices: AttendanceStatus[] = ['attended', 'absent', 'unrecorded'];

const lostAccessMessage = 'Your access changed or this date is no longer available, so the roster was cleared.';
const unverifiedMessage =
  'Your access could not be confirmed just now (for example, the connection dropped). Recording is paused until it is; nothing was changed.';
const unverifiedClearedMessage =
  'Your access could not be confirmed for a while, so the roster was cleared. It comes back once access is confirmed again.';
const contextChangedMessage = 'This date’s sponsoring group changed, so the roster was loaded again under your current access.';

/** A refused read means the opportunity is no longer readable (drafted or archived): not available. */
const readOpportunity = (id: string) =>
  getVolunteerOpportunityFromServer(id).catch((error: unknown) => {
    if (finderFailureIsLoss(error)) return null;
    throw error;
  });

const isManager = () => canManageVolunteers((getAuthSession().profile?.role ?? null) as SiteRole | null);

let initialized = false;

/**
 * Milestone 4B attendance page for one date. Everything private here (the roster and its attendance)
 * belongs to one signed-in account and one authorization: the website role, or a record-attendance
 * grant for the date's current sponsor. Access is confirmed again before every change, every 15
 * seconds while visible, on focus, reconnection and grant expiry; a confirmed loss, a different
 * account or a sponsor change clears the roster from the page and from memory, and answers from
 * earlier work are dropped. Notices never contain names.
 */
export function initVolunteerAttendance(): void {
  const root = document.querySelector<HTMLElement>('[data-volunteer-attendance]');
  if (!root || !isFirebaseConfigured() || initialized) return;
  initialized = true;
  installInterestTestDelay();

  const q = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const status = q('[data-att-status]');
  const steps = [...root.querySelectorAll<HTMLElement>('[data-att-step]')];
  const deniedReason = q('[data-att-denied-reason]');
  const roster = q('[data-att-roster]')!;
  const empty = q('[data-att-empty]');
  const staffing = q('[data-att-staffing]');
  const titleText = q('[data-att-opportunity-title]');
  const titleLink = q<HTMLAnchorElement>('[data-att-opportunity-link]');
  const whenText = q('[data-att-opportunity-when]');
  const whereText = q('[data-att-opportunity-where]');
  const sponsorText = q('[data-att-opportunity-sponsor]');
  const seriesNote = q('[data-att-series-note]');

  const opportunityId = new URLSearchParams(location.search).get('id')?.trim() ?? '';
  const scope = createAccountScope(
    { signIn: { button: q<HTMLButtonElement>('[data-att-sign-in]'), busy: 'Signing in…' } },
    {
      onBusy: (busy) => {
        for (const button of root.querySelectorAll<HTMLButtonElement>('[data-att-set]')) {
          button.disabled = busy || button.dataset.attLocked === '1';
        }
      },
    },
  );

  let context: AttendanceContext | null = null;
  let opportunity: VolunteerOpportunityDoc | null = null;
  let registrations: AttendanceRosterEntry[] = [];
  let attendance = new Map<string, VolunteerAttendanceDoc>();
  let accessGen = 0;
  let verifiedAt = 0;
  let grantExpiresAt: number | null = null;
  let unverified = false;
  let suspended = false;
  let checking: { gen: number; promise: Promise<Verdict> } | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;

  const alive = (mine: number, uid: string, gen: number) => scope.current(mine, uid) && gen === accessGen;

  const setStatus = (text: string, isError = false) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('text-red-800', isError);
    status.classList.toggle('dark:text-red-200', isError);
  };

  const show = (step: Step) => {
    for (const node of steps) node.hidden = node.dataset.attStep !== step;
  };

  const clearExpiryTimer = () => {
    if (expiryTimer) clearTimeout(expiryTimer);
    expiryTimer = null;
  };

  /** Removes the roster and everything loaded for the earlier account or authorization. */
  const clearPrivate = () => {
    accessGen += 1;
    checking = null;
    clearExpiryTimer();
    context = null;
    opportunity = null;
    registrations = [];
    attendance = new Map();
    verifiedAt = 0;
    grantExpiresAt = null;
    unverified = false;
    roster.replaceChildren();
    setHidden(empty, true);
    if (staffing) staffing.textContent = '';
    for (const node of root.querySelectorAll<HTMLElement>('[data-att-count]')) node.textContent = '0';
    if (titleText) titleText.textContent = '';
    if (titleLink) titleLink.href = '/volunteer/';
    if (whenText) whenText.textContent = '';
    if (whereText) whereText.textContent = '';
    if (sponsorText) sponsorText.textContent = '';
    setHidden(seriesNote, true);
    if (deniedReason) deniedReason.textContent = '';
  };

  const deny = (reason: string) => {
    clearPrivate();
    suspended = false;
    if (deniedReason) deniedReason.textContent = reason;
    setStatus('');
    show('denied');
  };

  const suspend = (text: string) => {
    clearPrivate();
    suspended = true;
    setStatus(text, true);
    show('checking');
  };

  const loadGrants = async (uid: string): Promise<OrganizationGrantRecord[]> => {
    if (!organizationPersistenceAvailable()) return [];
    const { listOwnGrantsFromServer, organizationClientDb } = await import('../lib/firebase/organization');
    return (await listOwnGrantsFromServer(organizationClientDb(), uid)).items;
  };

  const scheduleExpiry = (expiresAt: number | null) => {
    clearExpiryTimer();
    grantExpiresAt = expiresAt;
    if (expiresAt === null) return;
    expiryTimer = setTimeout(() => recheck(true), Math.min(Math.max(0, expiresAt - Date.now()) + 25, 2_147_000_000));
  };

  const markUnverified = () => {
    if (!finderResultsMayStay(verifiedAt, Date.now())) {
      suspend(unverifiedClearedMessage);
      return;
    }
    unverified = true;
    setStatus(unverifiedMessage, true);
    paintRoster();
  };

  const confirmed = () => registrations.filter((row) => row.status === 'confirmed');

  /** Confirmed registrations, plus cancelled ones that already have a record, so it can be corrected. */
  const shownRows = () =>
    registrations
      .filter((row) => row.status === 'confirmed' || attendance.has(row.uid))
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.uid.localeCompare(b.uid));

  const paintSummary = () => {
    const summary = attendanceSummary(
      confirmed().map((row) => row.uid),
      attendance,
    );
    for (const key of ['registered', 'attended', 'absent', 'unrecorded'] as const) {
      const node = q(`[data-att-count="${key}"]`);
      if (node) node.textContent = String(summary[key]);
    }
    if (staffing && opportunity) {
      staffing.textContent = `Staffing, counted separately: ${opportunity.confirmedCount} of ${opportunity.volunteersRequested} places taken · ${remainingLabel(opportunity.volunteersRequested, opportunity.confirmedCount)}.`;
    }
  };

  const roleText = (registration: AttendanceRosterEntry) =>
    opportunity && hasNamedRoles(opportunity) ? roleNameFor(opportunity, registrationRoleId(registration)) : null;

  const changedText = (record: VolunteerAttendanceDoc | undefined, me: string | null) => {
    if (!record) return '';
    const stamp = record.updatedAt as { toDate?: () => Date } | null;
    const when = stamp && typeof stamp.toDate === 'function'
      ? stamp.toDate().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
      : null;
    const who = record.recordedByUid === me ? 'you' : 'another organizer';
    return `Last changed by ${who}${when ? ` on ${when}` : ''}.`;
  };

  const paintRoster = () => {
    const me = scope.uid;
    const rows = shownRows();
    const writable = operationalMutationsAllowed() && !unverified;
    roster.replaceChildren(
      ...rows.map((registration) => {
        const record = attendance.get(registration.uid);
        const state = attendanceStatusOf(record);
        const li = h('li', 'rounded-xl border border-line p-3 dark:border-line-dark');
        li.setAttribute('data-att-row', registration.uid);
        li.setAttribute('data-att-state', state);
        li.appendChild(h('p', 'font-bold', registration.displayName || 'Member'));
        const details = [roleText(registration), registration.status === 'cancelled' ? 'Registration cancelled later' : null]
          .filter(Boolean)
          .join(' · ');
        if (details) li.appendChild(h('p', 'text-sm text-muted dark:text-mist', details));
        li.appendChild(h('p', 'mt-1 text-sm', `Attendance: ${attendanceStatusLabels[state]}`));
        const group = h('div', 'mt-2 flex flex-wrap gap-2');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', `Attendance for ${registration.displayName || 'this member'}`);
        const self = registration.uid === me;
        for (const choice of choices) {
          const button = h('button', `btn text-sm ${choice === state ? 'btn-primary' : 'btn-secondary'}`, attendanceStatusLabels[choice]);
          button.type = 'button';
          button.setAttribute('aria-pressed', String(choice === state));
          button.setAttribute('data-att-set', choice);
          const locked = self || !writable || choice === state;
          button.dataset.attLocked = locked ? '1' : '0';
          button.disabled = locked || scope.lock.isBusy;
          button.addEventListener('click', () => change(registration.uid, choice));
          group.appendChild(button);
        }
        li.appendChild(group);
        const note = self ? 'You cannot record your own attendance. Another organizer records it.' : changedText(record, me);
        if (note) li.appendChild(h('p', 'mt-2 text-sm text-muted dark:text-mist', note));
        return li;
      }),
    );
    setHidden(empty, rows.length > 0);
    paintSummary();
  };

  /** The roster reads are the rules' own check of the role or grant, the sponsor and the start. */
  const loadRoster = async (id: string) => {
    const records = await listAttendanceFromServer(id);
    const rows = await listRosterFromServer(id, records);
    return { rows, records };
  };

  const revalidate = (mine: number, uid: string): Promise<Verdict> => {
    const before = context;
    if (!before || !scope.current(mine, uid)) return Promise.resolve('stale');
    if (checking && checking.gen === accessGen) return checking.promise;
    const gen = accessGen;
    const promise = (async (): Promise<Verdict> => {
      try {
        const manager = isManager();
        const [fresh, grants] = await Promise.all([readOpportunity(before.opportunityId), manager ? [] : loadGrants(uid)]);
        await interestTestPause('attendance-check');
        if (!alive(mine, uid, gen)) return 'stale';
        const check = checkAttendanceAccess({ opportunity: fresh, manager, grants, nowMs: Date.now(), previous: before });
        if (check.kind === 'lost') {
          deny(attendanceLossMessages[check.reason]);
          return 'lost';
        }
        if (check.kind === 'changed' || check.context.via !== before.via) {
          clearPrivate();
          void load(mine, uid, contextChangedMessage);
          return 'lost';
        }
        const loaded = await loadRoster(check.context.opportunityId);
        if (!alive(mine, uid, gen)) return 'stale';
        opportunity = fresh;
        registrations = loaded.rows;
        attendance = loaded.records;
        verifiedAt = Date.now();
        scheduleExpiry(check.grantExpiresAtMs);
        if (unverified) {
          unverified = false;
          setStatus('');
        }
        paintRoster();
        return 'ok';
      } catch (error) {
        if (!alive(mine, uid, gen)) return 'stale';
        if (finderFailureIsLoss(error)) {
          deny(lostAccessMessage);
          return 'lost';
        }
        markUnverified();
        return 'unverified';
      }
    })();
    checking = { gen, promise };
    void promise.finally(() => {
      if (checking?.promise === promise) checking = null;
    });
    return promise;
  };

  const recheck = (fromExpiryTimer = false) => {
    const uid = scope.uid;
    const mine = scope.epoch;
    if (!uid) return;
    if (context && grantExpiresAt !== null && Date.now() >= grantExpiresAt) {
      deny(attendanceLossMessages['no-access']);
      return;
    }
    if (!fromExpiryTimer && document.visibilityState === 'hidden') return;
    if (context) void revalidate(mine, uid);
    else if (suspended) void load(mine, uid);
  };

  const change = (memberUid: string, target: AttendanceStatus) => {
    const uid = scope.uid;
    const mine = scope.epoch;
    if (!uid || !context || scope.lock.isBusy) return;
    if (!operationalMutationsAllowed()) {
      setStatus('Recording attendance is turned off on preview sites. Nothing was changed.', true);
      return;
    }
    const expectedVersion = attendanceVersionOf(attendance.get(memberUid));
    void scope.lock.run(async () => {
      paintRoster();
      setStatus('Saving…');
      const verdict = await revalidate(mine, uid);
      if (verdict !== 'ok' || !alive(mine, uid, accessGen) || !context) return;
      const gen = accessGen;
      if (attendanceVersionOf(attendance.get(memberUid)) !== expectedVersion) {
        setStatus('Someone else changed this record meanwhile. It now shows their choice; nothing was changed.', true);
        paintRoster();
        return;
      }
      try {
        const outcome = await recordAttendance({ opportunityId: context.opportunityId, memberUid, actorUid: uid, target, expectedVersion });
        await interestTestPause('attendance-record');
        if (!alive(mine, uid, gen)) return;
        switch (outcome.kind) {
          case 'recorded':
            attendance.set(memberUid, outcome.record);
            setStatus(`Saved: ${attendanceStatusLabels[target]}.`);
            notify('Attendance saved.', 'success');
            break;
          case 'conflict':
            if (outcome.current) attendance.set(memberUid, outcome.current);
            else attendance.delete(memberUid);
            setStatus('Someone else changed this record meanwhile. It now shows their choice; nothing was changed.', true);
            break;
          case 'refused':
            setStatus(
              outcome.reason === 'not-started'
                ? 'This date has not started yet. Nothing was changed.'
                : outcome.reason === 'not-registered'
                  ? 'This member no longer has a confirmed registration. Nothing was changed.'
                  : outcome.reason === 'self'
                    ? 'You cannot record your own attendance. Nothing was changed.'
                    : 'Nothing was changed.',
              outcome.reason !== 'unchanged',
            );
            break;
          case 'unconfirmed':
            setStatus('The change could not be confirmed (the connection may have dropped). The roster reloads once access is confirmed; check it before trying again.', true);
            notify('Not confirmed. Check the roster before trying again.', 'error');
            break;
        }
      } catch (error) {
        if (!alive(mine, uid, gen)) return;
        if (finderFailureIsLoss(error)) {
          deny(lostAccessMessage);
          return;
        }
        setStatus(`Nothing was changed. ${humanizeError(error)}`, true);
      }
      paintRoster();
      await revalidate(mine, uid);
    });
  };

  const load = async (mine: number, uid: string, note = '') => {
    clearPrivate();
    const gen = accessGen;
    show('checking');
    setStatus(note);
    if (!opportunityId) {
      deny('No date was chosen. Open an opportunity and choose Record attendance.');
      return;
    }
    try {
      const manager = isManager();
      const [fresh, grants] = await Promise.all([readOpportunity(opportunityId), manager ? [] : loadGrants(uid)]);
      if (!alive(mine, uid, gen)) return;
      const check = checkAttendanceAccess({ opportunity: fresh, manager, grants, nowMs: Date.now(), previous: null });
      if (check.kind !== 'ok' || !fresh) {
        deny(
          check.kind === 'lost' && check.reason === 'no-access'
            ? 'Your account does not have attendance access for the group that sponsors this date.'
            : check.kind === 'lost'
              ? attendanceLossMessages[check.reason]
              : lostAccessMessage,
        );
        return;
      }
      const loaded = await loadRoster(check.context.opportunityId);
      if (!alive(mine, uid, gen)) return;
      suspended = false;
      context = check.context;
      opportunity = fresh;
      registrations = loaded.rows;
      attendance = loaded.records;
      verifiedAt = Date.now();
      scheduleExpiry(check.grantExpiresAtMs);
      if (titleText) titleText.textContent = fresh.title;
      if (titleLink) titleLink.href = opportunityDetailHref(fresh.id);
      if (whenText) whenText.textContent = opportunityWhen(fresh);
      if (whereText) whereText.textContent = fresh.location ?? '';
      setHidden(seriesNote, !fresh.seriesId);
      void resolveSponsor(fresh.groupId).then((sponsor) => {
        if (sponsorText && alive(mine, uid, gen)) sponsorText.textContent = sponsor ? `Sponsored by ${sponsor.name}` : '';
      });
      q('[data-att-preview-note]')!.hidden = operationalMutationsAllowed();
      paintRoster();
      show('ready');
    } catch (error) {
      if (!alive(mine, uid, gen)) return;
      if (finderFailureIsLoss(error)) {
        deny('Your account does not have attendance access for this date.');
        return;
      }
      suspend(`Access could not be checked (${humanizeError(error)}). It is checked again when the page is back in view or the connection returns.`);
    }
  };

  q('[data-att-sign-in]')?.addEventListener('click', () => {
    void scope.action('signIn')?.run(() => signInWithGoogle().catch((error: unknown) => setStatus(humanizeError(error), true)));
  });

  const showWithoutAccount = (session: AuthSession) => {
    setStatus(session.status === 'error' ? (session.error ?? 'Your website account could not be loaded.') : '', session.status === 'error');
    show(session.status === 'initializing' || (session.user && session.status !== 'error') ? 'checking' : 'signed-out');
  };

  document.addEventListener('visibilitychange', () => recheck());
  window.addEventListener('focus', () => recheck());
  window.addEventListener('online', () => recheck());
  window.addEventListener('offline', () => {
    if (context) markUnverified();
  });
  setInterval(() => recheck(), FINDER_RECHECK_MS);

  let role: string | null = null;
  subscribeToAuthSession((session: AuthSession) => {
    const nextRole = session.profile?.role ?? null;
    const roleChanged = scope.uid !== null && nextRole !== role;
    role = nextRole;
    if (!scope.update(session) && !roleChanged) {
      if (!scope.uid) showWithoutAccount(session);
      return;
    }
    // Sign-out, an account switch or a new website role: nothing loaded earlier stays.
    clearPrivate();
    suspended = false;
    setStatus('');
    const uid = scope.uid;
    if (!uid) {
      showWithoutAccount(session);
      return;
    }
    void load(scope.epoch, uid);
  });
}
