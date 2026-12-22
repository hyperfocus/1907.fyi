import {
  doc,
  getDocFromServer,
  runTransaction,
  serverTimestamp,
  type DocumentData,
  type Firestore,
  type Transaction,
} from 'firebase/firestore';
import {
  DISCOVERY_CONSENT_VERSION,
  SKILLS_CONSENT_VERSION,
  SKILLS_SCHEMA_VERSION,
  sharingOn,
  type ParticipationStatus,
  type SkillsContactChoices,
  type SkillsSharingChoices,
  type VolunteerSkillsInput,
} from '../volunteers/skills';

export const VOLUNTEER_DISCOVERY_COLLECTION = 'volunteerDiscovery';

/**
 * The Volunteer Skills Registry (milestone 3A). Each account has at most two private documents:
 * `users/{uid}/volunteerSkills/profile` (skills, preferences, availability, status and consent) and
 * `users/{uid}/volunteerSkills/contact` (contact choices and an optional phone number), always written
 * together with the same `profileId` and `revision`. Only the owner can read or write them; withdrawal
 * deletes both. The store takes its Firestore instance so rules tests run this same code against the
 * emulator.
 *
 * `profileId` is chosen when a profile is created and never changes. Revisions start again at 1 when a
 * member withdraws and creates a new profile, so every change names both the profile and the revision
 * it was made from: work begun on an earlier profile can never change or delete a later one.
 *
 * Milestone 3B: `volunteerDiscovery/{uid}` is what authorized organizers may search. It exists only
 * while the profile is active, the member agreed to the current organizer-search notice and allows
 * contact on this website, and it is written or deleted in the same transaction as every profile
 * change, with the same `profileId` and `revision`. The rules refuse any write that leaves it out of
 * step, so pausing, turning search off or withdrawing removes it at once.
 */

export interface VolunteerSkillsProfile extends Omit<VolunteerSkillsInput, 'contact'> {
  profileId: string;
  status: ParticipationStatus;
  consentVersion: string;
  consentedAt: Date | null;
  /** Version and time of the organizer-search agreement; null when search is off. */
  sharingVersion: string | null;
  sharingConsentedAt: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  revision: number;
}

export interface VolunteerSkillsRecord {
  profile: VolunteerSkillsProfile;
  contact: SkillsContactChoices;
}

function toDate(value: unknown): Date | null {
  const stamp = value as { toDate?: () => Date } | null;
  return stamp && typeof stamp.toDate === 'function' ? stamp.toDate() : null;
}

const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const asText = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function sharingFrom(data: DocumentData): { choices: SkillsSharingChoices; version: string | null; consentedAt: Date | null } {
  const stored = data.sharing && typeof data.sharing === 'object' ? (data.sharing as DocumentData) : null;
  return {
    choices: { lodge: stored?.lodge === true, community: stored?.community === true },
    version: typeof stored?.version === 'string' ? stored.version : null,
    consentedAt: toDate(stored?.consentedAt),
  };
}

function profileFrom(data: DocumentData): VolunteerSkillsProfile {
  const sharing = sharingFrom(data);
  return {
    sharing: sharing.choices,
    sharingVersion: sharing.version,
    sharingConsentedAt: sharing.consentedAt,
    profileId: String(data.profileId ?? ''),
    skills: (data.skills && typeof data.skills === 'object' ? data.skills : {}) as VolunteerSkillsProfile['skills'],
    otherSkills: asText(data.otherSkills),
    experience: asText(data.experience),
    qualifications: asText(data.qualifications),
    activities: asStrings(data.activities),
    serviceScope: (asText(data.serviceScope) as VolunteerSkillsProfile['serviceScope']) ?? null,
    commitments: asStrings(data.commitments) as VolunteerSkillsProfile['commitments'],
    availability: asStrings(data.availability) as VolunteerSkillsProfile['availability'],
    availabilityNote: asText(data.availabilityNote),
    status: data.status === 'paused' ? 'paused' : 'active',
    consentVersion: String(data.consentVersion ?? ''),
    consentedAt: toDate(data.consentedAt),
    createdAt: toDate(data.createdAt),
    updatedAt: toDate(data.updatedAt),
    revision: typeof data.revision === 'number' ? data.revision : 0,
  };
}

