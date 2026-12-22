import { formatDateWithWeekday } from '../lib/dates';
import { reportingAssistance, type ReportingAssistance } from '../lib/volunteers/hours-reporting';
import type { VolunteerOpportunityDoc } from '../lib/volunteers/types';
import { h } from './volunteer-ui';

/**
 * The compact "Report volunteer hours" panel on an attended past commitment. It prepares text and opens
 * Moose International's own page; it stores nothing and never says anything was submitted.
 */

async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function row(list: HTMLElement, term: string, value: string, key: string) {
  const dt = h('dt', 'font-bold', term);
  const dd = h('dd', 'mb-1', value);
  dd.setAttribute('data-report-field', key);
  list.append(dt, dd);
}

export function buildHoursReport(input: {
  opportunity: VolunteerOpportunityDoc;
  role: string | null;
  sponsor: string | null;
  open: boolean;
}): HTMLDetailsElement {
  const assistance: ReportingAssistance = reportingAssistance({
    opportunity: input.opportunity,
    date: formatDateWithWeekday(input.opportunity.startDate),
    role: input.role,
    sponsor: input.sponsor,
  });
  const details = document.createElement('details');
  details.className = 'mt-3 rounded-xl border border-line p-3 dark:border-line-dark';
  details.setAttribute('data-mine-report', input.opportunity.id);
  details.open = input.open;
  details.appendChild(h('summary', 'cursor-pointer font-bold', 'Report volunteer hours'));

  const body = h('div', 'mt-3 grid gap-3 text-sm');
  body.appendChild(
    h(
      'p',
      undefined,
      'Moose International keeps your volunteer hours. Enter the time you actually worked there; this website does not record or submit hours.',
    ),
  );

  const list = h('dl', 'grid grid-cols-[auto_1fr] gap-x-3');
  row(list, 'Lodge', assistance.lodge, 'lodge');
  row(list, 'Date', assistance.date, 'date');
  row(list, 'Activity', assistance.activity, 'activity');
  if (assistance.role) row(list, 'Role', assistance.role, 'role');
  if (assistance.sponsor) row(list, 'Sponsoring group', assistance.sponsor, 'sponsor');
  body.appendChild(list);

  const suggestion = h('p', undefined);
  suggestion.setAttribute('data-report-suggestion', assistance.suggestion?.key ?? 'none');
  if (assistance.suggestion) {
    suggestion.append(
      h('strong', undefined, 'Suggested activity type: '),
      document.createTextNode(
        `${assistance.suggestion.label}. ${assistance.suggestion.why} This is only a suggestion; check the reporting instructions if you are unsure.`,
      ),
    );
  } else {
    suggestion.textContent =
      'No activity type is suggested for this one. The reporting instructions explain the choices and the activities they do not address.';
  }
  body.appendChild(suggestion);

  const label = h('label', 'field');
  label.appendChild(h('span', 'field-label', 'Suggested activity description (change it in Moose International if you like)'));
  const text = document.createElement('textarea');
  text.className = 'field-control';
  text.rows = 3;
  text.readOnly = true;
  text.value = assistance.description;
  text.setAttribute('data-report-description', '');
  label.appendChild(text);
  body.appendChild(label);

  const status = h('p', 'font-bold');
  status.setAttribute('role', 'status');
  status.setAttribute('data-report-status', '');

  const selectForManualCopy = () => {
    text.focus();
    text.select();
  };

  const actions = h('div', 'flex flex-wrap gap-2');
  const both = h('button', 'btn btn-primary min-h-11', 'Copy description and open Moose International');
  both.type = 'button';
  both.setAttribute('data-report-copy-open', '');
  both.addEventListener('click', () => {
    // Both start inside the click so neither loses the browser's user-activation permission.
    const copying = copyText(assistance.description);
    const opened = window.open(assistance.portalUrl, '_blank');
    if (opened) opened.opener = null;
    void copying.then((copied) => {
      const parts = [
        copied ? 'Description copied.' : 'The description could not be copied; it is selected so you can copy it yourself.',
        opened
          ? 'Moose International opened in a new tab.'
          : 'Moose International did not open (a pop-up blocker may have stopped it); use Open Moose International.',
      ];
      status.textContent = parts.join(' ');
      if (!copied) selectForManualCopy();
    });
  });

  const copy = h('button', 'btn btn-secondary min-h-11', 'Copy activity description');
  copy.type = 'button';
  copy.setAttribute('data-report-copy', '');
  copy.addEventListener('click', () => {
    void copyText(assistance.description).then((copied) => {
      status.textContent = copied
        ? 'Description copied.'
        : 'The description could not be copied; it is selected so you can copy it yourself.';
      if (!copied) selectForManualCopy();
    });
  });

  const open = h('a', 'btn btn-secondary min-h-11', 'Open Moose International');
  open.href = assistance.portalUrl;
  open.target = '_blank';
  open.rel = 'noopener noreferrer';
  open.setAttribute('data-report-open', '');

  const guide = h('a', 'btn btn-secondary min-h-11', 'View reporting instructions');
  guide.href = assistance.guideHref;
  guide.setAttribute('data-report-guide', '');

  actions.append(both, copy, open, guide);
  body.append(actions, status);
  body.appendChild(
    h(
      'p',
      'text-muted dark:text-mist',
      'Copying or opening Moose International does not report anything. Your hours are recorded only when you complete the entry there.',
    ),
  );
  details.appendChild(body);
  return details;
}
