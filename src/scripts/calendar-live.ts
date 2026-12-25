import {
  filterByCategories,
  groupByMonth,
  sortOccurrences,
  type CalendarOccurrence,
} from '../lib/calendar';
import { formatDateWithWeekday, formatWhen, isUpcoming } from '../lib/dates';
import { federalHolidaysInMonth, type FederalHoliday } from '../lib/events/holidays';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { listPublicCalendarEvents, publicOccurrencesFromEvents } from '../lib/firebase/calendar-events';
import {
  listUpcomingPublicVolunteerOpportunitiesPage,
  publicOccurrencesFromOpportunities,
} from '../lib/firebase/volunteer-opportunities';
import { remainingLabel } from '../lib/coordination';
import { safeSourceHref } from '../lib/events/validate';
import { eventCategories, type EventCategory } from '../lib/schemas';
import { eventCategoryLabels } from '../lib/site';
import { mergeById } from '../lib/volunteers/paging';
import type { VolunteerOpportunityDoc } from '../lib/volunteers/types';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { humanizeError } from '../lib/ui/errors';

function originLabel(origin?: string): string {
  if (origin === 'lodge-official') return 'Official lodge';
  if (origin === 'member-reported') return 'Member-reported';
  if (origin === 'independent') return 'Independent';
  return '';
}

