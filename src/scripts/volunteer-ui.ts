import { formatWhen } from '../lib/dates';
import { remainingLabel } from '../lib/coordination';
import { volunteerKindLabels, volunteerStatusLabels } from '../lib/site';
import {
  isOpportunityOver,
  opportunityLastDate,
  todayEastern,
} from '../lib/volunteers/schedule';
import type { VolunteerOpportunityDoc } from '../lib/volunteers/types';

export { isOpportunityOver, opportunityLastDate, todayEastern };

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

export function opportunityWhen(opportunity: VolunteerOpportunityDoc): string {
  const when = formatWhen(
    opportunity.startDate,
    opportunity.timeKnown ? (opportunity.startTime ?? undefined) : undefined,
    opportunity.endDate ?? undefined,
    opportunity.timeKnown ? (opportunity.endTime ?? undefined) : undefined,
  );
  return opportunity.timeKnown && opportunity.startTime ? when : `${when} · Time not stated`;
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