function contactFrom(data: DocumentData | undefined): SkillsContactChoices {
  return {
    website: data?.website === true,
    email: data?.email === true,
    phone: data?.phone === true,
    phoneNumber: asText(data?.phoneNumber),
    preferredChannel: (asText(data?.preferredChannel) as SkillsContactChoices['preferredChannel']) ?? null,
  };
}

/**
 * What happened elsewhere since this page loaded the profile: `changed` (same profile, newer
 * revision), `removed` (withdrawn) or `replaced` (withdrawn and created again, or created in another
 * window while this one showed none).
 */
export type SkillsConflict = 'changed' | 'removed' | 'replaced';

const conflictMessages: Record<SkillsConflict, string> = {
  changed:
    'Your skills profile was changed in another window or on another device. Nothing was changed here, and your entries are still in the form. Load the saved version to continue.',
  removed:
    'Your skills profile was withdrawn in another window or on another device. Nothing was changed here, and your entries are still in the form.',
  replaced:
    'A different skills profile was saved in another window or on another device. Nothing was changed here, and your entries are still in the form. Load the saved version to continue.',
};

/** The profile changed, was withdrawn, or was replaced since this page loaded it. */
export class VolunteerSkillsConflictError extends Error {
  constructor(readonly kind: SkillsConflict) {
    super(conflictMessages[kind]);
    this.name = 'VolunteerSkillsConflictError';
  }

  get removed(): boolean {
    return this.kind === 'removed';
  }
}

/** Joining, or a changed privacy notice, needs the member's explicit agreement. */
export class VolunteerSkillsConsentError extends Error {
  constructor() {
    super('Please read the privacy notice and check the box to agree before saving.');
    this.name = 'VolunteerSkillsConsentError';
  }
}

/** Turning organizer search on, widening it, or renewing it after a notice change needs agreement. */
export class VolunteerSkillsSharingConsentError extends Error {
  constructor() {
    super('To let authorized organizers find you, read the organizer search notice and check its box to agree.');
    this.name = 'VolunteerSkillsSharingConsentError';
  }
}

/** Whether a profile is currently searchable by authorized organizers. Matches the Firestore rules. */
export function profileDiscoverable(record: VolunteerSkillsRecord | null): boolean {
  return Boolean(
    record &&
      record.profile.status === 'active' &&
      sharingOn(record.profile.sharing) &&
      record.profile.sharingVersion === DISCOVERY_CONSENT_VERSION &&
      record.contact.website,
  );
}

/** Organizer search is chosen but rests on agreement to an earlier notice, so it is off until renewed. */
export function sharingNeedsRenewal(record: VolunteerSkillsRecord | null): boolean {
  return Boolean(record && sharingOn(record.profile.sharing) && record.profile.sharingVersion !== DISCOVERY_CONSENT_VERSION);
}

/** A write whose outcome could not be confirmed. The member's entries are kept for a safe retry. */
export class VolunteerSkillsUnconfirmedError extends Error {
  constructor(readonly cause: unknown) {
    super('We could not confirm whether your change was saved. Check your connection, then try again; nothing will be duplicated.');
    this.name = 'VolunteerSkillsUnconfirmedError';
  }
}

export type SkillsOperation = 'load' | 'save' | 'status' | 'withdraw';
export type SkillsFault = {
  operation: SkillsOperation;
  /** `pause` waits for `releaseVolunteerSkillsPauseForTests` before the read or write. */
  mode: 'before-write' | 'after-write' | 'pause';
  /** Make the read that checks the outcome fail too. */
  reconcile?: 'fail';
};
let skillsFault: SkillsFault | null = null;
let skillsReconcileFault = false;
let skillsPause: (() => void) | null = null;

