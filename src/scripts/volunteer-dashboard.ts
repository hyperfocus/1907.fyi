import { canManageVolunteers, organizationPersistenceAvailable, type SiteRole } from '../lib/access';
import { remainingLabel } from '../lib/coordination';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { signInWithGoogle, subscribeToAuthSession } from '../lib/firebase/session';
import {
  listManagedVolunteerOpportunitiesPage,
  listOpportunityRegistrationsPage,
  opportunityDetailHref,
} from '../lib/firebase/volunteer-opportunities';
import { humanizeError } from '../lib/ui/errors';
import { computeDashboardStats, type DashboardStats } from '../lib/volunteers/dashboard-stats';
import { loadedRecordsStatsNote, mergeById } from '../lib/volunteers/paging';
import {
  hasNamedRoles,
  opportunityRoles,
  registrationRoleId,
  roleNameFor,
  type VolunteerOpportunityDoc,
  type VolunteerRegistrationDoc,
} from '../lib/volunteers/types';
import { seriesSummary } from '../lib/volunteers/series';
import {
  attendanceHref,
  attendanceOpen,
  attendanceStatusLabels,
  attendanceStatusOf,
  attendanceSummary,
  attendanceSummaryText,
  type VolunteerAttendanceDoc,
} from '../lib/volunteers/attendance';
import { listAttendanceFromServer } from '../lib/firebase/volunteer-attendance';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import {
  groupBySeries,
  h,
  opportunityWhen,
  setHidden,
  staffingState,
  staffingStateLabels,
  statusLabel,
} from './volunteer-ui';

export type { DashboardStats };

function rosterEntry(
  opportunity: VolunteerOpportunityDoc,
  registration: VolunteerRegistrationDoc,
  attendance: ReadonlyMap<string, VolunteerAttendanceDoc> | null,
): string {
  const role = hasNamedRoles(opportunity) ? roleNameFor(opportunity, registrationRoleId(registration)) : null;
  const name = role ? `${registration.displayName} — ${role}` : registration.displayName;
  return attendance ? `${name} · ${attendanceStatusLabels[attendanceStatusOf(attendance.get(registration.uid))]}` : name;
}

async function fillRoster(cell: HTMLElement, opportunity: VolunteerOpportunityDoc) {
  const opportunityId = opportunity.id;
  cell.replaceChildren(h('p', 'text-sm text-muted dark:text-mist', 'Loading roster…'));
  try {
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    let hasMore = true;
    const confirmed: VolunteerRegistrationDoc[] = [];
    let cancelled = 0;
    /** Once a date has started, attendance is shown beside each name; it is recorded on its own page. */
    const started = attendanceOpen(opportunity);
    const attendance = started ? await listAttendanceFromServer(opportunityId) : null;

    const render = () => {
      cell.replaceChildren();
      const ordered = [...confirmed].sort((a, b) => a.displayName.localeCompare(b.displayName));
      if (ordered.length === 0) {
        cell.appendChild(h('p', 'text-sm', 'No confirmed volunteers yet.'));
      } else {
        const list = h('ul', 'grid gap-1 text-sm');
        for (const registration of ordered) {
          const item = h('li', undefined, rosterEntry(opportunity, registration, attendance));
          item.setAttribute('data-dash-roster-entry', registration.uid);
          list.appendChild(item);
        }
        cell.appendChild(list);
      }
      if (attendance) {
        const summary = attendanceSummary(
          confirmed.map((registration) => registration.uid),
          attendance,
        );
        const line = h('p', 'mt-2 text-sm font-bold', `Attendance${hasMore ? ' (loaded names)' : ''}: ${attendanceSummaryText(summary)}`);
        line.setAttribute('data-dash-attendance-summary', opportunityId);
        cell.appendChild(line);
        const link = h('a', 'btn btn-secondary mt-2 text-sm', 'Record attendance');
        link.href = attendanceHref(opportunityId);
        link.setAttribute('data-dash-attendance-link', opportunityId);
        cell.appendChild(link);
      } else if (opportunity.status === 'open' || opportunity.status === 'filled') {
        cell.appendChild(h('p', 'mt-2 text-sm text-muted dark:text-mist', 'Attendance can be recorded once this date starts.'));
      }
      if (cancelled > 0) {
        cell.appendChild(
          h(
            'p',
            'mt-2 text-sm text-muted dark:text-mist',
            `${cancelled} cancelled registration${cancelled === 1 ? '' : 's'} not listed.`,
          ),
        );
      }
      if (hasMore) {
        const more = h('button', 'btn btn-secondary mt-2 text-sm', 'Load more roster');
        more.type = 'button';
        more.addEventListener('click', () => {
          void loadMore().catch((error: unknown) => {
            cell.appendChild(
              h('p', 'mt-2 text-sm text-red-800 dark:text-red-200', `Could not load more (${humanizeError(error)}).`),
            );
          });
        });
        cell.appendChild(more);
      }
    };

    const loadMore = async () => {
      const page = await listOpportunityRegistrationsPage(opportunityId, undefined, cursor);
      for (const registration of page.items) {
        if (registration.status === 'confirmed') confirmed.push(registration);
        else if (registration.status === 'cancelled') cancelled += 1;
      }
      cursor = page.nextCursor;
      hasMore = Boolean(page.nextCursor);
      render();
    };

    await loadMore();
  } catch (error) {
    cell.replaceChildren(h('p', 'text-sm text-red-800 dark:text-red-200', `Could not load roster (${humanizeError(error)}).`));
  }
}

