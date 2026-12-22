import { formatTime, formatWhen, weekdayName } from '../lib/dates';
import { remainingLabel } from '../lib/coordination';
import { volunteerKindLabels, volunteerStatusLabels } from '../lib/site';
import {
  isOpportunityOver,
  opportunityLastDate,
  todayEastern,
} from '../lib/volunteers/schedule';
import {
  hasNamedRoles,
  opportunityRoles,
  registrationRoleId,
  roleNameFor,
  staffingSummary,
  type RoleCountsSource,
  type VolunteerOpportunityDoc,
  type VolunteerRegistrationDoc,
  type VolunteerRoleView,
} from '../lib/volunteers/types';

export { isOpportunityOver, opportunityLastDate, todayEastern };

/** The role a member signed up for, named only when the opportunity has named roles. */
export function commitmentRoleName(
  opportunity: RoleCountsSource,
  registration: Pick<VolunteerRegistrationDoc, 'roleId'>,
): string | null {
  if (!hasNamedRoles(opportunity)) return null;
  return roleNameFor(opportunity, registrationRoleId(registration));
}

/** Plain-language availability for one role, e.g. “2 of 3 places left” or “Full”. */
export function roleAvailability(role: VolunteerRoleView): string {
  if (role.full) return 'Full';
  return `${role.remaining} of ${role.capacity} ${role.capacity === 1 ? 'place' : 'places'} left`;
}

/**
 * Public list of roles with availability. Counts only; never names. Returns null for the general
 * role, where the overall capacity line already says everything.
 */
export function rolesList(opportunity: RoleCountsSource, className = 'grid gap-1 text-sm'): HTMLUListElement | null {
  if (!hasNamedRoles(opportunity)) return null;
  const roles = opportunityRoles(opportunity);
  const list = h('ul', className);
  list.setAttribute('data-role-list', '');
  for (const role of roles) {
    const item = h('li', 'flex flex-wrap items-baseline justify-between gap-x-3');
    item.setAttribute('data-role', role.id);
    item.setAttribute('data-role-remaining', String(role.remaining));
    item.appendChild(h('span', 'font-bold', role.name));
    item.appendChild(
      h('span', role.full ? 'text-muted dark:text-mist' : 'text-navy-800 dark:text-sand', roleAvailability(role)),
    );
    list.appendChild(item);
  }
  return list;
}

/**
 * Organizer staffing summary: totals and per-role status. Counts only; identities stay in the
 * private roster.
 */
export function staffingBlock(opportunity: RoleCountsSource): HTMLElement {
  const summary = staffingSummary(opportunity);
  const box = h('div', 'grid gap-3');
  box.setAttribute('data-staffing', '');
  box.setAttribute('data-staffing-needed', String(summary.needed));
  box.setAttribute('data-staffing-confirmed', String(summary.confirmed));
  box.setAttribute('data-staffing-remaining', String(summary.remaining));
  box.appendChild(
    h(
      'p',
      'font-bold',
      summary.remaining === 0
        ? `Fully staffed: ${summary.confirmed} of ${summary.needed} confirmed.`
        : `${summary.confirmed} of ${summary.needed} confirmed. ${summary.remaining} still needed.`,
    ),
  );
  const table = h('table', 'w-full border-collapse text-left text-sm');
  table.appendChild(h('caption', 'sr-only', 'Staffing by role'));
  const head = h('thead');
  const headRow = h('tr', 'border-b border-line dark:border-line-dark');
  for (const label of ['Role', 'Needed', 'Confirmed', 'Still needed']) {
    const th = h('th', 'py-2 pr-3', label);
    th.scope = 'col';
    headRow.appendChild(th);
  }
  head.appendChild(headRow);
  table.appendChild(head);
  const body = h('tbody');
  for (const role of summary.roles) {
    const row = h('tr', 'border-b border-line dark:border-line-dark');
    row.setAttribute('data-staffing-role', role.id);
    row.setAttribute('data-role-state', role.full ? 'full' : 'understaffed');
    const name = h('th', 'py-2 pr-3 font-bold', role.name);
    name.scope = 'row';
    row.appendChild(name);
    row.appendChild(h('td', 'py-2 pr-3', String(role.capacity)));
    row.appendChild(h('td', 'py-2 pr-3', String(role.confirmed)));
    row.appendChild(
      h(
        'td',
        role.full ? 'py-2 pr-3 text-muted dark:text-mist' : 'py-2 pr-3 font-bold text-red-800 dark:text-red-200',
        role.full ? 'Fully staffed' : `${role.remaining} more`,
      ),
    );
    body.appendChild(row);
  }
  table.appendChild(body);
  const scroll = h('div', 'overflow-x-auto');
  scroll.appendChild(table);
  box.appendChild(scroll);
  return box;
}

