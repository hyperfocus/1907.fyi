import type { VolunteerOpportunityRecord } from './types';

/** Today in America/New_York as YYYY-MM-DD. */
export function todayEastern(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function nowEasternClock(now = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
}

export function opportunityLastDate(
  opportunity: Pick<VolunteerOpportunityRecord, 'startDate' | 'endDate'>,
): string {
  return opportunity.endDate || opportunity.startDate;
}

/** True when the opportunity’s last date (and end time, when known) has passed in America/New_York. */
export function isOpportunityOver(
  opportunity: Pick<VolunteerOpportunityRecord, 'startDate' | 'endDate' | 'timeKnown' | 'endTime'>,
  today = todayEastern(),
  now = new Date(),
): boolean {
  const last = opportunityLastDate(opportunity);
  if (last < today) return true;
  if (last > today) return false;
  if (opportunity.timeKnown && opportunity.endTime) {
    return opportunity.endTime < nowEasternClock(now);
  }
  return false;
}
