const monthFormat = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
});

const timeFormat = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
});

export function formatDate(isoDate: string): string {
  const [year, month, day] = isoDate.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return isoDate;
  return monthFormat.format(new Date(year, month - 1, day));
}

const weekdayFormat = new Intl.DateTimeFormat('en-US', { weekday: 'long' });

/** Weekday name of an ISO calendar date, for example “Friday”. */
export function weekdayName(isoDate: string): string {
  const [year, month, day] = isoDate.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return '';
  return weekdayFormat.format(new Date(year, month - 1, day));
}

/** “Friday, March 5, 2027”. */
export function formatDateWithWeekday(isoDate: string): string {
  const weekday = weekdayName(isoDate);
  return weekday ? `${weekday}, ${formatDate(isoDate)}` : formatDate(isoDate);
}

export function formatTime(clock: string | undefined): string | null {
  if (!clock) return null;
  const [hour, minute] = clock.split(':').map(Number);
  if (Number.isNaN(hour) || Number.isNaN(minute)) return null;
  return timeFormat.format(new Date(2000, 0, 1, hour, minute));
}

export function formatWhen(startDate: string, startTime?: string, endDate?: string, endTime?: string): string {
  const start = formatDate(startDate);
  const startClock = formatTime(startTime);
  const sameDay = !endDate || endDate === startDate;
  if (sameDay) {
    const endClock = formatTime(endTime);
    if (startClock && endClock) return `${start}, ${startClock}–${endClock}`;
    if (startClock) return `${start}, ${startClock}`;
    return start;
  }
  const end = formatDate(endDate!);
  return `${start}${startClock ? `, ${startClock}` : ''} – ${end}${formatTime(endTime) ? `, ${formatTime(endTime)}` : ''}`;
}

export function isUpcoming(startDate: string, today = new Date()): boolean {
  const [year, month, day] = startDate.split('-').map(Number);
  const eventDay = new Date(year, month - 1, day);
  const current = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return eventDay >= current;
}

export function toIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + days);
  return toIsoDate(date);
}

export function addMonths(isoDate: string, months: number): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  const target = new Date(year, month - 1 + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, lastDay));
  return toIsoDate(target);
}

export function formatMonth(yearMonth: string): string {
  const [year, month] = yearMonth.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(new Date(year, month - 1, 1));
}
