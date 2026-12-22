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
  SKILLS_CONSENT_VERSION,
  SKILLS_SCHEMA_VERSION,
  type ParticipationStatus,
  type SkillsContactChoices,
  type VolunteerSkillsInput,
} from '../volunteers/skills';

/**
 * The Volunteer Skills Registry (milestone 3A). Each account has at most two private documents:
 * `users/{uid}/volunteerSkills/profile` (skills, preferences, availability, status and consent) and
 * `users/{uid}/volunteerSkills/contact` (contact choices and an optional phone number), always written
 * together with the same `revision`. Only the owner can read or write them; withdrawal deletes both.
 * The store takes its Firestore instance so rules tests run this same code against the emulator.
 */

export interface VolunteerSkillsProfile extends Omit<VolunteerSkillsInput, 'contact'> {
  status: ParticipationStatus;
  consentVersion: string;
  consentedAt: Date | null;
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

function profileFrom(data: DocumentData): VolunteerSkillsProfile {
  return {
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

/** The profile changed or was removed in another window or device since this form loaded it. */
export class VolunteerSkillsConflictError extends Error {
  constructor(readonly removed: boolean) {
    super(
      removed
        ? 'Your skills profile was withdrawn in another window or on another device. Your entries are still in the form; nothing was saved.'
        : 'Your skills profile was changed in another window or on another device. Your entries are still in the form; nothing was saved. Load the saved version to continue.',
    );
    this.name = 'VolunteerSkillsConflictError';
  }
}

/** Joining, or a changed privacy notice, needs the member's explicit agreement. */
export class VolunteerSkillsConsentError extends Error {
  constructor() {
    super('Please read the privacy notice and check the box to agree before saving.');
    this.name = 'VolunteerSkillsConsentError';
  }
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

/** A new id for one save attempt; a retry of the same attempt reuses it. */
export function newSkillsAttemptId(): string {
  return `a${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`.slice(0, 24);
}

/** Consent recorded on a profile is missing or for an older privacy notice. */
export function needsFreshConsent(record: VolunteerSkillsRecord | null): boolean {
  return !record || record.profile.consentVersion !== SKILLS_CONSENT_VERSION;
}

export interface SaveSkillsRequest {
  input: VolunteerSkillsInput;
  /** The revision the form was loaded from; 0 for a new profile. */
  expectedRevision: number;
  attemptId: string;
  consent: boolean;
}

export interface SkillsStatusRequest {
  status: ParticipationStatus;
  expectedRevision: number;
  attemptId: string;
}

export function volunteerSkillsStore(db: Firestore) {
  const profileRef = (uid: string) => doc(db, 'users', uid, 'volunteerSkills', 'profile');
  const contactRef = (uid: string) => doc(db, 'users', uid, 'volunteerSkills', 'contact');

  const readRecord = async (uid: string): Promise<{ record: VolunteerSkillsRecord; lastSaveId: unknown } | null> => {
    const [profile, contact] = await Promise.all([getDocFromServer(profileRef(uid)), getDocFromServer(contactRef(uid))]);
    if (!profile.exists()) return null;
    return { record: { profile: profileFrom(profile.data()), contact: contactFrom(contact.data()) }, lastSaveId: profile.data().lastSaveId };
  };

  /** The record if this attempt's write is the stored one; false if not; null when unreadable. */
  const attemptCommitted = async (uid: string, attemptId: string): Promise<VolunteerSkillsRecord | false | null> => {
    try {
      reconcileFault();
      const read = await readRecord(uid);
      return read && read.lastSaveId === attemptId ? read.record : false;
    } catch {
      return null;
    }
  };

  const writeBoth = (tx: Transaction, uid: string, profile: Record<string, unknown>, contact: SkillsContactChoices, revision: number) => {
    tx.set(profileRef(uid), profile);
    tx.set(contactRef(uid), {
      uid,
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
    attemptId: string,
    write: (tx: Transaction) => Promise<void>,
  ): Promise<VolunteerSkillsRecord> => {
    try {
      await withSkillsFault(operation, () => runTransaction(db, write));
    } catch (error) {
      if (error instanceof VolunteerSkillsConflictError || error instanceof VolunteerSkillsConsentError) throw error;
      const committed = await attemptCommitted(uid, attemptId);
      if (committed === null) throw new VolunteerSkillsUnconfirmedError(error);
      if (committed) return committed;
      throw error;
    }
    const saved = await attemptCommitted(uid, attemptId);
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
     * Creates or updates the profile from the form. A different revision on the server is a conflict
     * and nothing is written. A new profile starts active and needs `consent`; so does a profile whose
     * consent predates the current privacy notice. An existing status is kept.
     */
    async save(uid: string, request: SaveSkillsRequest): Promise<VolunteerSkillsRecord> {
      const { input, expectedRevision, attemptId, consent } = request;
      return commitAttempt(uid, 'save', attemptId, async (tx) => {
        const snap = await tx.get(profileRef(uid));
        const existing = snap.exists() ? snap.data() : null;
        if (existing?.lastSaveId === attemptId) return;
        const current = existing ? Number(existing.revision) : 0;
        if (current !== expectedRevision) throw new VolunteerSkillsConflictError(current === 0);
        const consentCurrent = existing?.consentVersion === SKILLS_CONSENT_VERSION;
        if (!consentCurrent && !consent) throw new VolunteerSkillsConsentError();
        const revision = current + 1;
        writeBoth(
          tx,
          uid,
          {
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
            createdAt: existing ? existing.createdAt : serverTimestamp(),
            updatedAt: serverTimestamp(),
            revision,
            lastSaveId: attemptId,
          },
          input.contact,
          revision,
        );
      });
    },

    /**
     * Pauses or resumes without touching the rest of the profile. Resuming needs consent to the
     * current privacy notice. Volunteer sign-ups and committee requests are never changed.
     */
    async setStatus(uid: string, request: SkillsStatusRequest): Promise<VolunteerSkillsRecord> {
      const { status, expectedRevision, attemptId } = request;
      return commitAttempt(uid, 'status', attemptId, async (tx) => {
        const [snap, contactSnap] = await Promise.all([tx.get(profileRef(uid)), tx.get(contactRef(uid))]);
        if (!snap.exists()) throw new VolunteerSkillsConflictError(true);
        const existing = snap.data();
        if (existing.lastSaveId === attemptId) return;
        if (Number(existing.revision) !== expectedRevision) throw new VolunteerSkillsConflictError(false);
        if (status === 'active' && existing.consentVersion !== SKILLS_CONSENT_VERSION) throw new VolunteerSkillsConsentError();
        const revision = expectedRevision + 1;
        writeBoth(tx, uid, { ...existing, status, updatedAt: serverTimestamp(), revision, lastSaveId: attemptId }, contactFrom(contactSnap.data()), revision);
      });
    },

    /**
     * Withdraws: deletes the profile and contact choices together. Repeating it, or running it after
     * another window already withdrew, is harmless. A lost response is checked against the server.
     */
    async withdraw(uid: string): Promise<void> {
      try {
        await withSkillsFault('withdraw', () =>
          runTransaction(db, async (tx) => {
            const snap = await tx.get(profileRef(uid));
            if (!snap.exists()) return;
            tx.delete(contactRef(uid));
            tx.delete(profileRef(uid));
          }),
        );
      } catch (error) {
        let gone: boolean | null;
        try {
          reconcileFault();
          gone = !(await getDocFromServer(profileRef(uid))).exists();
        } catch {
          gone = null;
        }
        if (gone === null) throw new VolunteerSkillsUnconfirmedError(error);
        if (!gone) throw error;
      }
    },
  };
}