function readStaticOccurrences(root: HTMLElement): CalendarOccurrence[] {
  const node = root.querySelector('[data-static-occurrences]');
  if (!(node instanceof HTMLScriptElement) || !node.textContent) return [];
  try {
    const parsed = JSON.parse(node.textContent) as CalendarOccurrence[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function selectedCategories(root: HTMLElement): EventCategory[] {
  return [...root.querySelectorAll('[data-category-filter]')].flatMap((filter) =>
    filter instanceof HTMLInputElement && filter.checked && eventCategories.includes(filter.value as EventCategory)
      ? [filter.value as EventCategory]
      : [],
  );
}

function appendText(parent: Node, text: string) {
  parent.appendChild(document.createTextNode(text));
}

function buildCard(item: CalendarOccurrence): HTMLElement {
  const article = document.createElement('article');
  article.className = 'rounded-2xl border border-line bg-cream p-4 dark:border-line-dark dark:bg-night-2';

  const meta = document.createElement('p');
  meta.className = 'text-sm font-bold uppercase tracking-wide text-muted dark:text-mist';
  const bits = [eventCategoryLabels[item.category], originLabel(item.origin)].filter(Boolean);
  if (item.official) bits.push('Official');
  if (item.demonstration) bits.push('Demonstration');
  if (item.status === 'cancelled') bits.push('Cancelled');
  appendText(meta, bits.join(' · '));
  article.appendChild(meta);

  const heading = document.createElement('h3');
  heading.className = 'mt-1 font-sans text-xl text-navy-900 dark:text-fog';
  const titleLink = document.createElement('a');
  titleLink.className = 'no-underline';
  titleLink.href = item.href;
  appendText(titleLink, item.title);
  heading.appendChild(titleLink);
  article.appendChild(heading);

  const when = document.createElement('p');
  when.className = 'mt-2';
  appendText(
    when,
    `${formatWhen(item.occurrenceDate, item.startTime, undefined, item.endTime)}${item.startTime ? '' : ' · Time not stated'}`,
  );
  article.appendChild(when);

  if (item.location) {
    const location = document.createElement('p');
    location.className = 'mt-1 text-muted dark:text-mist';
    appendText(location, item.location);
    article.appendChild(location);
  }

  if (item.volunteersRequested != null && item.volunteersRequested > 0) {
    const capacity = document.createElement('p');
    capacity.className = 'mt-1 text-sm';
    capacity.setAttribute('data-capacity', '');
    const confirmed = item.confirmedCount ?? 0;
    appendText(
      capacity,
      `${confirmed} of ${item.volunteersRequested} volunteers confirmed${
        item.demonstration ? ' (demonstration, not a commitment)' : ` · ${remainingLabel(item.volunteersRequested, confirmed)}`
      }`,
    );
    article.appendChild(capacity);
  }

  if (item.status === 'cancelled' && item.cancellationNotice) {
    const notice = document.createElement('p');
    notice.className = 'mt-2 font-bold';
    appendText(notice, item.cancellationNotice);
    article.appendChild(notice);
  }

  const sourceHref = safeSourceHref(item.sourceUrl);
  if (sourceHref) {
    const source = document.createElement('p');
    source.className = 'mt-2 text-sm';
    const link = document.createElement('a');
    link.href = sourceHref;
    link.rel = 'noopener noreferrer';
    appendText(link, 'Source');
    source.appendChild(link);
    article.appendChild(source);
  } else if (item.official && item.sourceTitle) {
    const source = document.createElement('p');
    source.className = 'mt-2 text-sm';
    appendText(source, `Source: ${item.sourceTitle}`);
    article.appendChild(source);
  }

  const details = document.createElement('p');
  details.className = 'mt-2 text-sm';
  const detailsLink = document.createElement('a');
  detailsLink.href = item.href;
  appendText(detailsLink, 'Details and ICS');
  details.appendChild(detailsLink);
  article.appendChild(details);

  return article;
}

function buildMonthDot(item: CalendarOccurrence): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = `month-dot cat-${item.category}`;
  link.href = item.href;
  link.setAttribute('data-calendar-item', '');
  link.setAttribute('data-category', item.category);
  link.setAttribute('data-date', item.occurrenceDate);
  link.setAttribute(
    'aria-label',
    `${eventCategoryLabels[item.category]}: ${item.title}, ${formatWhen(item.occurrenceDate, item.startTime)}`,
  );
  const shape = document.createElement('span');
  shape.className = `cat-shape cat-shape-${item.category}`;
  shape.setAttribute('aria-hidden', 'true');
  link.appendChild(shape);
  return link;
}

function buildHolidayLabel(holiday: FederalHoliday): HTMLParagraphElement {
  const label = document.createElement('p');
  label.className = 'holiday-label';
  label.setAttribute('data-holiday', holiday.date);
  const prefix = document.createElement('span');
  prefix.className = 'sr-only';
  appendText(prefix, 'Federal holiday: ');
  label.appendChild(prefix);
  appendText(label, holiday.label);
  return label;
}

function buildHolidayList(holidays: FederalHoliday[]): HTMLDivElement {
  const host = document.createElement('div');
  host.className = 'holiday-list';
  host.setAttribute('data-month-holidays', '');
  const heading = document.createElement('h3');
  heading.className = 'font-bold';
  appendText(heading, 'Federal holidays (for reference)');
  host.appendChild(heading);
  const list = document.createElement('ul');
  for (const holiday of holidays) {
    const item = document.createElement('li');
    appendText(item, `${formatDateWithWeekday(holiday.date)}: ${holiday.label}`);
    list.appendChild(item);
  }
  host.appendChild(list);
  return host;
}

function renderCombined(root: HTMLElement, items: CalendarOccurrence[]) {
  const allowed = selectedCategories(root);
  const filtered = filterByCategories(sortOccurrences(items), allowed.length ? allowed : [...eventCategories]);
  const months = groupByMonth(filtered);
  const upcoming = filtered.filter((item) => isUpcoming(item.occurrenceDate));

  const monthHost = root.querySelector('[data-view-panel="month"]');
  const agendaList = root.querySelector('[data-view-panel="agenda"] ul');
  const upcomingList = root.querySelector('[data-view-panel="upcoming"] ul');
  const upcomingEmpty = root.querySelector('[data-upcoming-empty]');
  const monthEmpty = root.querySelector('[data-month-empty]');
  const monthLabel = root.querySelector('[data-month-label]');

  if (monthHost) {
    for (const panel of monthHost.querySelectorAll('[data-month-panel]')) panel.remove();
    const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    months.forEach((month, index) => {
      const panel = document.createElement('div');
      panel.className = 'mt-4';
      panel.setAttribute('data-month-panel', '');
      panel.setAttribute('data-month-key', month.key);
      panel.setAttribute('data-label', month.label);
      if (index > 0) panel.hidden = true;

      const sr = document.createElement('h2');
      sr.className = 'sr-only';
      appendText(sr, month.label);
      panel.appendChild(sr);

      const head = document.createElement('div');
      head.className = 'month-grid text-center text-sm font-bold text-muted dark:text-mist';
      head.setAttribute('aria-hidden', 'true');
      for (const day of weekdays) {
        const cell = document.createElement('div');
        cell.className = 'py-2';
        appendText(cell, day);
        head.appendChild(cell);
      }
      panel.appendChild(head);

      const holidays = federalHolidaysInMonth(month.key);
      const grid = document.createElement('div');
      grid.className = 'month-grid';
      grid.setAttribute('role', 'grid');
      grid.setAttribute('aria-label', month.label);
      for (const cell of month.cells) {
        if (!cell) {
          const empty = document.createElement('div');
          empty.setAttribute('aria-hidden', 'true');
          grid.appendChild(empty);
          continue;
        }
        const day = document.createElement('div');
        day.className = 'month-day';
        day.setAttribute('role', 'gridcell');
        day.setAttribute('data-day-cell', cell.iso);
        const number = document.createElement('p');
        number.className = 'text-sm font-bold';
        appendText(number, String(Number(cell.iso.slice(-2))));
        day.appendChild(number);
        for (const holiday of holidays.filter((entry) => entry.date === cell.iso)) {
          day.appendChild(buildHolidayLabel(holiday));
        }
        const itemsHost = document.createElement('div');
        itemsHost.className = 'mt-1 flex flex-wrap gap-1';
        itemsHost.setAttribute('data-day-items', '');
        for (const item of month.items.filter((entry) => entry.occurrenceDate === cell.iso)) {
          itemsHost.appendChild(buildMonthDot(item));
        }
        day.appendChild(itemsHost);
        grid.appendChild(day);
      }
      panel.appendChild(grid);
      if (holidays.length > 0) panel.appendChild(buildHolidayList(holidays));
      monthHost.appendChild(panel);
    });
    // Label text is owned by CalendarBoard month navigation after calendar-rebuilt.
    if (monthLabel instanceof HTMLElement && months.length === 0) {
      monthLabel.textContent = 'No months';
    }
    if (monthEmpty instanceof HTMLElement) {
      monthEmpty.hidden = months.length > 0;
    }
  }

  if (agendaList) {
    agendaList.replaceChildren();
    for (const item of filtered) {
      const li = document.createElement('li');
      li.setAttribute('data-calendar-item', '');
      li.setAttribute('data-category', item.category);
      li.setAttribute('data-date', item.occurrenceDate);
      li.appendChild(buildCard(item));
      agendaList.appendChild(li);
    }
  }

  if (upcomingList) {
    upcomingList.replaceChildren();
    for (const item of upcoming) {
      const li = document.createElement('li');
      li.setAttribute('data-upcoming-item', '');
      li.setAttribute('data-calendar-item', '');
      li.setAttribute('data-category', item.category);
      li.setAttribute('data-date', item.occurrenceDate);
      li.appendChild(buildCard(item));
      upcomingList.appendChild(li);
    }
  }
  if (upcomingEmpty instanceof HTMLElement) {
    upcomingEmpty.hidden = upcoming.length > 0;
  }

  // Refresh month navigation bindings after rebuild.
  root.dispatchEvent(new CustomEvent('calendar-rebuilt'));
}

export async function enhanceCalendarWithLiveEvents(root: HTMLElement) {
  const status = root.querySelector('[data-live-status]');
  const loadMore = root.querySelector('[data-live-volunteers-more]');
  const staticItems = readStaticOccurrences(root);

  let liveEvents: CalendarOccurrence[] = [];
  let volunteerDocs: VolunteerOpportunityDoc[] = [];
  let volunteerCursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let volunteerHasMore = false;
  let volunteerFailure: string | null = null;
  let eventFailure: string | null = null;

  const setLoadMoreVisible = (visible: boolean) => {
    if (!(loadMore instanceof HTMLButtonElement)) return;
    loadMore.hidden = !visible;
    loadMore.disabled = !visible;
    loadMore.textContent = 'Load more volunteer opportunities';
  };

  const paint = () => {
    const liveVolunteers = publicOccurrencesFromOpportunities(volunteerDocs);
    const failures = [eventFailure, volunteerFailure].filter(Boolean) as string[];
    if (status instanceof HTMLElement) {
      if (!isFirebaseConfigured()) {
        status.textContent = 'Posted lodge events are not available on this copy of the site.';
      } else if (failures.length) {
        status.textContent = failures.join(' ');
      } else {
        const total = liveEvents.length + liveVolunteers.length;
        const moreNote = volunteerHasMore ? ' More volunteer opportunities are available — use Load more.' : '';
        const events = `${liveEvents.length} lodge event${liveEvents.length === 1 ? '' : 's'}`;
        const volunteers = `${liveVolunteers.length} volunteer opportunit${liveVolunteers.length === 1 ? 'y' : 'ies'}`;
        status.textContent =
          total === 0
            ? 'No lodge events or volunteer opportunities are posted right now.'
            : `Showing ${events} and ${volunteers}.${moreNote}`;
      }
    }
    setLoadMoreVisible(isFirebaseConfigured() && volunteerHasMore && !volunteerFailure);
    renderCombined(root, sortOccurrences([...staticItems, ...liveEvents, ...liveVolunteers]));
  };

  const loadVolunteerPage = async (append: boolean) => {
    const page = await listUpcomingPublicVolunteerOpportunitiesPage(
      undefined,
      append ? volunteerCursor : null,
    );
    volunteerDocs = append ? mergeById(volunteerDocs, page.items) : page.items;
    volunteerCursor = page.nextCursor;
    volunteerHasMore = Boolean(page.nextCursor);
    volunteerFailure = null;
  };

  const refresh = async () => {
    liveEvents = [];
    volunteerDocs = [];
    volunteerCursor = null;
    volunteerHasMore = false;
    volunteerFailure = null;
    eventFailure = null;

    if (!isFirebaseConfigured()) {
      paint();
      return;
    }

    if (status instanceof HTMLElement) {
      status.textContent = 'Loading published lodge events and volunteer opportunities…';
    }
    setLoadMoreVisible(false);

    const [eventsResult, volunteersResult] = await Promise.allSettled([
      listPublicCalendarEvents(),
      loadVolunteerPage(false),
    ]);
    if (eventsResult.status === 'fulfilled') {
      liveEvents = publicOccurrencesFromEvents(eventsResult.value);
    } else {
      eventFailure =
        eventsResult.reason instanceof Error
          ? eventsResult.reason.message
          : 'Could not load live calendar events.';
    }
    if (volunteersResult.status === 'rejected') {
      volunteerFailure =
        volunteersResult.reason instanceof Error
          ? humanizeError(volunteersResult.reason)
          : 'Could not load live volunteer opportunities.';
    }
    paint();
  };

  if (loadMore instanceof HTMLButtonElement) {
    loadMore.addEventListener('click', () => {
      if (!volunteerHasMore) return;
      loadMore.disabled = true;
      loadMore.textContent = 'Loading…';
      void loadVolunteerPage(true)
        .then(() => paint())
        .catch((error: unknown) => {
          volunteerFailure = `Could not load more volunteer opportunities (${humanizeError(error)}).`;
          paint();
          if (loadMore instanceof HTMLButtonElement) {
            loadMore.disabled = false;
            loadMore.textContent = 'Load more volunteer opportunities';
          }
        });
    });
  }

  await refresh();
  for (const filter of root.querySelectorAll('[data-category-filter]')) {
    filter.addEventListener('change', () => {
      paint();
    });
  }
}
