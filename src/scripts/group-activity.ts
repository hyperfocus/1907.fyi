import type { CalendarOccurrence } from '../lib/calendar';
import { formatDateWithWeekday, formatTime } from '../lib/dates';
import { formatAnnouncementInstant } from '../lib/announcements/visibility';
import type { AnnouncementDoc } from '../lib/announcements/types';
import { announcementDetailHref, listGroupPublicAnnouncementsPage } from '../lib/firebase/announcements';
import { listGroupCalendarEvents } from '../lib/firebase/calendar-events';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { listGroupVolunteerOpportunities, opportunityDetailHref } from '../lib/firebase/volunteer-opportunities';
import { isGroupId } from '../lib/organization/operations/types';
import {
  RELATED_ACTIVITY_LIMITS,
  relatedActivitySummary,
  upcomingEventOccurrences,
} from '../lib/organization/related-activity';
import { seriesSummary } from '../lib/volunteers/series';
import type { VolunteerOpportunityDoc } from '../lib/volunteers/types';
import { capacityLine, groupBySeries, h, opportunityTimes, opportunityWhen, rolesList, statusLabel, todayEastern } from './volunteer-ui';

const linkClass = 'font-bold text-navy-800 underline underline-offset-4 dark:text-sand';
const itemClass = 'rounded-xl border border-line p-3 dark:border-line-dark';

function eventEntry(item: CalendarOccurrence): HTMLElement {
  const entry = h('li', itemClass);
  entry.setAttribute('data-group-event', item.id);
  const title = h('a', linkClass, item.title);
  title.href = item.href;
  entry.appendChild(title);
  const start = formatTime(item.startTime);
  const end = formatTime(item.endTime);
  const when = [formatDateWithWeekday(item.occurrenceDate), start ? (end ? `${start}–${end}` : start) : null, item.location]
    .filter(Boolean)
    .join(' · ');
  entry.appendChild(h('p', 'mt-1 text-sm', when));
  if (item.status === 'cancelled') {
    entry.appendChild(h('p', 'mt-1 text-sm font-bold', `Cancelled. ${item.cancellationNotice ?? ''}`.trim()));
  }
  return entry;
}

function announcementEntry(item: AnnouncementDoc): HTMLElement {
  const entry = h('li', itemClass);
  entry.setAttribute('data-group-announcement', item.id);
  const title = h('a', linkClass, item.title);
  title.href = announcementDetailHref(item.id);
  entry.appendChild(title);
  entry.appendChild(h('p', 'mt-1 text-sm', item.summary));
  entry.appendChild(h('p', 'mt-1 text-sm text-muted dark:text-mist', `Posted ${formatAnnouncementInstant(item.publishAt)}`));
  return entry;
}

function volunteerEntry(item: VolunteerOpportunityDoc): HTMLElement {
  const entry = h('li', itemClass);
  entry.setAttribute('data-group-volunteer', item.id);
  const title = h('a', linkClass, item.title);
  title.href = opportunityDetailHref(item.id);
  entry.appendChild(title);
  entry.appendChild(h('p', 'mt-1 text-sm', `${opportunityWhen(item)} · ${statusLabel(item.status)}`));
  entry.appendChild(h('p', 'mt-1 text-sm', capacityLine(item)));
  const roles = rolesList(item, 'mt-2 grid gap-1 text-sm');
  if (roles) entry.appendChild(roles);
  return entry;
}

/** Upcoming dates of one repeating schedule; each date links to its own sign-up. */
function volunteerSeriesEntry(items: VolunteerOpportunityDoc[]): HTMLElement {
  const first = items[0]!;
  const entry = h('li', itemClass);
  entry.setAttribute('data-group-volunteer-series', first.seriesId ?? '');
  entry.appendChild(h('p', 'font-bold text-navy-900 dark:text-fog', first.title));
  entry.appendChild(h('p', 'mt-1 text-sm', `Repeating shifts · ${seriesSummary(items.map((item) => item.startDate))}`));
  const dates = h('ul', 'mt-2 grid gap-2');
  for (const item of items) {
    const row = h('li', 'text-sm');
    row.setAttribute('data-group-volunteer', item.id);
    const link = h('a', linkClass, formatDateWithWeekday(item.startDate));
    link.href = opportunityDetailHref(item.id);
    row.appendChild(link);
    row.appendChild(document.createTextNode(` · ${opportunityTimes(item)} · ${statusLabel(item.status)}`));
    const roles = rolesList(item, 'mt-1 flex flex-wrap gap-x-4 gap-y-1');
    if (roles) row.appendChild(roles);
    else row.appendChild(h('p', undefined, capacityLine(item)));
    dates.appendChild(row);
  }
  entry.appendChild(dates);
  return entry;
}

/** Shows a list only when it has items. */
function fill(root: HTMLElement, section: string, entries: HTMLElement[]) {
  const wrap = root.querySelector<HTMLElement>(`[${section}]`);
  const list = root.querySelector<HTMLElement>(`[${section}-list]`);
  if (!wrap || !list) return;
  list.replaceChildren(...entries);
  wrap.hidden = entries.length === 0;
}

async function settle<T>(load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch {
    return null;
  }
}

async function fillGroupActivity(root: HTMLElement) {
  const status = root.querySelector<HTMLElement>('[data-group-activity-status]');
  if (!status) return;
  const groupId = root.dataset.groupActivity || new URLSearchParams(location.search).get('id') || '';
  if (!isGroupId(groupId) || !isFirebaseConfigured()) return;

  status.textContent = 'Loading events, announcements and volunteer opportunities…';
  const [events, announcements, volunteers] = await Promise.all([
    settle(() => listGroupCalendarEvents(groupId)),
    settle(() => listGroupPublicAnnouncementsPage(groupId, RELATED_ACTIVITY_LIMITS.announcements)),
    settle(() => listGroupVolunteerOpportunities(groupId, RELATED_ACTIVITY_LIMITS.volunteers)),
  ]);

  const upcoming = events ? upcomingEventOccurrences(events, todayEastern()) : [];
  fill(root, 'data-group-events', upcoming.map(eventEntry));
  fill(root, 'data-group-announcements', (announcements?.items ?? []).map(announcementEntry));
  fill(
    root,
    'data-group-volunteers',
    groupBySeries(volunteers ?? []).map((group) =>
      group.seriesId ? volunteerSeriesEntry(group.items) : volunteerEntry(group.items[0]!),
    ),
  );

  status.textContent = relatedActivitySummary({
    events: events ? upcoming.length : null,
    announcements: announcements ? announcements.items.length : null,
    volunteers: volunteers ? volunteers.length : null,
  });
}

for (const root of document.querySelectorAll<HTMLElement>('[data-group-activity]')) {
  void fillGroupActivity(root);
}
