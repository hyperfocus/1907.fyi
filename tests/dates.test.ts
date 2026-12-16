import { describe, expect, it } from 'vitest';
import { formatDate, formatTime, formatWhen, isUpcoming } from '../src/lib/dates';

describe('dates', () => {
  it('formats a calendar date without shifting the day', () => {
    expect(formatDate('2026-12-16')).toBe('December 16, 2026');
  });

  it('formats a clock time', () => {
    expect(formatTime('19:00')).toMatch(/7:00/);
  });

  it('formats a single-day range', () => {
    expect(formatWhen('2026-12-16', '19:00', '2026-12-16', '20:30')).toContain('December 16, 2026');
  });

  it('treats the event day as upcoming through the end of that local day', () => {
    expect(isUpcoming('2026-12-16', new Date(2026, 11, 16, 23, 0))).toBe(true);
    expect(isUpcoming('2026-12-16', new Date(2026, 11, 17, 0, 30))).toBe(false);
  });
});
