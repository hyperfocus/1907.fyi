import {
  collection,
  doc,
  documentId,
  getDocFromServer,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  where,
  type DocumentData,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { DISCOVERY_CONSENT_VERSION, type AvailabilityOption, type CommitmentOption, type SkillLevel } from '../volunteers/skills';
import {
  INVITATION_LIMITS,
  VOLUNTEER_FINDER_SCOPES_COLLECTION,
  VOLUNTEER_INVITATIONS_COLLECTION,
  invitationIdFor,
  matchesDiscoveryFilters,
  type DiscoveryFilters,
  type DiscoveryRow,
  type VolunteerInvitationDoc,
  type VolunteerInvitationRecord,
} from '../volunteers/invitations';
import { VOLUNTEER_DISCOVERY_COLLECTION } from './volunteer-skills-store';

/**
 * Milestone 3B search and invitations. Every read and write is authorized by the Firestore rules
 * against the searcher's current `find-volunteers` grant, the opportunity and the recipient's current
 * agreement; this module never downloads a profile the rules would not allow and filters only within
 * a page the searcher may already read. It takes its Firestore instance so rules tests run this code.
 */

export type DiscoveryCursor = QueryDocumentSnapshot<DocumentData> | null;

/** The opportunity a search or invitation is for, as the page loaded it. */
export interface FinderOpportunity {
  id: string;
  groupId: string;
  serviceScope?: string | null;
  administratorUid?: string;
}

/** A planning search only. Null group denotes the administrator's lodge-wide access. */
export interface RegistrySearchScope {
  id: null;
  groupId: string | null;
  serviceScope: 'lodge' | 'community';
}

export type InviteOutcome =
  | { kind: 'invited'; invitation: VolunteerInvitationDoc }
  | { kind: 'already-invited' | 'declined-earlier' | 'registered'; invitation: VolunteerInvitationDoc }
  | { kind: 'not-eligible'; message: string }
  | { kind: 'unconfirmed' };

export type InvitationFault = {
  operation: 'invite' | 'search';
  mode: 'before-write' | 'after-write' | 'pause';
  reconcile?: 'fail';
};
let fault: InvitationFault | null = null;
let reconcileFault = false;
let pause: (() => void) | null = null;

/** Emulator tests only (the browser reaches it through the gated `__1907TestAuth`). */
export function armVolunteerInvitationFaultForTests(next: InvitationFault | null): void {
  fault = next;
  reconcileFault = false;
}

export function volunteerInvitationPausedForTests(): boolean {
  return pause !== null;
}

export function releaseVolunteerInvitationPauseForTests(): void {
  const release = pause;
  pause = null;
  release?.();
}

async function withFault<T>(operation: InvitationFault['operation'], work: () => Promise<T>): Promise<T> {
  const armed = fault;
  if (!armed || armed.operation !== operation) return work();
  fault = null;
  reconcileFault = armed.reconcile === 'fail';
  if (armed.mode === 'pause') {
    await new Promise<void>((resolve) => {
      pause = resolve;
    });
    return work();
  }
  if (armed.mode === 'before-write') throw new Error('Simulated interruption before the write.');
  await work();
  throw new Error('Simulated lost response after the write.');
}

function randomAttemptId(): string {
  const bytes = new Uint8Array(15);
  crypto.getRandomValues(bytes);
  return `i${Array.from(bytes, (byte) => (byte % 36).toString(36)).join('')}`;
}

function rowFrom(data: DocumentData): DiscoveryRow {
  const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  return {
    uid: String(data.uid ?? ''),
    profileId: String(data.profileId ?? ''),
    displayName: typeof data.displayName === 'string' && data.displayName.trim() ? data.displayName : 'Member',
    skills: (data.skills && typeof data.skills === 'object' ? data.skills : {}) as Record<string, SkillLevel>,
    activities: strings(data.activities),
    commitments: strings(data.commitments) as CommitmentOption[],
    availability: strings(data.availability) as AvailabilityOption[],
  };
}

const invitationFrom = (id: string, data: DocumentData): VolunteerInvitationDoc => ({ id, ...(data as VolunteerInvitationRecord) });

const permissionDenied = (error: unknown) =>
  Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'permission-denied');

const sponsorChangedMessage = 'This date is no longer sponsored by this group, so no invitation was sent.';

