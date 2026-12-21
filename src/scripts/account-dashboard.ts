import {
  canAccessAdminPortal,
  canManageAnnouncements,
  canManageCalendarEvents,
  canManageUserRoles,
  canManageVolunteers,
  roleLabel,
  type SiteRole,
} from '../lib/access';
import { sortOccurrences, type CalendarOccurrence } from '../lib/calendar';
import { formatWhen, isUpcoming } from '../lib/dates';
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
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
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
import { OperationLock } from '../lib/ui/operation-lock';
import type { VolunteerOpportunityDoc, VolunteerRegistrationDoc } from '../lib/volunteers/types';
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
  const articleCatalog = readArticleCatalog();
  const lock = new OperationLock();
  let authGeneration = 0;
  let actorUid: string | null = null;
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
    const downloadUid = actorUid;
    const downloadGen = authGeneration;
    void (async () => {
      let alarms = volunteerIcsAlarms(null);
      if (downloadUid) {
        try {
          const prefs = await getNotificationPreferences(downloadUid);
          if (downloadGen !== authGeneration || actorUid !== downloadUid) return;
          alarms = volunteerIcsAlarms(prefs);
        } catch {
          // Fall through with no alarm rather than inventing a hardcoded offset.
        }
      }
      if (downloadGen !== authGeneration) return;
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
    expected === authGeneration && Boolean(actorUid);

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

  const paintActions = (role: SiteRole | null) => {
    const list = el<HTMLUListElement>(root, '[data-my1907-actions]');
    if (!list) return;
    list.replaceChildren();
    list.append(
      actionLink('/volunteer/mine/', 'My commitments'),
      actionLink('/account/notifications/', 'Notifications'),
      actionLink('/account/notifications/settings/', 'Notification preferences'),
      actionLink('/account/#my1907-saved-title', 'Saved items'),
      actionLink('/calendar/', 'Calendar'),
      actionLink('/volunteer/', 'Volunteer opportunities'),
    );
    if (canManageCalendarEvents(role)) {
      list.append(actionLink('/admin/calendar/', 'Manage calendar'));
    }
    if (canManageVolunteers(role)) {
      list.append(
        actionLink('/admin/volunteers/', 'Manage opportunities'),
        actionLink('/volunteer/dashboard/', 'Organizer dashboard'),
      );
    }
    if (canAccessAdminPortal(role)) {
      list.append(actionLink('/admin/', 'Administration portal'));
    }
    if (canManageAnnouncements(role)) {
      list.append(actionLink('/admin/announcements/', 'Manage announcements'));
    }
    if (canManageUserRoles(role)) {
      list.append(actionLink('/admin/users/', 'Manage website accounts'));
    }
  };

  const clearDashboard = () => {
    authGeneration += 1;
    actorUid = null;
    savedCursor = null;
    resolvedSaved = [];
    savedIds = new Set();
    commitmentCalendarEventIds = new Set();
    for (const selector of [
      '[data-my1907-commitments-list]',
      '[data-my1907-events-list]',
      '[data-my1907-updates-list]',
      '[data-my1907-saved-list]',
      '[data-my1907-actions]',
    ]) {
      el(root, selector)?.replaceChildren();
    }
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
    if (!actorUid || !list) return;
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
        const page = await listMyRegistrationsPage(actorUid, undefined, cursor);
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
            void lock.run(async () => {
              if (!actorUid || !isAuthorized(authGen)) return;
              if (
                !window.confirm(
                  `Cancel your registration for “${entry.opportunity.title}”?`,
                )
              ) {
                return;
              }
              try {
                await cancelOpportunityRegistration(entry.opportunity.id, actorUid);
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
      const parts = [
        'Upcoming confirmed commitments, sorted by schedule date.',
        'Registration records load by recent activity, so this list is built from the latest registration pages—not a guarantee of every future commitment.',
      ];
      if (hasMore || pages >= COMMITMENT_PAGE_LIMIT) {
        parts.push('More registrations may exist. Open Full history for the complete list.');
      }
      setText(note, parts.join(' '));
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
        if (!bookmarked && actorUid) {
          bookmarked = await isItemSaved(actorUid, 'calendar', item.id, item.occurrenceDate);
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
        void lock.run(async () => {
          const authGen = authGeneration;
          if (!actorUid || !isAuthorized(authGen)) return;
          try {
            await removeSavedItem(actorUid, item.id);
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
    if (!actorUid) return;
    const status = el(root, '[data-my1907-saved-status]');
    setText(status, append ? 'Loading more…' : 'Loading saved items…');
    try {
      if (!append) savedCursor = null;
      const page = await readSavedPage(actorUid, undefined, append ? savedCursor : null);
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

  const boot = async (session: AuthSession) => {
    authGeneration += 1;
    const authGen = authGeneration;
    actorUid = session.user?.uid ?? null;
    if (!actorUid) {
      clearDashboard();
      return;
    }
    paintGreeting(session);
    paintActions(session.role);
    await Promise.all([loadCommitments(authGen), loadSaved(authGen, false), loadUpdates(authGen)]);
    if (!isAuthorized(authGen)) return;
    await loadEvents(authGen);
  };

  el(root, '[data-my1907-saved-more]')?.addEventListener('click', () => {
    void lock.run(async () => {
      const authGen = authGeneration;
      if (!isAuthorized(authGen)) return;
      await loadSaved(authGen, true);
    });
  });

  document.addEventListener('1907:saved-items-changed', (event) => {
    const authGen = authGeneration;
    if (!isAuthorized(authGen) || !actorUid) return;
    const detail = (event as CustomEvent<{ uid?: string }>).detail;
    if (detail?.uid && detail.uid !== actorUid) return;
    void loadSaved(authGen, false).then(() => {
      if (!isAuthorized(authGen)) return;
      return loadEvents(authGen);
    });
  });

  subscribeToAuthSession((session) => {
    const uid = session.user?.uid ?? null;
    // A different account (or none), even one still starting: drop the previous account's data at once.
    if (actorUid && actorUid !== uid) clearDashboard();
    if (session.status === 'initializing' || session.status === 'idle') return;
    if (!uid || session.status === 'error' || !session.profile) {
      clearDashboard();
      return;
    }
    // Same account: refresh greeting/actions for live role changes without tearing down lists.
    if (actorUid === uid) {
      paintGreeting(session);
      paintActions(session.role);
      return;
    }
    void boot(session);
  });
}
