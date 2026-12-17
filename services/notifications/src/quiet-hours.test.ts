import { describe, expect, it } from 'vitest';
import { isInsideQuietHours, nextQuietHoursEnd } from './shared/quiet-hours.js';
import { DEFAULT_TIMEZONE } from './shared/types.js';

const overnight = { enabled: true, startMinute: 21 * 60, endMinute: 7 * 60 };

describe('quiet hours', () => {
  it('defers overnight America/New_York quiet hours to 7:00 Eastern', () => {
    const now = new Date('2026-12-17T03:30:00.000Z');
    expect(isInsideQuietHours(overnight, now, DEFAULT_TIMEZONE)).toBe(true);
    const end = nextQuietHoursEnd(overnight, now, DEFAULT_TIMEZONE);
    expect(end.toISOString()).toBe('2026-12-17T12:00:00.000Z');
  });

  it('leaves an instant outside the window unchanged', () => {
    const now = new Date('2026-06-15T15:00:00.000Z');
    expect(isInsideQuietHours(overnight, now, DEFAULT_TIMEZONE)).toBe(false);
    expect(nextQuietHoursEnd(overnight, now, DEFAULT_TIMEZONE).toISOString()).toBe(now.toISOString());
  });

  it('does not defer when quiet hours are off', () => {
    const now = new Date('2026-12-17T03:30:00.000Z');
    expect(isInsideQuietHours({ ...overnight, enabled: false }, now, DEFAULT_TIMEZONE)).toBe(false);
  });
});