export function volunteerInvitationsStore(db: Firestore) {
  const invitationRef = (id: string) => doc(db, VOLUNTEER_INVITATIONS_COLLECTION, id);
  const scopeRef = (uid: string) => doc(db, VOLUNTEER_FINDER_SCOPES_COLLECTION, uid);

  /** Names the opportunity this searcher is working on; the rules check it again on every query. */
  const setScope = (uid: string, opportunity: FinderOpportunity | RegistrySearchScope) =>
    setDoc(scopeRef(uid), {
      uid,
      opportunityId: opportunity.id,
      groupId: opportunity.groupId,
      ...(opportunity.id === null ? { serviceScope: opportunity.serviceScope } : {}),
      updatedAt: serverTimestamp(),
    });

  return {
    setScope,

    /**
     * One page of members who agreed to be found for this kind of opportunity, optionally with one
     * skill, from the server. Experience, availability and commitment filters narrow that page.
     * `checked` counts the rows read, so the page can say how many it looked at.
     */
    async search(
      uid: string,
      opportunity: FinderOpportunity | RegistrySearchScope,
      filters: DiscoveryFilters,
      cursor: DiscoveryCursor = null,
    ): Promise<{ rows: DiscoveryRow[]; checked: number; nextCursor: DiscoveryCursor }> {
      return withFault('search', async () => {
        const scopeField = opportunity.serviceScope === 'community' ? 'shareCommunity' : 'shareLodge';
        const constraints = [
          where('consentVersion', '==', DISCOVERY_CONSENT_VERSION),
          where(scopeField, '==', true),
          ...(filters.skill ? [where('skillIds', 'array-contains', filters.skill)] : []),
          orderBy(documentId()),
          limit(INVITATION_LIMITS.searchPage),
          ...(cursor ? [startAfter(cursor)] : []),
        ];
        const run = async () => {
          await setScope(uid, opportunity);
          return getDocsFromServer(query(collection(db, VOLUNTEER_DISCOVERY_COLLECTION), ...constraints));
        };
        // Another window of the same account may point the scope at a different opportunity between
        // the two steps; one retry tells that apart from lost access, which is refused again.
        const snap = await run().catch((error: unknown) => {
          if (permissionDenied(error)) return run();
          throw error;
        });
        const rows = snap.docs
          .map((row) => rowFrom(row.data()))
          .filter((row) => (opportunity.id === null || row.uid !== uid) && matchesDiscoveryFilters(row, filters));
        return {
          rows,
          checked: snap.docs.length,
          nextCursor: snap.docs.length === INVITATION_LIMITS.searchPage ? (snap.docs[snap.docs.length - 1] ?? null) : null,
        };
      });
    },

    /**
     * Invites one member. The deterministic id means a repeat, a double submit or a second organizer
     * finds the first invitation instead of creating another. A pending, declined or signed-up
     * invitation is reported as it is; a withdrawn one may be sent again. A lost response is checked
     * against the server by this attempt's id.
     */
    async invite(
      uid: string,
      opportunity: FinderOpportunity,
      recipient: Pick<DiscoveryRow, 'uid' | 'profileId' | 'displayName'>,
      options: { roleId: string | null; message: string | null; attemptId?: string },
    ): Promise<InviteOutcome> {
      const id = invitationIdFor(opportunity.id, recipient.uid);
      const attemptId = options.attemptId ?? randomAttemptId();
      const existingOutcome = (invitation: VolunteerInvitationDoc): InviteOutcome | null => {
        if (invitation.status === 'pending') {
          return invitation.attemptId === attemptId ? { kind: 'invited', invitation } : { kind: 'already-invited', invitation };
        }
        if (invitation.status === 'declined') return { kind: 'declined-earlier', invitation };
        if (invitation.status === 'registered') return { kind: 'registered', invitation };
        return null;
      };
      try {
        const outcome = await withFault('invite', () =>
          runTransaction(db, async (tx): Promise<InviteOutcome> => {
            // Reading the opportunity makes a sponsor change committed meanwhile restart this
            // transaction, so an invitation is never written for a group that no longer runs the date.
            const oppSnap = await tx.get(doc(db, 'volunteerOpportunities', opportunity.id));
            if (!oppSnap.exists() || oppSnap.data().groupId !== opportunity.groupId) {
              return { kind: 'not-eligible', message: sponsorChangedMessage };
            }
            const snap = await tx.get(invitationRef(id));
            const current = snap.exists() ? invitationFrom(id, snap.data()) : null;
            const known = current ? existingOutcome(current) : null;
            if (known) return known;
            const now = serverTimestamp();
            const record = {
              opportunityId: opportunity.id,
              recipientUid: recipient.uid,
              recipientName: recipient.displayName,
              profileId: recipient.profileId,
              groupId: opportunity.groupId,
              roleId: options.roleId,
              message: options.message,
              invitedByUid: uid,
              ...(opportunity.administratorUid === uid ? { administratorSender: true } : {}),
              status: 'pending',
              version: current ? current.version + 1 : 1,
              attemptId,
              createdAt: now,
              updatedAt: now,
              respondedAt: null,
            };
            tx.set(invitationRef(id), record);
            return { kind: 'invited', invitation: { id, ...(record as unknown as VolunteerInvitationRecord) } };
          }),
        );
        return outcome;
      } catch (error) {
        let stored: VolunteerInvitationDoc | null | undefined;
        try {
          if (reconcileFault) {
            reconcileFault = false;
            throw new Error('Simulated unavailable read.', { cause: error });
          }
          const snap = await getDocFromServer(invitationRef(id));
          stored = snap.exists() ? invitationFrom(id, snap.data()) : null;
        } catch {
          stored = undefined;
        }
        if (stored === undefined) {
          return permissionDenied(error)
            ? { kind: 'not-eligible', message: 'This member can no longer be invited, or your access has changed.' }
            : { kind: 'unconfirmed' };
        }
        const known = stored ? existingOutcome(stored) : null;
        if (known) return known;
        return {
          kind: 'not-eligible',
          message: permissionDenied(error)
            ? 'This member cannot be invited to this date: they may already be signed up, or have paused, stopped organizer search or withdrawn, or your access has changed.'
            : 'The invitation was not sent. Try again.',
        };
      }
    },

    /** Invitations for one opportunity of a group the searcher may find volunteers for. */
    async listForOpportunity(opportunity: FinderOpportunity): Promise<VolunteerInvitationDoc[]> {
      const snap = await getDocsFromServer(
        query(
          collection(db, VOLUNTEER_INVITATIONS_COLLECTION),
          where('groupId', '==', opportunity.groupId),
          where('opportunityId', '==', opportunity.id),
          ...(opportunity.administratorUid ? [
            where('administratorSender', '==', true),
            where('invitedByUid', '==', opportunity.administratorUid),
          ] : []),
          limit(INVITATION_LIMITS.listPage),
        ),
      );
      return snap.docs.map((row) => invitationFrom(row.id, row.data()));
    },

    /** A member's own invitations, newest first. */
    async listMine(uid: string): Promise<VolunteerInvitationDoc[]> {
      const snap = await getDocsFromServer(
        query(
          collection(db, VOLUNTEER_INVITATIONS_COLLECTION),
          where('recipientUid', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(INVITATION_LIMITS.listPage),
        ),
      );
      return snap.docs.map((row) => invitationFrom(row.id, row.data()));
    },

    /** Withdraws a pending invitation. Anything else is left as it is and returned. */
    async withdraw(id: string): Promise<VolunteerInvitationDoc> {
      return runTransaction(db, async (tx) => {
        const snap = await tx.get(invitationRef(id));
        if (!snap.exists()) throw new Error('That invitation no longer exists.');
        const current = invitationFrom(id, snap.data());
        if (current.status !== 'pending') return current;
        const next = { status: 'withdrawn' as const, version: current.version + 1, updatedAt: serverTimestamp() };
        tx.update(invitationRef(id), next);
        return { ...current, ...next };
      });
    },

    /** The recipient declines a pending invitation. Repeating it is harmless. */
    async decline(uid: string, id: string): Promise<VolunteerInvitationDoc> {
      return runTransaction(db, async (tx) => {
        const snap = await tx.get(invitationRef(id));
        if (!snap.exists()) throw new Error('That invitation no longer exists.');
        const current = invitationFrom(id, snap.data());
        if (current.recipientUid !== uid) throw new Error('That invitation is not yours.');
        if (current.status !== 'pending') return current;
        const now = serverTimestamp();
        const next = { status: 'declined' as const, version: current.version + 1, updatedAt: now, respondedAt: now };
        tx.update(invitationRef(id), next);
        return { ...current, ...next };
      });
    },
  };
}