/** Tiny DOM helper. All text goes through textContent, never innerHTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

export function setHidden(node: Element | null, hidden: boolean): void {
  if (node instanceof HTMLElement) node.hidden = hidden;
}

/** “Friday, March 5, 2027, 4:00 PM–8:00 PM”, with the weekday so dates in a series are easy to tell apart. */
export function opportunityWhen(opportunity: VolunteerOpportunityDoc): string {
  const when = formatWhen(
    opportunity.startDate,
    opportunity.timeKnown ? (opportunity.startTime ?? undefined) : undefined,
    opportunity.endDate ?? undefined,
    opportunity.timeKnown ? (opportunity.endTime ?? undefined) : undefined,
  );
  const weekday = weekdayName(opportunity.startDate);
  const dated = weekday ? `${weekday}, ${when}` : when;
  return opportunity.timeKnown && opportunity.startTime ? dated : `${dated} · Time not stated`;
}

/** Times only, for a date listed under its series: “4:00 PM–8:00 PM” or “Time not stated”. */
export function opportunityTimes(opportunity: Pick<VolunteerOpportunityDoc, 'timeKnown' | 'startTime' | 'endTime'>): string {
  const start = opportunity.timeKnown ? formatTime(opportunity.startTime ?? undefined) : null;
  if (!start) return 'Time not stated';
  const end = formatTime(opportunity.endTime ?? undefined);
  return end ? `${start}–${end}` : start;
}

export type StaffingState = 'cancelled' | 'full' | 'partial' | 'empty';

export const staffingStateLabels: Record<StaffingState, string> = {
  cancelled: 'Cancelled',
  full: 'Fully staffed',
  partial: 'Needs volunteers',
  empty: 'No volunteers yet',
};

export function staffingState(opportunity: Pick<VolunteerOpportunityDoc, 'status' | 'confirmedCount' | 'volunteersRequested'>): StaffingState {
  if (opportunity.status === 'cancelled') return 'cancelled';
  if (opportunity.confirmedCount >= opportunity.volunteersRequested) return 'full';
  return opportunity.confirmedCount === 0 ? 'empty' : 'partial';
}

export interface OpportunityGroup {
  /** The series id, or the opportunity id for a one-time opportunity. */
  key: string;
  seriesId: string | null;
  /** Earliest first. */
  items: VolunteerOpportunityDoc[];
}

/**
 * Groups dates of the same repeating schedule, keeping the order in which each group first
 * appears. Every date stays in the list; nothing is dropped because another date is full or
 * cancelled.
 */
export function groupBySeries(items: readonly VolunteerOpportunityDoc[]): OpportunityGroup[] {
  const groups = new Map<string, OpportunityGroup>();
  for (const item of items) {
    const key = item.seriesId ?? item.id;
    const group = groups.get(key) ?? { key, seriesId: item.seriesId ?? null, items: [] };
    if (!group.items.some((existing) => existing.id === item.id)) group.items.push(item);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.items.sort((a, b) => a.startDate.localeCompare(b.startDate));
  return [...groups.values()];
}

export function kindLabel(kind: string): string {
  return (volunteerKindLabels as Record<string, string>)[kind] ?? kind;
}

export function statusLabel(status: string): string {
  return (volunteerStatusLabels as Record<string, string>)[status] ?? status;
}

export function capacityLine(opportunity: Pick<VolunteerOpportunityDoc, 'volunteersRequested' | 'confirmedCount'>): string {
  return `${opportunity.confirmedCount} of ${opportunity.volunteersRequested} confirmed · ${remainingLabel(
    opportunity.volunteersRequested,
    opportunity.confirmedCount,
  )}`;
}

/** Firestore Timestamp, Date, ISO string, or serverTimestamp sentinel → epoch millis (0 when unknown). */
export function timestampMillis(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'object') {
    const stamp = value as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
    if (typeof stamp.toMillis === 'function') return stamp.toMillis();
    if (typeof stamp.seconds === 'number') return stamp.seconds * 1000 + Math.floor((stamp.nanoseconds ?? 0) / 1e6);
    if (value instanceof Date) return value.getTime();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

/** Where to send people back after Google sign-in. Same-origin paths only. */
const RETURN_KEY = '1907:volunteer-return';

export function rememberReturnPath(): void {
  try {
    sessionStorage.setItem(RETURN_KEY, `${location.pathname}${location.search}`);
  } catch {
    // Private browsing may block storage; sign-in still works and the popup keeps this page open.
  }
}

export function consumeReturnPath(): string | null {
  try {
    const value = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    if (value && value.startsWith('/') && !value.startsWith('//')) return value;
  } catch {
    // Ignore storage failures.
  }
  return null;
}
