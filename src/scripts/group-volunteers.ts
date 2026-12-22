import { formatDateWithWeekday } from '../lib/dates';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { listGroupVolunteerOpportunities, opportunityDetailHref } from '../lib/firebase/volunteer-opportunities';
import { isGroupId } from '../lib/organization/operations/types';
import { seriesSummary } from '../lib/volunteers/series';
import type { VolunteerOpportunityDoc } from '../lib/volunteers/types';
import { capacityLine, groupBySeries, h, opportunityTimes, opportunityWhen, rolesList, statusLabel } from './volunteer-ui';

const PAGE_SIZE = 20;

function singleEntry(item: VolunteerOpportunityDoc): HTMLElement {
  const entry = h('li', 'rounded-xl border border-line p-3 dark:border-line-dark');
  entry.setAttribute('data-group-volunteer', item.id);
  const title = h('a', 'font-bold text-navy-800 underline underline-offset-4 dark:text-sand', item.title);
  title.href = opportunityDetailHref(item.id);
  entry.appendChild(title);
  entry.appendChild(h('p', 'mt-1 text-sm', `${opportunityWhen(item)} · ${statusLabel(item.status)}`));
  entry.appendChild(h('p', 'mt-1 text-sm', capacityLine(item)));
  const roles = rolesList(item, 'mt-2 grid gap-1 text-sm');
  if (roles) entry.appendChild(roles);
  return entry;
}

/** Upcoming dates of one repeating schedule; each date links to its own sign-up. */
function seriesEntry(items: VolunteerOpportunityDoc[]): HTMLElement {
  const first = items[0]!;
  const entry = h('li', 'rounded-xl border border-line p-3 dark:border-line-dark');
  entry.setAttribute('data-group-volunteer-series', first.seriesId ?? '');
  entry.appendChild(h('p', 'font-bold text-navy-900 dark:text-fog', first.title));
  entry.appendChild(h('p', 'mt-1 text-sm', `Repeating shifts · ${seriesSummary(items.map((item) => item.startDate))}`));
  const dates = h('ul', 'mt-2 grid gap-2');
  for (const item of items) {
    const row = h('li', 'text-sm');
    row.setAttribute('data-group-volunteer', item.id);
    const link = h('a', 'font-bold text-navy-800 underline underline-offset-4 dark:text-sand', formatDateWithWeekday(item.startDate));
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

async function fillGroupVolunteers(root: HTMLElement) {
  const status = root.querySelector('[data-group-volunteers-status]');
  const list = root.querySelector('[data-group-volunteers-list]');
  if (!(status instanceof HTMLElement) || !(list instanceof HTMLElement)) return;
  const groupId = root.dataset.groupVolunteers || new URLSearchParams(location.search).get('id') || '';
  if (!isGroupId(groupId) || !isFirebaseConfigured()) return;

  status.textContent = 'Loading volunteer opportunities…';
  try {
    const items = await listGroupVolunteerOpportunities(groupId, PAGE_SIZE);
    list.replaceChildren(
      ...groupBySeries(items).map((group) => (group.seriesId ? seriesEntry(group.items) : singleEntry(group.items[0]!))),
    );
    const count = `${items.length} open volunteer ${items.length === 1 ? 'date' : 'dates'} from this group`;
    status.textContent =
      items.length === 0
        ? 'No open volunteer opportunities from this group right now.'
        : items.length >= PAGE_SIZE
          ? `Showing the next ${count}. More may be listed on the volunteer board.`
          : `${count}.`;
  } catch {
    status.textContent = 'Volunteer opportunities could not load. See all volunteer opportunities instead.';
  }
}

for (const root of document.querySelectorAll<HTMLElement>('[data-group-volunteers]')) {
  void fillGroupVolunteers(root);
}
