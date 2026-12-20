import type { Firestore } from 'firebase/firestore';
import {
  OrganizationValidationError,
  evidencePayloadMatches,
  getOrganizationAuditFromServer,
  getOrganizationEvidenceFromServer,
  recordEvidence,
  type EvidenceInput,
  type OrganizationActor,
} from './organization';
import {
  auditProvesAttempt,
  classifyReadFailure,
  classifyTargetRevision,
  journalRetainable,
  MAX_JOURNAL_ATTEMPTS,
  type CommitOutcome,
  type TargetRevision,
  type TrackedSaveResult,
  type TrackedTarget,
  type WriteAttempt,
} from '../organization/operations/save-lifecycle';
import type { OrganizationEvidenceRecord } from '../organization/operations/types';

/**
 * Tracked save orchestration shared by the B5a group and Trustee forms. Each step re-checks
 * operation ownership after every await through `owns`; a caller that lost ownership gets
 * `abandoned` and must not touch drafts, recovery references or the lock. Outcomes come only from
 * authoritative server reads: a write is ours when the target carries our reserved audit id.
 */

/** Deterministic fault points. Production passes none; emulator tests inject transport failures. */
export interface SaveFaults {
  beforeEvidenceAppend?: () => Promise<void>;
  afterEvidenceAppend?: () => Promise<void>;
  beforeTargetWrite?: () => Promise<void>;
  afterTargetWrite?: () => Promise<void>;
  beforeEvidenceRead?: () => Promise<void>;
  beforeTargetRead?: () => Promise<void>;
  beforeAuditRead?: () => Promise<void>;
}

export type EvidenceReadResult =
  | { kind: 'found'; record: OrganizationEvidenceRecord & { id: string } }
  | { kind: 'absent' }
  | { kind: 'foreign' }
  | { kind: 'retryable'; error: unknown }
  | { kind: 'denied'; error: unknown };

export interface OwnershipChecks {
  /** Waits out an in-flight permission refresh, then reports whether this operation still owns its state. */
  owns: () => Promise<boolean>;
  /** Forces a fresh authorization lookup; true when the same access survives it. */
  confirmAccess: () => Promise<boolean>;
}

export async function readEvidenceAttempt(
  readDb: Firestore,
  evidenceId: string,
  target: TrackedTarget,
  faults: SaveFaults = {},
): Promise<EvidenceReadResult> {
  try {
    await faults.beforeEvidenceRead?.();
    const record = await getOrganizationEvidenceFromServer(readDb, evidenceId);
    if (!record) return { kind: 'absent' };
    if (record.targetType !== target.targetType || record.targetId !== target.targetId) return { kind: 'foreign' };
    return { kind: 'found', record };
  } catch (error) {
    return classifyReadFailure(error) === 'denied' ? { kind: 'denied', error } : { kind: 'retryable', error };
  }
}

/**
 * Delegated evidence `get` is denied for a missing document because the rule reads
 * `resource.data`. After a fresh lookup confirms the same access still includes evidence reads, a
 * denial therefore means the reserved id was never written.
 */
export async function readEvidenceAttemptConfirmed(
  readDb: Firestore,
  evidenceId: string,
  target: TrackedTarget,
  checks: OwnershipChecks,
  faults: SaveFaults = {},
): Promise<EvidenceReadResult | { kind: 'abandoned' }> {
  const read = await readEvidenceAttempt(readDb, evidenceId, target, faults);
  if (read.kind !== 'denied') return (await checks.owns()) ? read : { kind: 'abandoned' };
  if (!(await checks.confirmAccess())) return { kind: 'abandoned' };
  return { kind: 'absent' };
}

export interface ReconcileInput {
  attempt: WriteAttempt;
  actorUid: string;
  readTarget: () => Promise<TargetRevision | null>;
  /** Administrators only. Delegates cannot read audits, so a superseded attempt stays unknown. */
  readAudit?: (auditId: string) => Promise<Awaited<ReturnType<typeof getOrganizationAuditFromServer>>>;
  faults?: SaveFaults;
}

/**
 * Establish what happened to a write attempt from authoritative reads. Never throws. Distinguishes a
 * confirmed commit, a confirmed non-commit, another editor's revision, retryable missing proof
 * (target or authorized audit read failed) and proof this account may not read (delegates).
 */