/** Emulator tests only (the browser reaches it through the gated `__1907TestAuth`). */
export function armVolunteerSkillsFaultForTests(fault: SkillsFault | null): void {
  skillsFault = fault;
  skillsReconcileFault = false;
}

export function volunteerSkillsPausedForTests(): boolean {
  return skillsPause !== null;
}

export function releaseVolunteerSkillsPauseForTests(): void {
  const release = skillsPause;
  skillsPause = null;
  release?.();
}

async function withSkillsFault<T>(operation: SkillsOperation, work: () => Promise<T>): Promise<T> {
  const fault = skillsFault;
  if (!fault || fault.operation !== operation) return work();
  skillsFault = null;
  skillsReconcileFault = fault.reconcile === 'fail';
  if (fault.mode === 'pause') {
    await new Promise<void>((resolve) => {
      skillsPause = resolve;
    });
    return work();
  }
  if (fault.mode === 'before-write') throw new Error('Simulated interruption before the write.');
  await work();
  throw new Error('Simulated lost response after the write.');
}

function reconcileFault(): void {
  if (!skillsReconcileFault) return;
  skillsReconcileFault = false;
  throw new Error('Simulated unavailable read.');
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(15);
  crypto.getRandomValues(bytes);
  return prefix + Array.from(bytes, (byte) => (byte % 36).toString(36)).join('');
}

/** A new id for one save attempt; a retry of the same change to the same profile reuses it. */
export function newSkillsAttemptId(): string {
  return randomId('a');
}

/** The identity of a new profile, chosen once per creation and kept by every retry of it. */
export function newSkillsProfileId(): string {
  return randomId('p');
}

/** Profile ids, as the Firestore rules check them. */
export const SKILLS_PROFILE_ID_PATTERN = /^p[a-z0-9]{15}$/;

/** Each attempt id stands for one account, profile and change; reusing it for anything else is a bug. */
const attemptPayloads = new Map<string, string>();

function bindAttempt(attemptId: string, payload: string): void {
  const bound = attemptPayloads.get(attemptId);
  if (bound !== undefined && bound !== payload) {
    throw new Error('A save attempt was reused for a different change. Nothing was saved; please try again.');
  }
  if (attemptPayloads.size >= 50) attemptPayloads.delete(attemptPayloads.keys().next().value!);
  attemptPayloads.set(attemptId, payload);
}

/** Consent recorded on a profile is missing or for an older privacy notice. */
export function needsFreshConsent(record: VolunteerSkillsRecord | null): boolean {
  return !record || record.profile.consentVersion !== SKILLS_CONSENT_VERSION;
}

export interface SaveSkillsRequest {
  input: VolunteerSkillsInput;
  /** The profile the form was loaded from, or the new id when creating one. */
  profileId: string;
  /** The revision the form was loaded from; 0 to create a profile. */
  expectedRevision: number;
  attemptId: string;
  consent: boolean;
  /** Agreement to the organizer-search notice, needed to turn search on, widen it or renew it. */
  sharingConsent?: boolean;
}

/**
 * The stored organizer-search choice for a save. Turning search on, adding lodge or community
 * requests, or carrying an agreement to an older notice needs `consent`; narrowing it or keeping it
 * as it was keeps the original agreement. Null when search is off.
 */
function sharingForSave(existing: DocumentData | null, choices: SkillsSharingChoices, consent: boolean): Record<string, unknown> | null {
  if (!sharingOn(choices)) return null;
  const before = existing?.sharing && typeof existing.sharing === 'object' ? (existing.sharing as DocumentData) : null;
  if (consent) return { version: DISCOVERY_CONSENT_VERSION, consentedAt: serverTimestamp(), lodge: choices.lodge, community: choices.community };
  const keep =
    before !== null &&
    before.version === DISCOVERY_CONSENT_VERSION &&
    (!choices.lodge || before.lodge === true) &&
    (!choices.community || before.community === true);
  if (!keep) throw new VolunteerSkillsSharingConsentError();
  return { version: before.version, consentedAt: before.consentedAt, lodge: choices.lodge, community: choices.community };
}

