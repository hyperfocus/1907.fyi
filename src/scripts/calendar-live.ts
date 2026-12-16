import { sortOccurrences, type CalendarOccurrence } from '../lib/calendar';
import { formatWhen, isUpcoming } from '../lib/dates';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { listPublicCalendarEvents, publicOccurrencesFromEvents } from '../lib/firebase/calendar-events';
import { eventCategoryLabels } from '../lib/site';

function originLabel(origin?: string): string {
  if (origin === 'lodge-official') return 'Official lodge';
  if (origin === 'member-reported') return 'Member-reported';
  if (origin === 'independent') return 'Independent';
  return '';
}

function cardHtml(item: CalendarOccurrence): string {
  const when = formatWhen(item.occurrenceDate, item.startTime, undefined, item.endTime);
  const timeNote = item.startTime ? '' : ' · Time not stated';
  const origin = originLabel(item.origin);
  const cancelled = item.status === 'cancelled';
  return `<article class="rounded-2xl border border-line bg-cream p-4 dark:border-line-dark dark:bg-night-2">
    <p class="text-sm font-bold uppercase tracking-wide text-muted dark:text-mist">${eventCategoryLabels[item.category]}${origin ? ` · ${origin}` : ''}${item.official ? ' · Official' : ''}${cancelled ? ' · Cancelled' : ''}</p>
    <h3 class="mt-1 font-sans text-xl text-navy-900 dark:text-fog"><a class="no-underline" href="${item.href}">${escapeHtml(item.title)}</a></h3>
    <p class="mt-2">${when}${timeNote}</p>
    ${item.location ? `<p class="mt-1 text-muted dark:text-mist">${escapeHtml(item.location)}</p>` : ''}
    ${cancelled && item.cancellationNotice ? `<p class="mt-2 font-bold">${escapeHtml(item.cancellationNotice)}</p>` : ''}
    ${item.sourceUrl ? `<p class="mt-2 text-sm"><a href="${escapeAttr(item.sourceUrl)}">Source</a></p>` : ''}
    <p class="mt-2 text-sm"><a href="${escapeAttr(item.href)}">Details and ICS</a></p>
  </article>`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/'/g, '&#39;');
}

function selectedCategories(root: HTMLElement): Set<string> {
  return new Set(
    [...root.querySelectorAll('[data-category-filter]')].flatMap((filter) =>
      filter instanceof HTMLInputElement && filter.checked ? [filter.value] : [],
    ),
  );
}

function applyCategoryVisibility(root: HTMLElement) {
  const allowed = selectedCategories(root);
  for (const item of root.querySelectorAll('[data-calendar-item]')) {
    const category = item.getAttribute('data-category');
    const past = item.hasAttribute('data-upcoming-item') && item.hasAttribute('data-past');
    const categoryOff = category ? !allowed.has(category) : false;
    item.toggleAttribute('hidden', past || categoryOff);
  }
}

export async function enhanceCalendarWithLiveEvents(root: HTMLElement) {
  const status = root.querySelector('[data-live-status]');
  if (!isFirebaseConfigured()) {
    if (status instanceof HTMLElement) {
      status.textContent = 'Live lodge events load when Firebase is configured for this build.';
    }
    return;
  }

  try {
    if (status instanceof HTMLElement) status.textContent = 'Loading published lodge events…';
    const events = await listPublicCalendarEvents();
    const live = sortOccurrences(publicOccurrencesFromEvents(events));

    const agenda = root.querySelector('[data-view-panel="agenda"] ul');
    const upcoming = root.querySelector('[data-view-panel="upcoming"] ul');

    for (const item of live) {
      if (agenda) {
        const li = document.createElement('li');
        li.setAttribute('data-calendar-item', '');
        li.setAttribute('data-category', item.category);
        li.setAttribute('data-date', item.occurrenceDate);
        li.setAttribute('data-live-item', '');
        li.innerHTML = cardHtml(item);
        agenda.appendChild(li);
      }
      if (upcoming && isUpcoming(item.occurrenceDate)) {
        const li = document.createElement('li');
        li.setAttribute('data-upcoming-item', '');
        li.setAttribute('data-calendar-item', '');
        li.setAttribute('data-category', item.category);
        li.setAttribute('data-date', item.occurrenceDate);
        li.setAttribute('data-live-item', '');
        li.innerHTML = cardHtml(item);
        upcoming.appendChild(li);
      }
      const day = root.querySelector(`[data-month-panel] .month-day [data-day="${item.occurrenceDate}"]`);
      // Prefer cells marked with data-day on the day container
      const cell = root.querySelector(`[data-month-panel] [data-day-cell="${item.occurrenceDate}"]`);
      const host = cell ?? day;
      if (host) {
        const wrap = host.querySelector('[data-day-items]') ?? host;
        const link = document.createElement('a');
        link.className = `month-dot cat-${item.category}`;
        link.href = item.href;
        link.setAttribute('data-calendar-item', '');
        link.setAttribute('data-category', item.category);
        link.setAttribute('data-date', item.occurrenceDate);
        link.setAttribute('data-live-item', '');
        link.setAttribute('aria-label', `${eventCategoryLabels[item.category]}: ${item.title}`);
        link.innerHTML = `<span class="cat-shape cat-shape-${item.category}" aria-hidden="true"></span>`;
        wrap.appendChild(link);
      }
    }

    applyCategoryVisibility(root);

    if (status instanceof HTMLElement) {
      status.textContent =
        live.length === 0
          ? 'No published Firestore events yet. Demonstration Markdown listings still appear when present.'
          : `Loaded ${live.length} live occurrence${live.length === 1 ? '' : 's'} from Firestore. Drafts stay private.`;
    }
  } catch (error) {
    if (status instanceof HTMLElement) {
      status.textContent = error instanceof Error ? error.message : 'Could not load live calendar events.';
    }
  }
}