export async function reconcileWriteAttempt(input: ReconcileInput): Promise<CommitOutcome> {
  let target: TargetRevision | null;
  try {
    await input.faults?.beforeTargetRead?.();
    target = await input.readTarget();
  } catch {
    return { kind: 'unknown', superseded: false, proof: 'target-unavailable' };
  }
  const classified = classifyTargetRevision(input.attempt, target);
  if (classified.kind !== 'needs-audit-proof') return classified;
  if (!input.readAudit) return { kind: 'unknown', superseded: true, proof: 'audit-restricted' };
  for (const auditId of input.attempt.auditIds) {
    try {
      await input.faults?.beforeAuditRead?.();
      const audit = await input.readAudit(auditId);
      if (audit && auditProvesAttempt(audit, input.attempt, input.actorUid)) {
        return { kind: 'committed-then-changed', auditId };
      }
    } catch (error) {
      return classifyReadFailure(error) === 'denied'
        ? { kind: 'unknown', superseded: true, proof: 'audit-restricted' }
        : { kind: 'unknown', superseded: true, proof: 'audit-unavailable' };
    }
  }
  return { kind: 'conflict' };
}

export function adminAuditReader(readDb: Firestore): NonNullable<ReconcileInput['readAudit']> {
  return (auditId) => getOrganizationAuditFromServer(readDb, auditId);
}

export interface TrackedSaveInput extends OwnershipChecks {
  actor: OrganizationActor;
  writeDb: Firestore;
  readDb: Firestore;
  attempt: WriteAttempt;
  evidence: { id: string; record: EvidenceInput } | null;
  /** Runs the B4 transaction for the target with this attempt's reserved audit id. */
  write: (auditId: string) => Promise<void>;
  readTarget: () => Promise<TargetRevision | null>;
  readAudit?: ReconcileInput['readAudit'];
  /** Synchronous journal hooks, called only while the operation still owns its state. */
  journal: {
    evidenceAppended: () => void;
    /** Persist exactly these audit ids (the admitted attempt) before the target write starts. */
    targetWriteStarting: (auditIds: readonly string[]) => void;
  };
  faults?: SaveFaults;
}

const MISMATCH_MESSAGE =
  'That evidence id already exists with different immutable metadata. Reserve a new id or record a superseding locator.';

type Admission = { kind: 'admitted'; attempt: WriteAttempt } | { kind: 'settled'; result: TrackedSaveResult };

/**
 * A distinct attempt beyond `MAX_JOURNAL_ATTEMPTS` is admitted only after the earlier attempts are
 * reconciled: proven not committed, the journal restarts with this attempt alone; otherwise the
 * proven outcome is reported, or the attempt is refused while proof is unavailable. Runs before any
 * evidence or target side effect, so a refusal writes nothing.
 */
async function admitAttempt(input: TrackedSaveInput, auditId: string): Promise<Admission> {
  if (input.attempt.auditIds.length <= MAX_JOURNAL_ATTEMPTS) return { kind: 'admitted', attempt: input.attempt };
  const outcome = await reconcileWriteAttempt({
    attempt: { ...input.attempt, auditIds: input.attempt.auditIds.slice(0, -1) },
    actorUid: input.actor.uid,
    readTarget: input.readTarget,
    readAudit: input.readAudit,
    faults: input.faults,
  });
  if (!(await input.owns())) return { kind: 'settled', result: { kind: 'abandoned' } };
  switch (outcome.kind) {
    case 'not-committed':
      return { kind: 'admitted', attempt: { ...input.attempt, auditIds: [auditId] } };
    case 'committed':
    case 'committed-then-changed':
      return { kind: 'settled', result: { kind: 'committed-earlier', auditId: outcome.auditId } };
    case 'conflict':
      return { kind: 'settled', result: { kind: 'conflict' } };
    case 'unknown':
      return {
        kind: 'settled',
        result: journalRetainable(outcome)
          ? { kind: 'journal-full', superseded: outcome.superseded, proof: outcome.proof }
          : { kind: 'unknown', superseded: outcome.superseded, proof: outcome.proof, error: null },
      };
  }
}

