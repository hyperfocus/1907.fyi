import { canManageVolunteers, type SiteRole } from '../lib/access';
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
  registrationRoleId,
  roleNameFor,
  type VolunteerOpportunityDoc,
  type VolunteerRegistrationDoc,
} from '../lib/volunteers/types';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { h, opportunityWhen, rolesList, setHidden, statusLabel } from './volunteer-ui';

export type { DashboardStats };

function rosterEntry(opportunity: VolunteerOpportunityDoc, registration: VolunteerRegistrationDoc): string {
  if (!hasNamedRoles(opportunity)) return registration.displayName;
  const role = roleNameFor(opportunity, registrationRoleId(registration));
  return role ? `${registration.displayName} — ${role}` : registration.displayName;
}

async function fillRoster(cell: HTMLElement, opportunity: VolunteerOpportunityDoc) {
  const opportunityId = opportunity.id;
  cell.replaceChildren(h('p', 'text-sm text-muted dark:text-mist', 'Loading roster…'));
  try {
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    let hasMore = true;
    const confirmed: VolunteerRegistrationDoc[] = [];
    let cancelled = 0;

    const render = () => {
      cell.replaceChildren();
      const ordered = [...confirmed].sort((a, b) => a.displayName.localeCompare(b.displayName));
      if (ordered.length === 0) {
        cell.appendChild(h('p', 'text-sm', 'No confirmed volunteers yet.'));
      } else {
        const list = h('ul', 'grid gap-1 text-sm');
        for (const registration of ordered) list.appendChild(h('li', undefined, rosterEntry(opportunity, registration)));
        cell.appendChild(list);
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
    for (const item of ordered) {
      const tr = h('tr', 'border-b border-line align-top dark:border-line-dark');
      tr.setAttribute('data-dash-row', item.id);

      const titleCell = h('th', 'py-3 pr-3 font-bold');
      titleCell.scope = 'row';
      const titleLink = h('a', 'text-navy-800 underline dark:text-sand', item.title);
      titleLink.href = opportunityDetailHref(item.id);
      titleCell.appendChild(titleLink);

      const dateCell = h('td', 'px-3 py-3', opportunityWhen(item));
      const statusCell = h('td', 'px-3 py-3', statusLabel(item.status));
      const capacityCell = h(
        'td',
        'px-3 py-3',
        `${item.confirmedCount} of ${item.volunteersRequested} · ${remainingLabel(item.volunteersRequested, item.confirmedCount)}`,
      );
      const roles = rolesList(item, 'mt-2 grid gap-1 text-sm');
      if (roles) capacityCell.appendChild(roles);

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
    }
  };

  const loadPage = async (append: boolean) => {
    const page = await listManagedVolunteerOpportunitiesPage(undefined, append ? cursor : null);
    items = append ? mergeById(items, page.items) : page.items;
    cursor = page.nextCursor;
    hasMore = Boolean(page.nextCursor);
    renderStats(items);
    renderRows(items);
  };

  const load = async () => {
    setStatus('Loading live opportunities…');
    try {
      items = [];
      cursor = null;
      hasMore = false;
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
    void load();
  });
}

const page = document.querySelector('[data-volunteer-dashboard]');
if (page instanceof HTMLElement) initVolunteerDashboard(page);