function initVolunteerDashboard(root: HTMLElement) {
  const status = root.querySelector('[data-dash-status]');
  const denied = root.querySelector('[data-dash-denied]');
  const deniedReason = root.querySelector('[data-dash-denied-reason]');
  const signInButton = root.querySelector('[data-dash-sign-in]');
  const ready = root.querySelector('[data-dash-ready]');
  const rows = root.querySelector('[data-dash-rows]');
  const empty = root.querySelector('[data-dash-empty]');
  const loadMoreButton = root.querySelector('[data-dash-load-more]');
  const statsPartial = root.querySelector('[data-dash-stats-partial]');

  let items: VolunteerOpportunityDoc[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let hasMore = false;
  /** Groups this account may find volunteers for (milestone 3B); invitations themselves live on that page. */
  let finderGroups = new Set<string>();

  const loadFinderGroups = async (uid: string): Promise<Set<string>> => {
    if (!organizationPersistenceAvailable()) return new Set();
    try {
      const [{ listOwnGrants, organizationClientDb }, { findVolunteersGroupIds }] = await Promise.all([
        import('../lib/firebase/organization'),
        import('../lib/organization/operations/admin-access'),
      ]);
      const page = await listOwnGrants(organizationClientDb(), uid);
      return new Set(findVolunteersGroupIds(page.items, Date.now()));
    } catch {
      return new Set();
    }
  };

  const setStatus = (text: string, isError = false) => {
    if (!(status instanceof HTMLElement)) return;
    status.textContent = text;
    status.classList.toggle('text-red-800', isError);
    status.classList.toggle('dark:text-red-200', isError);
  };

  const deny = (reason: string, offerSignIn = false) => {
    setHidden(ready, true);
    setHidden(denied, false);
    setHidden(signInButton, !offerSignIn);
    if (deniedReason) deniedReason.textContent = reason;
    setStatus('');
  };

  const renderStats = (list: VolunteerOpportunityDoc[]) => {
    const stats = computeDashboardStats(list);
    for (const key of Object.keys(stats) as Array<keyof DashboardStats>) {
      const node = root.querySelector(`[data-stat="${key}"]`);
      if (node) node.textContent = String(stats[key]);
    }
    const note = loadedRecordsStatsNote(list.length, hasMore);
    if (statsPartial instanceof HTMLElement) {
      statsPartial.textContent = note ?? '';
      setHidden(statsPartial, !note);
    }
  };

  const renderRows = (list: VolunteerOpportunityDoc[]) => {
    if (!(rows instanceof HTMLElement)) return;
    rows.replaceChildren();
    setHidden(empty, list.length > 0);
    if (loadMoreButton instanceof HTMLButtonElement) {
      setHidden(loadMoreButton, !hasMore);
      loadMoreButton.disabled = !hasMore;
      loadMoreButton.textContent = 'Load more opportunities';
    }
    const ordered = [...list].sort(
      (a, b) => b.startDate.localeCompare(a.startDate) || a.title.localeCompare(b.title),
    );
    const groups = groupBySeries(ordered);
    for (const group of groups) {
      if (group.seriesId) rows.appendChild(seriesHeaderRow(group.seriesId, group.items));
      for (const item of group.items) appendRow(item, Boolean(group.seriesId));
    }
  };

  /** One row per date. Dates of a repeating schedule follow their schedule's header row. */
  const appendRow = (item: VolunteerOpportunityDoc, inSeries: boolean) => {
    if (!(rows instanceof HTMLElement)) return;
    const tr = h('tr', 'border-b border-line align-top dark:border-line-dark');
    tr.setAttribute('data-dash-row', item.id);
    if (item.seriesId) tr.setAttribute('data-dash-series-row', item.seriesId);

    const titleCell = h('th', `py-3 pr-3 font-bold ${inSeries ? 'pl-3' : ''}`);
    titleCell.scope = 'row';
    const titleLink = h('a', 'text-navy-800 underline dark:text-sand', item.title);
    titleLink.href = opportunityDetailHref(item.id);
    titleCell.appendChild(titleLink);

    const dateCell = h('td', 'px-3 py-3', opportunityWhen(item));
    const statusCell = h('td', 'px-3 py-3', statusLabel(item.status));
    const state = staffingState(item);
    const capacityCell = h('td', 'px-3 py-3');
    const badge = h(
      'p',
      `inline-block rounded-full border px-2 text-sm font-bold ${
        state === 'full'
          ? 'border-line dark:border-line-dark'
          : state === 'cancelled'
            ? 'border-line text-muted dark:border-line-dark dark:text-mist'
            : 'border-red-800 text-red-800 dark:border-red-200 dark:text-red-200'
      }`,
      staffingStateLabels[state],
    );
    badge.setAttribute('data-staffing-state', state);
    capacityCell.appendChild(badge);
    capacityCell.appendChild(
      h(
        'p',
        'mt-1',
        `${item.confirmedCount} of ${item.volunteersRequested} · ${remainingLabel(item.volunteersRequested, item.confirmedCount)}`,
      ),
    );
    if (hasNamedRoles(item)) {
      const roles = h('ul', 'mt-2 grid gap-1 text-sm');
      roles.setAttribute('data-role-list', '');
      for (const role of opportunityRoles(item)) {
        const entry = h('li', 'flex flex-wrap justify-between gap-x-3');
        entry.setAttribute('data-role', role.id);
        entry.append(
          h('span', 'font-bold', `${role.name} ${role.confirmed} / ${role.capacity}`),
          h(
            'span',
            role.full ? 'text-muted dark:text-mist' : 'text-red-800 dark:text-red-200',
            role.full ? 'Full' : `${role.remaining} more needed`,
          ),
        );
        roles.appendChild(entry);
      }
      capacityCell.appendChild(roles);
    }

    const actions = h('td', 'py-3 pl-3');
    const wrap = h('div', 'flex flex-wrap gap-2');
    const adminLink = h('a', 'btn btn-secondary text-sm', 'Manage');
    adminLink.href = '/admin/volunteers/';
    wrap.appendChild(adminLink);
    if (item.status !== 'draft') {
      const publicLink = h('a', 'btn btn-secondary text-sm', 'Public page');
      publicLink.href = opportunityDetailHref(item.id);
      wrap.appendChild(publicLink);
    }
    if (item.status === 'open' && item.groupId && (loadedFor?.endsWith(':administrator') || finderGroups.has(item.groupId))) {
      const findLink = h('a', 'btn btn-secondary text-sm', 'Find Volunteers');
      findLink.href = `/account/find-volunteers/?id=${encodeURIComponent(item.id)}`;
      findLink.setAttribute('data-dash-find', item.id);
      wrap.appendChild(findLink);
    }
    const rosterButton = h('button', 'btn btn-secondary text-sm', 'Show roster');
    rosterButton.type = 'button';
    rosterButton.setAttribute('aria-expanded', 'false');
    rosterButton.setAttribute('data-dash-roster-toggle', item.id);
    wrap.appendChild(rosterButton);
    actions.appendChild(wrap);

    tr.append(titleCell, dateCell, statusCell, capacityCell, actions);
    rows.appendChild(tr);

    let rosterRow: HTMLTableRowElement | null = null;
    rosterButton.addEventListener('click', () => {
      if (rosterRow) {
        rosterRow.remove();
        rosterRow = null;
        rosterButton.setAttribute('aria-expanded', 'false');
        rosterButton.textContent = 'Show roster';
        return;
      }
      rosterRow = h('tr', 'border-b border-line dark:border-line-dark');
      rosterRow.setAttribute('data-dash-roster', item.id);
      const cell = h('td', 'px-3 pb-4');
      cell.colSpan = 5;
      rosterRow.appendChild(cell);
      tr.after(rosterRow);
      rosterButton.setAttribute('aria-expanded', 'true');
      rosterButton.textContent = 'Hide roster';
      void fillRoster(cell, item);
    });
  };

  /** Summary row for a repeating schedule: how many of its loaded dates are staffed. */
  const seriesHeaderRow = (seriesId: string, items: VolunteerOpportunityDoc[]) => {
    const tr = h('tr', 'border-b border-line bg-cream dark:border-line-dark dark:bg-night-2');
    tr.setAttribute('data-dash-series', seriesId);
    const cell = h('th', 'px-3 py-3 text-left');
    cell.scope = 'colgroup';
    cell.colSpan = 5;
    cell.appendChild(h('span', 'block font-bold', `Repeating: ${items[0]!.title}`));
    const counts = { full: 0, partial: 0, empty: 0, cancelled: 0 };
    for (const item of items) counts[staffingState(item)] += 1;
    const parts = [
      seriesSummary(items.map((item) => item.startDate)),
      counts.full ? `${counts.full} fully staffed` : '',
      counts.partial ? `${counts.partial} need volunteers` : '',
      counts.empty ? `${counts.empty} with no volunteers yet` : '',
      counts.cancelled ? `${counts.cancelled} cancelled` : '',
    ].filter(Boolean);
    cell.appendChild(h('span', 'block text-sm font-normal', parts.join(' · ')));
    tr.appendChild(cell);
    return tr;
  };

  const loadPage = async (append: boolean) => {
    const page = await listManagedVolunteerOpportunitiesPage(undefined, append ? cursor : null);
    items = append ? mergeById(items, page.items) : page.items;
    cursor = page.nextCursor;
    hasMore = Boolean(page.nextCursor);
    renderStats(items);
    renderRows(items);
  };

  const load = async (uid: string) => {
    setStatus('Loading live opportunities…');
    try {
      items = [];
      cursor = null;
      hasMore = false;
      finderGroups = new Set();
      const groups = await loadFinderGroups(uid);
      if (!loadedFor?.startsWith(`${uid}:`)) return;
      finderGroups = groups;
      await loadPage(false);
      setHidden(denied, true);
      setHidden(ready, false);
      setStatus('');
    } catch (error) {
      setHidden(ready, true);
      setStatus(`Could not load opportunities (${humanizeError(error)}).`, true);
    }
  };

  signInButton?.addEventListener('click', () => {
    void signInWithGoogle().catch((error: unknown) => setStatus(humanizeError(error), true));
  });

  if (loadMoreButton instanceof HTMLButtonElement) {
    loadMoreButton.addEventListener('click', () => {
      loadMoreButton.disabled = true;
      loadMoreButton.textContent = 'Loading…';
      void loadPage(true)
        .then(() => setStatus(`Showing ${items.length} opportunities.`))
        .catch((error: unknown) => {
          setStatus(`Could not load more (${humanizeError(error)}).`, true);
          if (loadMoreButton instanceof HTMLButtonElement) {
            loadMoreButton.disabled = !hasMore;
            loadMoreButton.textContent = 'Load more opportunities';
            setHidden(loadMoreButton, !hasMore);
          }
        });
    });
  }

  if (!isFirebaseConfigured()) {
    deny('The organizer dashboard needs Firebase, which is not configured for this build.');
    return;
  }

  let loadedFor: string | null = null;
  subscribeToAuthSession((session) => {
    if (session.status === 'initializing' || session.status === 'idle') {
      setStatus('Checking your account…');
      return;
    }
    if (!session.user) {
      loadedFor = null;
      deny('Sign in with a volunteer organizer or administrator account to see the dashboard.', true);
      return;
    }
    if (session.status === 'error' || !session.profile) {
      deny(session.error || 'Your profile could not be loaded. Sign out and sign in again.');
      return;
    }
    if (!canManageVolunteers(session.profile.role as SiteRole)) {
      loadedFor = null;
      deny(
        'This account is not a volunteer organizer or administrator, so the dashboard is not available. Your own sign-ups are in My commitments.',
      );
      return;
    }
    const key = `${session.user.uid}:${session.profile.role}`;
    if (key === loadedFor) return;
    loadedFor = key;
    void load(session.user.uid);
  });
}

const page = document.querySelector('[data-volunteer-dashboard]');
if (page instanceof HTMLElement) initVolunteerDashboard(page);
