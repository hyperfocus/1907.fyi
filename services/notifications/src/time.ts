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

export function clampText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= max) return trimmed;
  return trimmed.slice(0, max - 1).trimEnd() + '…';
}
