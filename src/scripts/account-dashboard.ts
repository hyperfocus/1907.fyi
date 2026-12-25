import {
  canAccessAdminPortal,
  organizationPersistenceAvailable,
  canManageAnnouncements,
  canManageCalendarEvents,
  canManageUserRoles,
  canManageVolunteers,
  roleLabel,
  type SiteRole,
} from '../lib/access';
import { sortOccurrences, type CalendarOccurrence } from '../lib/calendar';
import { formatWhen, isUpcoming } from '../lib/dates';
import { connectedAppsAvailable } from '../lib/mcp/connected-apps';
import { FIREBASE_USE_EMULATORS, isFirebaseConfigured } from '../lib/firebase/config';
import {
  announcementDetailHref,
  listPinnedPublicAnnouncementsPage,
} from '../lib/firebase/announcements';
import {
  eventDetailHref,
  listPublicCalendarEvents,
  publicOccurrencesFromEvents,
} from '../lib/firebase/calendar-events';
import {
  isItemSaved,
  listSavedItemsPage,
  removeSavedItem,
} from '../lib/firebase/saved-items';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import {
  cancelOpportunityRegistration,
  enrichMyRegistrationRows,
  listMyRegistrationsPage,
  opportunityDetailHref,
} from '../lib/firebase/volunteer-opportunities';
import { getNotificationPreferences } from '../lib/firebase/notification-preferences';
import { getVolunteerSkillsStatus } from '../lib/firebase/volunteer-skills';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { shareSkillsLabel } from '../lib/site';
import { participationLabels } from '../lib/volunteers/skills';
import { buildIcs } from '../lib/ics';
import { volunteerIcsAlarms } from '../lib/notifications/ics-alarms';
import {
  compareSchedule,
  isCalendarOccurrenceBookmarked,
  mergeSavedItemPages,
} from '../lib/saved/bookmarks';
import { resolveSavedItem } from '../lib/saved/resolve';
import type { ArticleCatalogEntry, ResolvedSavedItem } from '../lib/saved/types';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { createAccountScope } from '../lib/ui/account-scope';
import type { VolunteerOpportunityDoc, VolunteerRegistrationDoc } from '../lib/volunteers/types';
import { installInterestTestDelay, interestTestPause } from './interest-test-delay';
import { commitmentRoleName, isOpportunityOver, opportunityWhen, statusLabel } from './volunteer-ui';

const COMMITMENT_PAGE_LIMIT = 2;
const COMMITMENT_DISPLAY_LIMIT = 5;
const EVENT_DISPLAY_LIMIT = 5;
const UPDATE_DISPLAY_LIMIT = 5;

type CommitmentEntry = {
  registration: VolunteerRegistrationDoc;
  opportunity: VolunteerOpportunityDoc;
};

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function firstName(displayName: string | null | undefined, email: string | null | undefined): string {
  const raw = (displayName || '').trim();
  if (raw) return raw.split(/\s+/)[0] ?? raw;
  const local = (email || '').split('@')[0];
  return local || 'there';
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}

function readArticleCatalog(): Map<string, ArticleCatalogEntry> {
  const node = document.getElementById('my1907-article-catalog');
  if (!node?.textContent) return new Map();
  try {
    const parsed = JSON.parse(node.textContent) as ArticleCatalogEntry[];
    return new Map(parsed.map((item) => [item.slug, item]));
  } catch {
    return new Map();
  }
}

function el<T extends Element>(root: ParentNode, selector: string): T | null {
  return root.querySelector(selector);
}

function setText(node: Element | null, text: string) {
  if (node) node.textContent = text;
}

function setHidden(node: Element | null, hidden: boolean) {
  if (node instanceof HTMLElement) node.hidden = hidden;
}

function actionLink(href: string, label: string): HTMLLIElement {
  const li = document.createElement('li');
  const a = document.createElement('a');
  a.href = href;
  a.className =
    'flex min-h-12 items-center rounded-xl border border-line px-4 py-3 font-bold no-underline dark:border-line-dark';
  a.textContent = label;
  li.append(a);
  return li;
}

