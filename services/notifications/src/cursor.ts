import type { DocData, StoredDoc } from './db.js';
import { toInstant, type Instant } from './time.js';

/**
 * Position in an `orderBy(field).orderBy(__name__)` scan.
 *
 * `seconds` and `nanoseconds` are the raw Firestore timestamp of the last row read.
 * They are never rounded through milliseconds, so a page boundary is never revisited
 * or skipped when rows differ below a millisecond. `path` is the full document path,
 * which breaks ties between rows with the same timestamp; an empty path means "after
 * every row at this instant" (see `cursorFrom`). `child` is the full path of
 * the last dependent row read when one source row fans out to more rows than a tick
 * may visit (for example, every bookmark of one calendar event).
 */
export type Cursor = Instant & { path: string; child: string | null };

export const CURSOR_FIELDS = [
  /** High-water mark over `registrations` (collection group) by `updatedAt`. Never resets. */
  'registrationsCursor',
  /** High-water mark over calendar `savedItems` (collection group) by `savedAt`. Never resets. */
  'savedItemsCursor',
  /** High-water mark over volunteer `attendance` (collection group) by `updatedAt`. Never resets. */
  'attendanceCursor',
  /** High-water mark over `calendarEvents` by `updatedAt`, with a bookmark sub-cursor in `child`. */
  'calendarEventsCursor',
  /** High-water mark over `volunteerOpportunities` by `updatedAt`, with a registration sub-cursor in `child`. */
  'volunteerOpportunitiesCursor',
  /** High-water mark over `notificationPreferences` (collection group) by `updatedAt`, with a sub-cursor in `child`. */
  'preferencesCursor',
  /** Slow consistency sweep over `registrations`. Wraps to the start after a short page. */
  'registrationsRepairCursor',
  /** Slow consistency sweep over calendar `savedItems`. Wraps to the start after a short page. */
  'savedItemsRepairCursor',
  /** Pinned announcements by `publishAt`. Wraps after a short page because the pinned set is small. */
  'announcementEnqueueCursor',
] as const;

export type CursorField = (typeof CURSOR_FIELDS)[number];
export type Cursors = Record<CursorField, Cursor | null>;

function idOf(path: string): string {
  return path.split('/').pop() ?? path;
}

/**
 * Pre-release cursors were `${millis}|${name}`. They are read as a lower bound,
 * which can revisit rows in that millisecond but never skips one.
 */
function legacyCursor(value: string): Cursor | null {
  const splitAt = value.indexOf('|');
  if (splitAt <= 0) return null;
  const ms = Number(value.slice(0, splitAt));
  const path = value.slice(splitAt + 1);
  if (!Number.isFinite(ms) || !path) return null;
  const instant = toInstant(new Date(ms));
  return instant ? { ...instant, path, child: null } : null;
}

export function parseCursor(value: unknown): Cursor | null {
  if (typeof value === 'string') return legacyCursor(value);
  if (!value || typeof value !== 'object') return null;
  const raw = value as DocData;
  const instant = toInstant(raw);
  const path = typeof raw.path === 'string' ? raw.path : null;
  if (!instant || path == null) return null;
  const child = typeof raw.child === 'string' && raw.child ? raw.child : null;
  return { seconds: instant.seconds, nanoseconds: instant.nanoseconds, path, child };
}

export function readCursors(data: DocData | null | undefined): Cursors {
  const out = {} as Cursors;
  for (const field of CURSOR_FIELDS) out[field] = parseCursor(data?.[field]);
  return out;
}

export function sameCursor(left: Cursor | null, right: Cursor | null): boolean {
  if (!left || !right) return left === right;
  return (
    left.seconds === right.seconds &&
    left.nanoseconds === right.nanoseconds &&
    left.path === right.path &&
    left.child === right.child
  );
}

/** Cursor after `row`, read from the row's own timestamp so precision is preserved. */
export function cursorAt(row: StoredDoc, field: string): Cursor | null {
  const instant = toInstant(row.data[field]);
  return instant ? { ...instant, path: row.path, child: null } : null;
}

/**
 * A cursor that starts after every row at `now`. Change watermarks begin here on
 * their first tick; existing rows are covered by the registration and bookmark scans.
 */
export function cursorFrom(now: Date): Cursor {
  const instant = toInstant(now) ?? { seconds: 0, nanoseconds: 0 };
  return { ...instant, path: '', child: null };
}

/**
 * `startAfter` values for a cursor. The instant stays a `{ seconds, nanoseconds }` map,
 * which the Admin adapter turns back into a Firestore Timestamp. A collection group
 * orders `__name__` by full path; a single collection orders by document id. An empty
 * path bounds on the instant alone.
 */
export function cursorBound(cursor: Cursor, group: boolean): [Instant] | [Instant, string] {
  const instant = { seconds: cursor.seconds, nanoseconds: cursor.nanoseconds };
  if (!cursor.path) return [instant];
  return [instant, group ? cursor.path : idOf(cursor.path)];
}
