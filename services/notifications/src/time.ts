/** Normalize Firestore timestamps, Dates, and ISO strings. */
export function toDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (value && typeof value === 'object') {
    const stamp = value as { toDate?: () => Date; seconds?: number; nanoseconds?: number };
    if (typeof stamp.toDate === 'function') {
      const date = stamp.toDate();
      return date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;
    }
    if (typeof stamp.seconds === 'number' && Number.isFinite(stamp.seconds)) {
      const nanos = typeof stamp.nanoseconds === 'number' ? stamp.nanoseconds : 0;
      return new Date(stamp.seconds * 1000 + Math.floor(nanos / 1e6));
    }
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed);
  }
  return null;
}

export function toMillis(value: unknown): number | null {
  const date = toDate(value);
  return date ? date.getTime() : null;
}

/** A Firestore timestamp at full precision. Converting to a Date drops everything below a millisecond. */
export type Instant = { seconds: number; nanoseconds: number };

function wholeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/**
 * Read a Date, an Admin SDK Timestamp, or a stored `{ seconds, nanoseconds }` map
 * without rounding. Strings are not instants, matching Firestore ordering.
 */
export function toInstant(value: unknown): Instant | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) return null;
    const seconds = Math.floor(ms / 1000);
    return { seconds, nanoseconds: (ms - seconds * 1000) * 1_000_000 };
  }
  if (!value || typeof value !== 'object') return null;
  const stamp = value as { seconds?: unknown; nanoseconds?: unknown; _seconds?: unknown; _nanoseconds?: unknown };
  const seconds = wholeNumber(stamp.seconds) ?? wholeNumber(stamp._seconds);
  const nanoseconds = wholeNumber(stamp.nanoseconds) ?? wholeNumber(stamp._nanoseconds) ?? 0;
  if (seconds == null || nanoseconds < 0 || nanoseconds > 999_999_999) return null;
  return { seconds, nanoseconds };
}

export function compareInstants(left: Instant, right: Instant): number {
  return left.seconds !== right.seconds ? left.seconds - right.seconds : left.nanoseconds - right.nanoseconds;
}

export function clampText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= max) return trimmed;
  return trimmed.slice(0, max - 1).trimEnd() + '…';
}