export async function executeTrackedSave(input: TrackedSaveInput): Promise<TrackedSaveResult> {
  const auditId = input.attempt.auditIds[input.attempt.auditIds.length - 1];
  if (!auditId) throw new Error('A tracked save needs a reserved audit id.');
  const faults = input.faults ?? {};

  const admission = await admitAttempt(input, auditId);
  if (admission.kind === 'settled') return admission.result;
  const attempt = admission.attempt;

  if (input.evidence) {
    try {
      await faults.beforeEvidenceAppend?.();
      await recordEvidence(input.writeDb, input.actor, input.evidence.record, input.evidence.id);
      await faults.afterEvidenceAppend?.();
    } catch (error) {
      if (!(await input.owns())) return { kind: 'abandoned' };
      if (error instanceof OrganizationValidationError) return { kind: 'evidence-rejected', error };
      const read = await readEvidenceAttemptConfirmed(input.readDb, input.evidence.id, input.attempt.target, input, faults);
      if (read.kind === 'abandoned') return read;
      if (read.kind === 'absent') return { kind: 'evidence-not-recorded', error };
      if (read.kind !== 'found') return { kind: 'evidence-unverified', error };
      if (!evidencePayloadMatches(read.record, input.evidence.record)) {
        return { kind: 'evidence-rejected', error: new OrganizationValidationError([MISMATCH_MESSAGE]) };
      }
    }
    if (!(await input.owns())) return { kind: 'abandoned' };
    input.journal.evidenceAppended();
  }

  if (!(await input.owns())) return { kind: 'abandoned' };
  input.journal.targetWriteStarting(attempt.auditIds);
  let writeError: unknown = null;
  try {
    await faults.beforeTargetWrite?.();
    await input.write(auditId);
    await faults.afterTargetWrite?.();
  } catch (error) {
    writeError = error ?? new Error('The write failed.');
  }
  if (!(await input.owns())) return { kind: 'abandoned' };
  if (writeError === null) return { kind: 'committed', auditId };

  const outcome = await reconcileWriteAttempt({
    attempt,
    actorUid: input.actor.uid,
    readTarget: input.readTarget,
    readAudit: input.readAudit,
    faults,
  });
  if (!(await input.owns())) return { kind: 'abandoned' };
  // A validation error proves only that this invocation did not write. An earlier invocation of the
  // same journal (including an identical retry's first send) may still have committed, so only a
  // reconciled outcome may settle the journal.
  const validation = writeError instanceof OrganizationValidationError;
  switch (outcome.kind) {
    case 'committed':
      return outcome.auditId === auditId ? { kind: 'committed', auditId } : { kind: 'committed-earlier', auditId: outcome.auditId };
    case 'committed-then-changed':
      return outcome.auditId === auditId ? outcome : { kind: 'committed-earlier', auditId: outcome.auditId };
    case 'not-committed':
      return validation ? { kind: 'rejected', error: writeError } : { kind: 'not-committed', error: writeError };
    case 'conflict':
      return validation ? { kind: 'rejected', error: writeError } : { kind: 'conflict' };
    case 'unknown':
      return validation
        ? { kind: 'rejected-unresolved', superseded: outcome.superseded, proof: outcome.proof, error: writeError }
        : { kind: 'unknown', superseded: outcome.superseded, proof: outcome.proof, error: writeError };
  }
}

export type EvidenceRecoveryResult =
  | { kind: 'abandoned' }
  /** Authoritatively read; safe to show. */
  | { kind: 'restored'; record: OrganizationEvidenceRecord & { id: string } }
  /** The target already links this evidence; the attempt is complete. */
  | { kind: 'linked' }
  /** Never written; the reserved id stays reusable for an identical retry. */
  | { kind: 'absent' }
  /** The id names another record; it cannot belong to this attempt. */
  | { kind: 'foreign' }
  /** Transient failure; keep the opaque reference and show nothing unverified. */
  | { kind: 'unverified'; error: unknown };

/** Recover one reserved evidence attempt regardless of whether the local committed hint was set. */
export async function recoverEvidenceAttempt(input: OwnershipChecks & {
  readDb: Firestore;
  evidenceId: string;
  target: TrackedTarget;
  readTarget: () => Promise<TargetRevision | null>;
  faults?: SaveFaults;
}): Promise<EvidenceRecoveryResult> {
  const read = await readEvidenceAttemptConfirmed(input.readDb, input.evidenceId, input.target, input, input.faults);
  if (read.kind === 'abandoned') return read;
  if (read.kind === 'absent') return { kind: 'absent' };
  if (read.kind === 'foreign') return { kind: 'foreign' };
  if (read.kind !== 'found') return { kind: 'unverified', error: read.error };
  let target: TargetRevision | null;
  try {
    await input.faults?.beforeTargetRead?.();
    target = await input.readTarget();
  } catch (error) {
    if (!(await input.owns())) return { kind: 'abandoned' };
    return { kind: 'unverified', error };
  }
  if (!(await input.owns())) return { kind: 'abandoned' };
  if (target?.evidenceId === input.evidenceId) return { kind: 'linked' };
  return { kind: 'restored', record: read.record };
}
