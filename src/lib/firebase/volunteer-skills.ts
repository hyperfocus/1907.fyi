import type { Firestore } from 'firebase/firestore';
import type { ParticipationStatus } from '../volunteers/skills';
import { getFirestoreDb } from './client';
import {
  volunteerSkillsStore,
  type SaveSkillsRequest,
  type SkillsStatusRequest,
  type SkillsWithdrawal,
  type VolunteerSkillsRecord,
} from './volunteer-skills-store';
import { assertOperationalMutationsAllowed } from './write-env';

export {
  VolunteerSkillsConflictError,
  VolunteerSkillsConsentError,
  VolunteerSkillsSharingConsentError,
  VolunteerSkillsUnconfirmedError,
  armVolunteerSkillsFaultForTests,
  needsFreshConsent,
  profileDiscoverable,
  sharingNeedsRenewal,
  newSkillsAttemptId,
  newSkillsProfileId,
  releaseVolunteerSkillsPauseForTests,
  volunteerSkillsPausedForTests,
  type SkillsWithdrawal,
  type VolunteerSkillsProfile,
  type VolunteerSkillsRecord,
} from './volunteer-skills-store';

/** The browser's registry store, on the site's Firestore. Writes are refused on preview domains. */
function store() {
  const db: Firestore | null = getFirestoreDb();
  if (!db) throw new Error('Firestore is not configured in this build.');
  return volunteerSkillsStore(db);
}

export function getVolunteerSkills(uid: string): Promise<VolunteerSkillsRecord | null> {
  return store().get(uid);
}

export function getVolunteerSkillsStatus(uid: string): Promise<ParticipationStatus | 'none'> {
  return store().status(uid);
}

export async function saveVolunteerSkills(uid: string, request: SaveSkillsRequest): Promise<VolunteerSkillsRecord> {
  assertOperationalMutationsAllowed('Volunteer skills');
  return store().save(uid, request);
}

export async function setVolunteerSkillsStatus(uid: string, request: SkillsStatusRequest): Promise<VolunteerSkillsRecord> {
  assertOperationalMutationsAllowed('Volunteer skills');
  return store().setStatus(uid, request);
}

export async function withdrawVolunteerSkills(uid: string, profileId: string): Promise<SkillsWithdrawal> {
  assertOperationalMutationsAllowed('Volunteer skills');
  return store().withdraw(uid, profileId);
}
