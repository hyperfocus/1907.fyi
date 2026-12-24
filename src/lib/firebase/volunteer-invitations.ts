import type { Firestore } from 'firebase/firestore';
import type { DiscoveryFilters, DiscoveryRow, VolunteerInvitationDoc } from '../volunteers/invitations';
import { getFirestoreDb } from './client';
import {
  volunteerInvitationsStore,
  type DiscoveryCursor,
  type FinderOpportunity,
  type RegistrySearchScope,
  type InviteOutcome,
} from './volunteer-invitations-store';
import { assertOperationalMutationsAllowed } from './write-env';

export {
  armVolunteerInvitationFaultForTests,
  releaseVolunteerInvitationPauseForTests,
  volunteerInvitationPausedForTests,
  type DiscoveryCursor,
  type FinderOpportunity,
  type RegistrySearchScope,
  type InviteOutcome,
} from './volunteer-invitations-store';

/** The browser's invitation store, on the site's Firestore. Writes are refused on preview domains. */
function store() {
  const db: Firestore | null = getFirestoreDb();
  if (!db) throw new Error('Firestore is not configured in this build.');
  return volunteerInvitationsStore(db);
}

/** A search names its opportunity in the searcher's scope record, which is a write. */
export function searchVolunteers(
  uid: string,
  opportunity: FinderOpportunity | RegistrySearchScope,
  filters: DiscoveryFilters,
  cursor: DiscoveryCursor = null,
): Promise<{ rows: DiscoveryRow[]; checked: number; nextCursor: DiscoveryCursor }> {
  assertOperationalMutationsAllowed('Volunteer search');
  return store().search(uid, opportunity, filters, cursor);
}

/** Re-apply a planning scope so the server verifies current authorization, even with no matches. */
export async function verifyRegistryScope(uid: string, scope: RegistrySearchScope): Promise<void> {
  assertOperationalMutationsAllowed('Volunteer registry');
  await store().setScope(uid, scope);
}

export function inviteVolunteer(
  uid: string,
  opportunity: FinderOpportunity,
  recipient: Pick<DiscoveryRow, 'uid' | 'profileId' | 'displayName'>,
  options: { roleId: string | null; message: string | null },
): Promise<InviteOutcome> {
  assertOperationalMutationsAllowed('Volunteer invitations');
  return store().invite(uid, opportunity, recipient, options);
}

export function listOpportunityInvitations(opportunity: FinderOpportunity): Promise<VolunteerInvitationDoc[]> {
  return store().listForOpportunity(opportunity);
}

export function listMyInvitations(uid: string): Promise<VolunteerInvitationDoc[]> {
  return store().listMine(uid);
}

export function withdrawVolunteerInvitation(id: string): Promise<VolunteerInvitationDoc> {
  assertOperationalMutationsAllowed('Volunteer invitations');
  return store().withdraw(id);
}

export function declineVolunteerInvitation(uid: string, id: string): Promise<VolunteerInvitationDoc> {
  assertOperationalMutationsAllowed('Volunteer invitations');
  return store().decline(uid, id);
}