const root = document.querySelector('[data-my1907-dashboard]');
if (root instanceof HTMLElement && isFirebaseConfigured()) {
  installInterestTestDelay();
  const articleCatalog = readArticleCatalog();
  /** Every load, cancellation and removal belongs to one account epoch; see createAccountScope. */
  const scope = createAccountScope({});
  let savedCursor: Awaited<ReturnType<typeof listSavedItemsPage>>['nextCursor'] = null;
  let resolvedSaved: ResolvedSavedItem[] = [];
  let savedIds = new Set<string>();
  let commitmentCalendarEventIds = new Set<string>();

  const opportunityToOccurrence = (opportunity: VolunteerOpportunityDoc): CalendarOccurrence => ({
    id: opportunity.id,
    occurrenceDate: opportunity.startDate,
    title: opportunity.title,
    description: opportunity.description,
    category: 'volunteer',
    startTime: opportunity.startTime || undefined,
    endTime: opportunity.endTime || undefined,
    location: opportunity.location || undefined,
    href: opportunityDetailHref(opportunity.id),
    official: opportunity.origin === 'lodge-official',
    demonstration: Boolean(opportunity.demonstration),
    origin: opportunity.origin,
    status: opportunity.status,
  });

  const downloadCommitmentIcs = (opportunity: VolunteerOpportunityDoc) => {
    const downloadUid = scope.uid;
    const downloadGen = scope.epoch;
    void (async () => {
      let alarms = volunteerIcsAlarms(null);
      if (downloadUid) {
        try {
          const prefs = await getNotificationPreferences(downloadUid);
          if (downloadGen !== scope.epoch || scope.uid !== downloadUid) return;
          alarms = volunteerIcsAlarms(prefs);
        } catch {
          // Fall through with no alarm rather than inventing a hardcoded offset.
        }
      }
      if (downloadGen !== scope.epoch) return;
      const ics = buildIcs([opportunityToOccurrence(opportunity)], {
        name: opportunity.title,
        description: 'Volunteer commitment from My 1907',
        // VALARM only when start time is known and the member selected reminder offsets.
        alarms,
      });
      const blob = new Blob([ics], { type: 'text/calendar' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${opportunity.id}-${opportunity.startDate}.ics`;
      anchor.click();
      URL.revokeObjectURL(url);
    })();
  };

  const isAuthorized = (expected: number) =>
    expected === scope.epoch && Boolean(scope.uid);

  const paintGreeting = (session: AuthSession) => {
    const name = session.profile?.displayName || session.user?.displayName || '';
    const email = session.profile?.email || session.user?.email || '';
    const greet = firstName(name, email);
    setText(el(root, '[data-my1907-greeting]'), `Hello, ${greet}`);
    setText(el(root, '[data-my1907-settings-name]'), name || '—');
    setText(el(root, '[data-my1907-settings-email]'), email || '—');
    setText(
      el(root, '[data-my1907-settings-role]'),
      session.role ? roleLabel(session.role) : '—',
    );

    const photo = el<HTMLImageElement>(root, '[data-my1907-photo]');
    const fallback = el<HTMLElement>(root, '[data-my1907-photo-fallback]');
    const photoURL = session.profile?.photoURL || session.user?.photoURL || null;
    if (photo && fallback) {
      if (photoURL) {
        photo.hidden = false;
        photo.src = photoURL;
        photo.alt = '';
        fallback.hidden = true;
      } else {
        photo.hidden = true;
        photo.removeAttribute('src');
        fallback.hidden = false;
        fallback.textContent = initials(name || email || '?');
      }
    }
  };

  let actionsGeneration = 0;
  const paintActions = (role: SiteRole | null) => {
    const generation = ++actionsGeneration;
    const list = el<HTMLUListElement>(root, '[data-my1907-member-actions]');
    const tools = el<HTMLUListElement>(root, '[data-my1907-role-actions]');
    if (!list || !tools) return;
    list.replaceChildren(
      actionLink('/volunteer/', 'Volunteer opportunities'),
      actionLink('/volunteer/mine/', 'My commitments'),
      actionLink('/get-involved/committees/', 'Committees'),
      actionLink('/account/skills/', shareSkillsLabel),
      actionLink('/calendar/', 'Calendar'),
      actionLink('/account/#my1907-saved-title', 'Saved items'),
      actionLink('/account/notifications/', 'Notifications'),
      actionLink('/account/notifications/settings/', 'Notification preferences'),
    );
    tools.replaceChildren();
    if (canManageVolunteers(role)) {
      tools.append(
        actionLink('/volunteer/dashboard/', 'Organizer dashboard'),
        actionLink('/admin/volunteers/', 'Manage opportunities'),
      );
    }
    if (canManageCalendarEvents(role)) {
      tools.append(actionLink('/admin/calendar/', 'Manage calendar'));
      if (connectedAppsAvailable()) tools.append(actionLink('/account/connected-apps/', 'Connected apps'));
    }
    if (canManageAnnouncements(role)) {
      tools.append(actionLink('/admin/announcements/', 'Manage announcements'));
    }
    if (canManageUserRoles(role)) {
      tools.append(actionLink('/admin/users/', 'Manage website accounts'));
    }
    if (canAccessAdminPortal(role)) {
      tools.append(actionLink('/admin/', 'Administration portal'));
    }
    const showRegistry = () => {
      tools.append(actionLink('/account/skills-registry/', 'Volunteer Skills Registry'));
      setHidden(el(root, '[data-my1907-role-tools]'), false);
    };
    if (role === 'administrator') showRegistry();
    else if (scope.uid && organizationPersistenceAvailable()) {
      const uid = scope.uid;
      const epoch = scope.epoch;
      void Promise.all([
        import('../lib/firebase/organization'),
        import('../lib/organization/operations/admin-access'),
      ]).then(async ([{ organizationClientDb, listOwnGrantsFromServer }, { findVolunteersGroupIds }]) => {
        const grants = await listOwnGrantsFromServer(organizationClientDb(), uid);
        if (scope.current(epoch, uid) && generation === actionsGeneration && findVolunteersGroupIds(grants.items, Date.now()).length) showRegistry();
      }).catch(() => { /* The registry checks access independently. */ });
    }
    setHidden(el(root, '[data-my1907-role-tools]'), tools.childElementCount === 0);
  };

  const clearDashboard = () => {
    savedCursor = null;
    resolvedSaved = [];
    savedIds = new Set();
    commitmentCalendarEventIds = new Set();
    for (const selector of [
      '[data-my1907-commitments-list]',
      '[data-my1907-events-list]',
      '[data-my1907-updates-list]',
      '[data-my1907-saved-list]',
      '[data-my1907-member-actions]',
      '[data-my1907-role-actions]',
    ]) {
      el(root, selector)?.replaceChildren();
    }
    setHidden(el(root, '[data-my1907-role-tools]'), true);
    setHidden(el(root, '[data-my1907-skills]'), true);
    setText(el(root, '[data-my1907-skills-status]'), '');
    setHidden(el(root, '[data-my1907-invitations]'), true);
    setText(el(root, '[data-my1907-invitations-status]'), '');
    setText(el(root, '[data-my1907-commitments-status]'), '');
    setText(el(root, '[data-my1907-events-status]'), '');
    setText(el(root, '[data-my1907-updates-status]'), '');
    setText(el(root, '[data-my1907-saved-status]'), '');
    setText(el(root, '[data-my1907-commitments-note]'), '');
    setText(el(root, '[data-my1907-saved-note]'), '');
    setHidden(el(root, '[data-my1907-commitments-empty]'), true);
    setHidden(el(root, '[data-my1907-events-empty]'), true);
    setHidden(el(root, '[data-my1907-updates-empty]'), true);
    setHidden(el(root, '[data-my1907-saved-empty]'), true);
    setHidden(el(root, '[data-my1907-saved-more]'), true);
    setText(el(root, '[data-my1907-greeting]'), 'Hello');
    setText(el(root, '[data-my1907-settings-name]'), '');
    setText(el(root, '[data-my1907-settings-email]'), '');
    setText(el(root, '[data-my1907-settings-role]'), '');
    const photo = el<HTMLImageElement>(root, '[data-my1907-photo]');
    if (photo) {
      photo.hidden = true;
      photo.removeAttribute('src');
    }
  };

  const loadCommitments = async (authGen: number) => {
    const status = el(root, '[data-my1907-commitments-status]');
    const list = el<HTMLUListElement>(root, '[data-my1907-commitments-list]');
    const empty = el(root, '[data-my1907-commitments-empty]');
    const note = el(root, '[data-my1907-commitments-note]');
    const owner = scope.uid;
    if (!owner || !list || !isAuthorized(authGen)) return;
    setText(status, 'Loading commitments…');
    setHidden(empty, true);
    list.replaceChildren();

    try {
      let cursor = null as Awaited<ReturnType<typeof listMyRegistrationsPage>>['nextCursor'];
      const collected: Array<{
        registration: VolunteerRegistrationDoc;
        opportunity: VolunteerOpportunityDoc | null;
      }> = [];
      let pages = 0;
      let hasMore = false;
      do {
        const page = await listMyRegistrationsPage(owner, undefined, cursor);
        await interestTestPause('my1907-commitments');
        if (!isAuthorized(authGen)) return;
        const enriched = await enrichMyRegistrationRows(page.items);
        if (!isAuthorized(authGen)) return;
        collected.push(...enriched);
        cursor = page.nextCursor;
        hasMore = Boolean(page.nextCursor);
        pages += 1;
      } while (hasMore && pages < COMMITMENT_PAGE_LIMIT);

      const upcoming: CommitmentEntry[] = collected
        .filter((entry): entry is CommitmentEntry => {
          if (entry.registration.status !== 'confirmed' || !entry.opportunity) return false;
          const opportunity = entry.opportunity;
          if (opportunity.status === 'cancelled' || opportunity.status === 'completed') return false;
          if (opportunity.status === 'archived') return false;
          return !isOpportunityOver(opportunity);
        })
        .sort((a, b) =>
          compareSchedule(
            {
              startDate: a.opportunity.startDate,
              startTime: a.opportunity.startTime,
              title: a.opportunity.title,
            },
            {
              startDate: b.opportunity.startDate,
              startTime: b.opportunity.startTime,
              title: b.opportunity.title,
            },
          ),
        );

      const shown = upcoming.slice(0, COMMITMENT_DISPLAY_LIMIT);
      commitmentCalendarEventIds = new Set(
        upcoming
          .map((entry) => entry.opportunity.relatedCalendarEventId)
          .filter((id): id is string => Boolean(id)),
      );
      list.replaceChildren();
      for (const entry of shown) {
        const li = document.createElement('li');
        li.className =
          'rounded-xl border border-line px-4 py-3 dark:border-line-dark';
        li.innerHTML = `
          <p class="font-sans text-lg text-navy-900 dark:text-fog">
            <a class="no-underline" href="${escapeHtml(opportunityDetailHref(entry.opportunity.id))}">${escapeHtml(entry.opportunity.title)}</a>
          </p>
          <p class="mt-1 text-sm">${escapeHtml(opportunityWhen(entry.opportunity))}</p>
          <p class="mt-1 text-sm text-muted dark:text-mist">${escapeHtml(entry.opportunity.location || '')}</p>
          <p class="mt-1 text-sm font-bold">${escapeHtml(statusLabel(entry.registration.status))} registration</p>
        `;
        const role = commitmentRoleName(entry.opportunity, entry.registration);
        if (role) {
          const roleLine = document.createElement('p');
          roleLine.className = 'mt-1 text-sm';
          roleLine.textContent = `Role: ${role}`;
          li.appendChild(roleLine);
        }
        const actions = document.createElement('div');
        actions.className = 'mt-3 flex flex-wrap gap-2';
        const ics = document.createElement('button');
        ics.type = 'button';
        ics.className = 'btn btn-secondary';
        ics.textContent = 'Download calendar (.ics)';
        ics.addEventListener('click', () => downloadCommitmentIcs(entry.opportunity));
        actions.append(ics);
        if (operationalMutationsAllowed()) {
          const cancel = document.createElement('button');
          cancel.type = 'button';
          cancel.className = 'btn btn-secondary';
          cancel.textContent = 'Cancel registration';
          cancel.addEventListener('click', () => {
            const owner = scope.uid;
            const lock = scope.lock;
            if (!owner || !isAuthorized(authGen) || lock.isBusy) return;
            const series = entry.opportunity.seriesId
              ? '\n\nOnly this date is cancelled. Your sign-ups for other dates stay as they are.'
              : '';
            if (
              !window.confirm(
                `Cancel your registration${role ? ` as ${role}` : ''} for “${entry.opportunity.title}” on ${opportunityWhen(entry.opportunity)}?${series}`,
              )
            ) {
              return;
            }
            void lock.run(async () => {
              if (!isAuthorized(authGen)) return;
              try {
                try {
                  await cancelOpportunityRegistration(entry.opportunity.id, owner);
                } finally {
                  await interestTestPause('my1907-cancel');
                }
                if (!isAuthorized(authGen)) return;
                notify('Registration cancelled.', 'success');
                await loadCommitments(authGen);
              } catch (error) {
                if (!isAuthorized(authGen)) return;
                notify(humanizeError(error), 'error');
              }
            });
          });
          actions.append(cancel);
        }
        li.append(actions);
        list.append(li);
      }

      setHidden(empty, shown.length > 0);
      setText(status, '');
      setText(
        note,
        hasMore || pages >= COMMITMENT_PAGE_LIMIT
          ? 'Your next confirmed sign-ups, from your most recent registrations. Some older ones may not be shown here; open Full history to see them all.'
          : shown.length > 0
            ? 'Your next confirmed sign-ups, soonest first.'
            : '',
      );
    } catch (error) {
      if (!isAuthorized(authGen)) return;
      setText(status, `Could not load commitments (${humanizeError(error)}).`);
      setHidden(empty, true);
    }
  };

  const readPublicEvents = async () => {
    if (FIREBASE_USE_EMULATORS) {
      const hook = window.__1907TestAuth?.listPublicCalendarEvents;
      if (hook) {
        return (await hook()) as Awaited<ReturnType<typeof listPublicCalendarEvents>>;
      }
    }
    return listPublicCalendarEvents();
  };

  const loadEvents = async (authGen: number) => {
    const status = el(root, '[data-my1907-events-status]');
    const list = el<HTMLUListElement>(root, '[data-my1907-events-list]');
    const empty = el(root, '[data-my1907-events-empty]');
    if (!list) return;
    setText(status, 'Loading events…');
    setHidden(empty, true);
    list.replaceChildren();
    try {
      const events = await readPublicEvents();
      if (!isAuthorized(authGen)) return;
      const occurrences = sortOccurrences(
        publicOccurrencesFromEvents(events)
          .filter((item) => isUpcoming(item.occurrenceDate))
          .filter((item) => !commitmentCalendarEventIds.has(item.id)),
      ).slice(0, EVENT_DISPLAY_LIMIT);

      for (const item of occurrences) {
        let bookmarked = isCalendarOccurrenceBookmarked(
          item.id,
          item.occurrenceDate,
          resolvedSaved,
        );
        // Confirm against Firestore so bookmarks past the loaded saved-items page still highlight.
        if (!bookmarked && scope.uid) {
          bookmarked = await isItemSaved(scope.uid, 'calendar', item.id, item.occurrenceDate);
          if (!isAuthorized(authGen)) return;
        }
        const li = document.createElement('li');
        const demo = item.demonstration
          ? '<span class="ml-2 text-xs font-bold uppercase tracking-wide text-copper">Demonstration</span>'
          : '';
        li.className =
          'rounded-xl border border-line px-4 py-3 dark:border-line-dark';
        li.dataset.eventId = item.id;
        li.dataset.occurrenceDate = item.occurrenceDate;
        if (bookmarked) li.dataset.eventSaved = 'true';
        li.innerHTML = `
          <p class="font-sans text-lg text-navy-900 dark:text-fog">
            <a class="no-underline" href="${escapeHtml(eventDetailHref(item.id, item.occurrenceDate))}">${escapeHtml(item.title)}</a>
            ${bookmarked ? '<span class="ml-2 text-xs font-bold text-copper" data-event-saved-label>Saved</span>' : ''}
            ${demo}
          </p>
          <p class="mt-1 text-sm">${escapeHtml(formatWhen(item.occurrenceDate, item.startTime, undefined, item.endTime))}</p>
          <p class="mt-1 text-sm text-muted dark:text-mist">${escapeHtml(item.status === 'cancelled' ? 'Cancelled' : item.location || '')}</p>
        `;
        list.append(li);
      }
      setHidden(empty, occurrences.length > 0);
      setText(status, '');
    } catch (error) {
      if (!isAuthorized(authGen)) return;
      setText(status, `Could not load events (${humanizeError(error)}).`);
      setHidden(empty, true);
    }
  };

  const loadUpdates = async (authGen: number) => {
    const status = el(root, '[data-my1907-updates-status]');
    const list = el<HTMLUListElement>(root, '[data-my1907-updates-list]');
    const empty = el(root, '[data-my1907-updates-empty]');
    if (!list) return;
    setText(status, 'Loading updates…');
    setHidden(empty, true);
    list.replaceChildren();
    try {
      const page = await listPinnedPublicAnnouncementsPage(UPDATE_DISPLAY_LIMIT);
      if (!isAuthorized(authGen)) return;
      for (const item of page.items.slice(0, UPDATE_DISPLAY_LIMIT)) {
        const li = document.createElement('li');
        li.className =
          'rounded-xl border border-line px-4 py-3 dark:border-line-dark';
        const official = item.origin === 'lodge-official' ? 'Official lodge notice' : 'Independent notice';
        li.innerHTML = `
          <p class="text-xs font-bold uppercase tracking-wide text-copper">${escapeHtml(official)}</p>
          <p class="mt-1 font-sans text-lg text-navy-900 dark:text-fog">
            <a class="no-underline" href="${escapeHtml(announcementDetailHref(item.id))}">${escapeHtml(item.title)}</a>
          </p>
          <p class="mt-1 text-sm text-muted dark:text-mist">${escapeHtml(item.summary)}</p>
        `;
        list.append(li);
      }
      setHidden(empty, page.items.length > 0);
      setText(status, '');
    } catch (error) {
      if (!isAuthorized(authGen)) return;
      setText(status, `Could not load updates (${humanizeError(error)}).`);
    }
  };

  const paintSaved = () => {
    const list = el<HTMLUListElement>(root, '[data-my1907-saved-list]');
    const empty = el(root, '[data-my1907-saved-empty]');
    const more = el<HTMLButtonElement>(root, '[data-my1907-saved-more]');
    if (!list) return;
    list.replaceChildren();
    for (const item of resolvedSaved) {
      const li = document.createElement('li');
      li.className =
        'rounded-xl border border-line px-4 py-3 dark:border-line-dark';
      li.dataset.savedId = item.id;
      if (item.available && item.href) {
        li.innerHTML = `
          <p class="text-xs font-bold uppercase tracking-wide text-muted dark:text-mist">${escapeHtml(item.type)}</p>
          <p class="mt-1 font-sans text-lg text-navy-900 dark:text-fog">
            <a class="no-underline" href="${escapeHtml(item.href)}">${escapeHtml(item.title)}</a>
          </p>
          <p class="mt-1 text-sm text-muted dark:text-mist">${escapeHtml(item.detail || '')}</p>
        `;
      } else {
        li.innerHTML = `
          <p class="font-bold">${escapeHtml(item.title)}</p>
          <p class="mt-1 text-sm text-muted dark:text-mist">${escapeHtml(item.unavailableReason || 'Unavailable')}</p>
        `;
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-secondary mt-3';
      remove.dataset.my1907SavedRemove = item.id;
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        const authGen = scope.epoch;
        const owner = scope.uid;
        void scope.lock.run(async () => {
          if (!owner || !isAuthorized(authGen)) return;
          try {
            await removeSavedItem(owner, item.id);
            if (!isAuthorized(authGen)) return;
            resolvedSaved = resolvedSaved.filter((row) => row.id !== item.id);
            savedIds.delete(item.id);
            paintSaved();
            notify('Removed from saved items.', 'info');
            if (item.type === 'calendar') await loadEvents(authGen);
          } catch (error) {
            if (!isAuthorized(authGen)) return;
            notify(humanizeError(error), 'error');
          }
        });
      });
      li.append(remove);
      list.append(li);
    }
    setHidden(empty, resolvedSaved.length > 0);
    setHidden(more, !savedCursor);
    setText(el(root, '[data-my1907-saved-status]'), '');
    setText(
      el(root, '[data-my1907-saved-note]'),
      savedCursor
        ? 'Showing your most recently saved items. Load more for older bookmarks.'
        : 'Saved on this website account and synced across your signed-in devices.',
    );
  };

  const readSavedPage = async (
    uid: string,
    pageSize: number | undefined,
    cursor: Awaited<ReturnType<typeof listSavedItemsPage>>['nextCursor'],
  ) => {
    if (FIREBASE_USE_EMULATORS) {
      const hook = window.__1907TestAuth?.listSavedItemsPage;
      if (hook) {
        return (await hook(uid, pageSize, cursor)) as unknown as Awaited<
          ReturnType<typeof listSavedItemsPage>
        >;
      }
    }
    return listSavedItemsPage(uid, pageSize, cursor);
  };

  const loadSaved = async (authGen: number, append = false) => {
    const owner = scope.uid;
    if (!owner || !isAuthorized(authGen)) return;
    const status = el(root, '[data-my1907-saved-status]');
    setText(status, append ? 'Loading more…' : 'Loading saved items…');
    try {
      if (!append) savedCursor = null;
      const page = await readSavedPage(owner, undefined, append ? savedCursor : null);
      if (!isAuthorized(authGen)) return;
      const nextResolved: ResolvedSavedItem[] = [];
      for (const item of page.items) {
        // Skip duplicates only while appending; full refresh must re-resolve every row.
        if (append && savedIds.has(item.id)) continue;
        nextResolved.push(await resolveSavedItem(item, articleCatalog));
        if (!isAuthorized(authGen)) return;
      }
      const merged = mergeSavedItemPages(resolvedSaved, nextResolved, append);
      resolvedSaved = merged.items;
      savedIds = merged.ids;
      savedCursor = page.nextCursor;
      paintSaved();
    } catch (error) {
      if (!isAuthorized(authGen)) return;
      setText(status, `Could not load saved items (${humanizeError(error)}).`);
      if (!append) {
        setHidden(el(root, '[data-my1907-saved-empty]'), true);
        setHidden(el(root, '[data-my1907-saved-more]'), true);
      }
    }
  };

  /** One line with the member's registry status; a failed read says so rather than “Not participating”. */
  const loadSkillsStatus = async (authGen: number) => {
    const owner = scope.uid;
    const line = el(root, '[data-my1907-skills]');
    const status = el(root, '[data-my1907-skills-status]');
    const action = el(root, '[data-my1907-skills-action]');
    if (!owner || !line || !isAuthorized(authGen)) return;
    try {
      const state = await getVolunteerSkillsStatus(owner);
      if (!isAuthorized(authGen)) return;
      setText(status, participationLabels[state]);
      setText(action, state === 'none' ? 'Create a profile' : 'Manage');
    } catch {
      if (!isAuthorized(authGen)) return;
      setText(status, 'Could not load');
      setText(action, 'Open');
    }
    setHidden(line, false);
  };

  /**
   * Pending volunteer invitations, counted only while their opportunity still takes sign-ups. Shown
   * only to members who have received one; nothing is asked of anyone else.
   */
  const loadInvitations = async (authGen: number) => {
    const owner = scope.uid;
    const line = el(root, '[data-my1907-invitations]');
    const status = el(root, '[data-my1907-invitations-status]');
    if (!owner || !line || !isAuthorized(authGen)) return;
    try {
      const [{ listMyInvitations }, { getVolunteerOpportunity }, { invitationDisplayStatus }] = await Promise.all([
        import('../lib/firebase/volunteer-invitations'),
        import('../lib/firebase/volunteer-opportunities'),
        import('../lib/volunteers/invitations'),
      ]);
      const invitations = await listMyInvitations(owner);
      if (!isAuthorized(authGen) || invitations.length === 0) return;
      const stored = invitations.filter((invitation) => invitation.status === 'pending');
      const opportunities = await Promise.all(stored.map((invitation) => getVolunteerOpportunity(invitation.opportunityId).catch(() => null)));
      if (!isAuthorized(authGen)) return;
      const now = Date.now();
      const pending = stored.filter((invitation, index) => invitationDisplayStatus(invitation, opportunities[index] ?? null, now) === 'pending').length;
      setText(status, pending ? `${pending} pending` : 'none pending');
    } catch {
      if (!isAuthorized(authGen)) return;
      setText(status, 'could not load');
    }
    setHidden(line, false);
  };

  const boot = async (session: AuthSession) => {
    const authGen = scope.epoch;
    if (!scope.uid) return;
    paintGreeting(session);
    paintActions(session.role);
    await Promise.all([
      loadCommitments(authGen),
      loadSaved(authGen, false),
      loadUpdates(authGen),
      loadSkillsStatus(authGen),
      loadInvitations(authGen),
    ]);
    if (!isAuthorized(authGen)) return;
    await loadEvents(authGen);
  };

  el(root, '[data-my1907-saved-more]')?.addEventListener('click', () => {
    const authGen = scope.epoch;
    void scope.lock.run(async () => {
      if (!isAuthorized(authGen)) return;
      await loadSaved(authGen, true);
    });
  });

  document.addEventListener('1907:saved-items-changed', (event) => {
    const authGen = scope.epoch;
    if (!isAuthorized(authGen) || !scope.uid) return;
    const detail = (event as CustomEvent<{ uid?: string }>).detail;
    if (detail?.uid && detail.uid !== scope.uid) return;
    void loadSaved(authGen, false).then(() => {
      if (!isAuthorized(authGen)) return;
      return loadEvents(authGen);
    });
  });

  subscribeToAuthSession((session) => {
    if (scope.update(session)) {
      // Another account, none, or a profile that failed or is reloading: drop everything private at
      // once, even while an earlier account's work is still running, then load for the new account.
      clearDashboard();
      if (scope.uid) void boot(session);
      return;
    }
    // Same account: refresh greeting/actions for live role changes without tearing down lists.
    if (scope.uid) {
      paintGreeting(session);
      paintActions(session.role);
    }
  });
}
