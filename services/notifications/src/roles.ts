import type { NotificationDb } from './db.js';

export type ReviewKind = 'calendar' | 'volunteer';

const CALENDAR_ROLES = new Set(['administrator', 'event-publisher']);
const VOLUNTEER_ROLES = new Set(['administrator', 'volunteer-organizer']);

export function roleCanReview(role: unknown, kind: ReviewKind): boolean {
  if (typeof role !== 'string') return false;
  return kind === 'calendar' ? CALENDAR_ROLES.has(role) : VOLUNTEER_ROLES.has(role);
}

export async function loadRole(db: NotificationDb, uid: string): Promise<string | null> {
  const profile = await db.get(`users/${uid}`);
  return typeof profile?.data.role === 'string' ? profile.data.role : null;
}

export async function listReviewers(db: NotificationDb, kind: ReviewKind): Promise<string[]> {
  const roles = kind === 'calendar' ? [...CALENDAR_ROLES] : [...VOLUNTEER_ROLES];
  const uids = new Set<string>();
  for (const role of roles) {
    const rows = await db.query({
      collection: 'users',
      filters: [{ field: 'role', op: '==', value: role }],
      limit: 40,
    });
    for (const row of rows) uids.add(row.id);
  }
  return [...uids];
}
