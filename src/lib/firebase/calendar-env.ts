import { assertOperationalMutationsAllowed, operationalMutationsAllowed } from './write-env';

/** @deprecated Prefer operationalMutationsAllowed — kept for calendar call sites. */
export function calendarMutationsAllowed(): boolean {
  return operationalMutationsAllowed();
}

export function assertCalendarMutationsAllowed(): void {
  assertOperationalMutationsAllowed('Calendar');
}
