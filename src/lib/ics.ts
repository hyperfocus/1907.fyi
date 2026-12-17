import type { CalendarOccurrence } from './calendar';

export interface IcsAlarm {
  /** Minutes before the start. Only applied when the occurrence has a known start time. */
  minutesBefore: number;
  description?: string;
}

export interface IcsCalendar {
  name: string;
  description: string;
  /** Optional VALARM entries. Skipped for all-day / unknown-time events. */
  alarms?: IcsAlarm[];
}

function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

function fold(line: string): string {
  if (line.length <= 75) return line;
  const parts = [line.slice(0, 75)];
  let rest = line.slice(75);
  while (rest.length > 0) {
    parts.push(` ${rest.slice(0, 74)}`);
    rest = rest.slice(74);
  }
  return parts.join('\r\n');
}

function stampFor(date: string): string {
  return `${date.replace(/-/g, '')}T120000Z`;
}

function when(date: string, time?: string): { key: string; value: string } {
  const day = date.replace(/-/g, '');
  if (!time) return { key: 'DTSTART;VALUE=DATE', value: day };
  return { key: 'DTSTART;TZID=America/New_York', value: `${day}T${time.replace(':', '')}00` };
}

function endWhen(date: string, time: string): { key: string; value: string } {
  const day = date.replace(/-/g, '');
  return { key: 'DTEND;TZID=America/New_York', value: `${day}T${time.replace(':', '')}00` };
}

function alarmBody(alarm: IcsAlarm): string[] {
  const minutes = Math.max(0, Math.floor(alarm.minutesBefore));
  return [
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeText(alarm.description || '1907.fyi reminder')}`,
    `TRIGGER:-PT${minutes}M`,
    'END:VALARM',
  ];
}

function eventBody(item: CalendarOccurrence, alarms: IcsAlarm[] = []): string {
  const start = when(item.occurrenceDate, item.startTime);
  const description = item.demonstration
    ? `DEMONSTRATION. This is not a lodge event and not a volunteer commitment.\n${item.description}`
    : item.description;
  const lines = [
    'BEGIN:VEVENT',
    `UID:${item.id}-${item.occurrenceDate}@1907.fyi`,
    `DTSTAMP:${stampFor(item.occurrenceDate)}`,
    `${start.key}:${start.value}`,
  ];
  if (item.startTime && item.endTime) {
    const end = endWhen(item.occurrenceDate, item.endTime);
    lines.push(`${end.key}:${end.value}`);
  }
  lines.push(`SUMMARY:${escapeText(item.title)}`);
  lines.push(`DESCRIPTION:${escapeText(description)}`);
  if (item.location) lines.push(`LOCATION:${escapeText(item.location)}`);
  lines.push(`CATEGORIES:${item.category}`);
  lines.push(`STATUS:${item.status === 'cancelled' ? 'CANCELLED' : item.demonstration ? 'TENTATIVE' : 'CONFIRMED'}`);
  lines.push(`URL:https://1907.fyi${item.href}`);
  // Never invent a clock time for all-day or unknown-time events.
  if (item.startTime) {
    for (const alarm of alarms) {
      lines.push(...alarmBody(alarm));
    }
  }
  lines.push('END:VEVENT');
  return lines.map(fold).join('\r\n');
}

export function buildIcs(items: CalendarOccurrence[], meta: IcsCalendar): string {
  const header = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//1907.fyi//Calendar//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeText(meta.name)}`,
    `X-WR-CALDESC:${escapeText(meta.description)}`,
  ];
  const body = items.map((item) => eventBody(item, meta.alarms ?? []));
  return `${[...header, ...body, 'END:VCALENDAR'].join('\r\n')}\r\n`;
}
