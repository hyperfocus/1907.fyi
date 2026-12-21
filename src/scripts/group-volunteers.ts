import { isFirebaseConfigured } from '../lib/firebase/config';
import { listGroupVolunteerOpportunities, opportunityDetailHref } from '../lib/firebase/volunteer-opportunities';
import { isGroupId } from '../lib/organization/operations/types';
import { capacityLine, h, opportunityWhen, rolesList, statusLabel } from './volunteer-ui';

async function fillGroupVolunteers(root: HTMLElement) {
  const status = root.querySelector('[data-group-volunteers-status]');
  const list = root.querySelector('[data-group-volunteers-list]');
  if (!(status instanceof HTMLElement) || !(list instanceof HTMLElement)) return;
  const groupId = root.dataset.groupVolunteers || new URLSearchParams(location.search).get('id') || '';
  if (!isGroupId(groupId) || !isFirebaseConfigured()) return;

  status.textContent = 'Loading volunteer opportunities…';
  try {
    const items = await listGroupVolunteerOpportunities(groupId);
    list.replaceChildren();
    for (const item of items) {
      const entry = h('li', 'rounded-xl border border-line p-3 dark:border-line-dark');
      entry.setAttribute('data-group-volunteer', item.id);
      const title = h('a', 'font-bold text-navy-800 underline underline-offset-4 dark:text-sand', item.title);
      title.href = opportunityDetailHref(item.id);
      entry.appendChild(title);
      entry.appendChild(h('p', 'mt-1 text-sm', `${opportunityWhen(item)} · ${statusLabel(item.status)}`));
      entry.appendChild(h('p', 'mt-1 text-sm', capacityLine(item)));
      const roles = rolesList(item, 'mt-2 grid gap-1 text-sm');
      if (roles) entry.appendChild(roles);
      list.appendChild(entry);
    }
    status.textContent =
      items.length === 0
        ? 'No open volunteer opportunities from this group right now.'
        : `${items.length} open volunteer ${items.length === 1 ? 'opportunity' : 'opportunities'} from this group.`;
  } catch {
    status.textContent = 'Volunteer opportunities could not load. See all volunteer opportunities instead.';
  }
}

for (const root of document.querySelectorAll<HTMLElement>('[data-group-volunteers]')) {
  void fillGroupVolunteers(root);
}
