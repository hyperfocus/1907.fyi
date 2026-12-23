import { collection, getDocs, limit, query, type Firestore } from 'firebase/firestore';
import { LEADER_LIMITS, emptyBio, isLeaderSlot, leaderBioFields, portraitUrl, type PublicLeaderRecord } from '../leadership/model';
import { ORGANIZATION_COLLECTIONS as C } from '../organization/operations/types';
import { FIREBASE_USE_EMULATORS, getFirebasePublicConfig } from './config';

/**
 * The published leadership directory, readable signed out. Kept apart from `leadership.ts` so the
 * public page loads neither Cloud Storage nor the administrator code.
 */

export const STORAGE_EMULATOR_ORIGIN = 'http://127.0.0.1:9199';

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** Accepts only well-formed public records; anything else is skipped rather than shown. */
export function toPublicLeader(slot: string, data: Record<string, unknown>): PublicLeaderRecord | null {
  if (!isLeaderSlot(slot) || data.slot !== slot) return null;
  const displayName = text(data.displayName);
  if (!displayName || displayName.length > LEADER_LIMITS.displayName) return null;
  const bio = emptyBio();
  for (const field of leaderBioFields) bio[field] = text(data[field]);
  const path = text(data.portraitPath);
  const alt = text(data.portraitAlt);
  const validPath = path !== null && path.startsWith(`leadershipPortraits/public/${slot}/`) && alt !== null;
  return { slot, displayName, ...bio, portraitPath: validPath ? path : null, portraitAlt: validPath ? alt : null };
}

export async function listPublicLeaders(db: Firestore): Promise<PublicLeaderRecord[]> {
  const snap = await getDocs(query(collection(db, C.publicLeaders), limit(20)));
  return snap.docs
    .map((entry) => toPublicLeader(entry.id, entry.data()))
    .filter((record): record is PublicLeaderRecord => record !== null);
}

/** A tokenless URL for a published portrait; Storage rules allow it only while it is published. */
export function publicPortraitUrl(path: string): string | null {
  const bucket = getFirebasePublicConfig()?.storageBucket;
  if (!bucket) return null;
  return portraitUrl(bucket, path, FIREBASE_USE_EMULATORS ? STORAGE_EMULATOR_ORIGIN : null);
}