export interface SkillsStatusRequest {
  status: ParticipationStatus;
  profileId: string;
  expectedRevision: number;
  attemptId: string;
}

/** `replaced`: the profile asked for was already gone and a newer one exists; it was not touched. */
export type SkillsWithdrawal = 'withdrawn' | 'replaced';

export function volunteerSkillsStore(db: Firestore) {
  const profileRef = (uid: string) => doc(db, 'users', uid, 'volunteerSkills', 'profile');
  const contactRef = (uid: string) => doc(db, 'users', uid, 'volunteerSkills', 'contact');
  const discoveryRef = (uid: string) => doc(db, VOLUNTEER_DISCOVERY_COLLECTION, uid);
  const accountRef = (uid: string) => doc(db, 'users', uid);

  /**
   * Writes the searchable copy of exactly the shared fields, or deletes it, in the same transaction
   * as the profile. `displayName` is the account's current name, which the rules compare.
   */
  const syncDiscovery = (
    tx: Transaction,
    uid: string,
    profileId: string,
    revision: number,
    profile: DocumentData,
    contact: SkillsContactChoices,
    displayName: unknown,
  ) => {
    const sharing = profile.sharing as DocumentData | null;
    const searchable =
      profile.status === 'active' && sharing !== null && sharing.version === DISCOVERY_CONSENT_VERSION && contact.website;
    if (!searchable) {
      tx.delete(discoveryRef(uid));
      return;
    }
    const skills = profile.skills as Record<string, string>;
    tx.set(discoveryRef(uid), {
      uid,
      profileId,
      revision,
      consentVersion: sharing.version,
      displayName: typeof displayName === 'string' ? displayName : '',
      skills,
      skillIds: Object.keys(skills),
      activities: profile.activities,
      commitments: profile.commitments,
      availability: profile.availability,
      shareLodge: sharing.lodge === true,
      shareCommunity: sharing.community === true,
      updatedAt: serverTimestamp(),
    });
  };

  const readRecord = async (uid: string): Promise<{ record: VolunteerSkillsRecord; lastSaveId: unknown } | null> => {
    const [profile, contact] = await Promise.all([getDocFromServer(profileRef(uid)), getDocFromServer(contactRef(uid))]);
    if (!profile.exists()) return null;
    return { record: { profile: profileFrom(profile.data()), contact: contactFrom(contact.data()) }, lastSaveId: profile.data().lastSaveId };
  };

  /**
   * The record if this attempt is the latest write of this profile; false if not; null when
   * unreadable. An attempt belongs to one profile, so the same id on a later profile never counts.
   */
  const attemptCommitted = async (uid: string, profileId: string, attemptId: string): Promise<VolunteerSkillsRecord | false | null> => {
    try {
      reconcileFault();
      const read = await readRecord(uid);
      return read && read.record.profile.profileId === profileId && read.lastSaveId === attemptId ? read.record : false;
    } catch {
      return null;
    }
  };

  /**
   * The stored profile, checked against the one the caller loaded. Returns true when this attempt is
   * already the latest write (a retry), and throws a conflict for any other profile or revision.
   */
  const checkTarget = (existing: DocumentData | null, request: { profileId: string; expectedRevision: number; attemptId: string }): boolean => {
    if (existing && existing.profileId === request.profileId && existing.lastSaveId === request.attemptId) return true;
    if (request.expectedRevision === 0) {
      if (existing) throw new VolunteerSkillsConflictError('replaced');
      return false;
    }
    if (!existing) throw new VolunteerSkillsConflictError('removed');
    if (existing.profileId !== request.profileId) throw new VolunteerSkillsConflictError('replaced');
    if (Number(existing.revision) !== request.expectedRevision) throw new VolunteerSkillsConflictError('changed');
    return false;
  };

  const writeBoth = (
    tx: Transaction,
    uid: string,
    profileId: string,
    profile: Record<string, unknown>,
    contact: SkillsContactChoices,
    revision: number,
  ) => {
    tx.set(profileRef(uid), { ...profile, profileId });
    tx.set(contactRef(uid), {
      uid,
      profileId,
      schemaVersion: SKILLS_SCHEMA_VERSION,
      website: contact.website,
      email: contact.email,
      phone: contact.phone,
      phoneNumber: contact.phone ? contact.phoneNumber : null,
      preferredChannel: contact.preferredChannel,
      revision,
      updatedAt: serverTimestamp(),
    });
  };

  /**
   * Runs one registry write. A conflict or consent refusal is reported as is. Any other failure is
   * checked against the server: if this attempt's id is the stored one, the write happened; if the
   * outcome cannot be read, the caller is told it is unconfirmed and may retry with the same id.
   */
  const commitAttempt = async (
    uid: string,
    operation: 'save' | 'status',
    target: { profileId: string; attemptId: string; payload: string },
    write: (tx: Transaction) => Promise<void>,
  ): Promise<VolunteerSkillsRecord> => {
    bindAttempt(target.attemptId, `${uid}|${target.profileId}|${target.payload}`);
    try {
      await withSkillsFault(operation, () => runTransaction(db, write));
    } catch (error) {
      if (
        error instanceof VolunteerSkillsConflictError ||
        error instanceof VolunteerSkillsConsentError ||
        error instanceof VolunteerSkillsSharingConsentError
      ) {
        throw error;
      }
      const committed = await attemptCommitted(uid, target.profileId, target.attemptId);
      if (committed === null) throw new VolunteerSkillsUnconfirmedError(error);
      if (committed) return committed;
      throw error;
    }
    const saved = await attemptCommitted(uid, target.profileId, target.attemptId);
    if (saved) return saved;
    throw new VolunteerSkillsUnconfirmedError(null);
  };

  return {
    /**
     * The member's record, read from the server. Null only when the server confirms there is none;
     * any failure throws, so a failed read is never mistaken for “not participating”.
     */
    async get(uid: string): Promise<VolunteerSkillsRecord | null> {
      return withSkillsFault('load', async () => (await readRecord(uid))?.record ?? null);
    },

    /** Just the participation status, for My 1907. Throws when it cannot be read. */
    async status(uid: string): Promise<ParticipationStatus | 'none'> {
      const snap = await getDocFromServer(profileRef(uid));
      return snap.exists() ? (snap.data().status === 'paused' ? 'paused' : 'active') : 'none';
    },

    /**
     * Creates or updates the profile from the form. The request names the profile and revision the
     * form was loaded from (revision 0 and a new id to create one); anything else on the server is a
     * conflict and nothing is written. A new profile starts active and needs `consent`; so does a
     * profile whose consent predates the current privacy notice. An existing status is kept.
     */
    async save(uid: string, request: SaveSkillsRequest): Promise<VolunteerSkillsRecord> {
      const { input, profileId, expectedRevision, attemptId, consent } = request;
      const sharingConsent = request.sharingConsent === true;
      const payload = JSON.stringify({ input, expectedRevision, consent, sharingConsent });
      return commitAttempt(uid, 'save', { profileId, attemptId, payload }, async (tx) => {
        const [snap, account] = await Promise.all([tx.get(profileRef(uid)), tx.get(accountRef(uid))]);
        const existing = snap.exists() ? snap.data() : null;
        if (checkTarget(existing, request)) return;
        const consentCurrent = existing?.consentVersion === SKILLS_CONSENT_VERSION;
        if (!consentCurrent && !consent) throw new VolunteerSkillsConsentError();
        const sharing = sharingForSave(existing, input.sharing, sharingConsent);
        const revision = expectedRevision + 1;
        const profile = {
          uid,
          schemaVersion: SKILLS_SCHEMA_VERSION,
          status: existing?.status === 'paused' ? 'paused' : 'active',
          skills: input.skills,
          otherSkills: input.otherSkills,
          experience: input.experience,
          qualifications: input.qualifications,
          activities: input.activities,
          serviceScope: input.serviceScope,
          commitments: input.commitments,
          availability: input.availability,
          availabilityNote: input.availabilityNote,
          consentVersion: SKILLS_CONSENT_VERSION,
          consentedAt: consentCurrent ? existing!.consentedAt : serverTimestamp(),
          sharing,
          createdAt: existing ? existing.createdAt : serverTimestamp(),
          updatedAt: serverTimestamp(),
          revision,
          lastSaveId: attemptId,
        };
        writeBoth(tx, uid, profileId, profile, input.contact, revision);
        syncDiscovery(tx, uid, profileId, revision, profile, input.contact, account.data()?.displayName);
      });
    },

    /**
     * Pauses or resumes without touching the rest of the profile. Resuming needs consent to the
     * current privacy notice. Volunteer sign-ups and committee requests are never changed.
     */
    async setStatus(uid: string, request: SkillsStatusRequest): Promise<VolunteerSkillsRecord> {
      const { status, profileId, expectedRevision, attemptId } = request;
      if (expectedRevision < 1) throw new VolunteerSkillsConflictError('removed');
      const payload = JSON.stringify({ status, expectedRevision });
      return commitAttempt(uid, 'status', { profileId, attemptId, payload }, async (tx) => {
        const [snap, contactSnap, account] = await Promise.all([
          tx.get(profileRef(uid)),
          tx.get(contactRef(uid)),
          tx.get(accountRef(uid)),
        ]);
        const existing = snap.exists() ? snap.data() : null;
        if (checkTarget(existing, request)) return;
        if (status === 'active' && existing!.consentVersion !== SKILLS_CONSENT_VERSION) throw new VolunteerSkillsConsentError();
        const revision = expectedRevision + 1;
        const profile = { ...existing!, sharing: existing!.sharing ?? null, status, updatedAt: serverTimestamp(), revision, lastSaveId: attemptId };
        const contact = contactFrom(contactSnap.data());
        writeBoth(tx, uid, profileId, profile, contact, revision);
        syncDiscovery(tx, uid, profileId, revision, profile, contact, account.data()?.displayName);
      });
    },

    /**
     * Withdraws the named profile: deletes it and its contact choices together. A profile that is
     * already gone counts as withdrawn, so repeating the request is harmless. A different profile
     * (created again after this one was withdrawn) is never deleted; `replaced` reports it. A lost
     * response is checked against the server the same way.
     */
    async withdraw(uid: string, profileId: string): Promise<SkillsWithdrawal> {
      const outcome = (data: DocumentData | null): SkillsWithdrawal | 'present' =>
        !data ? 'withdrawn' : data.profileId === profileId ? 'present' : 'replaced';
      try {
        return await withSkillsFault('withdraw', () =>
          runTransaction(db, async (tx) => {
            const snap = await tx.get(profileRef(uid));
            const found = outcome(snap.exists() ? snap.data() : null);
            if (found !== 'present') return found;
            tx.delete(discoveryRef(uid));
            tx.delete(contactRef(uid));
            tx.delete(profileRef(uid));
            return 'withdrawn' as const;
          }),
        );
      } catch (error) {
        let found: SkillsWithdrawal | 'present' | null;
        try {
          reconcileFault();
          const snap = await getDocFromServer(profileRef(uid));
          found = outcome(snap.exists() ? snap.data() : null);
        } catch {
          found = null;
        }
        if (found === null) throw new VolunteerSkillsUnconfirmedError(error);
        if (found === 'present') throw error;
        return found;
      }
    },
  };
}
