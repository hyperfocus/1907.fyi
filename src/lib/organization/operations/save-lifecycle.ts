/**
 * B5a save lifecycle for the group configuration and Trustee settings forms. Pure and DOM-free.
 *
 * Identities kept apart (see docs/ORGANIZATION.md, "B5a save lifecycle"):
 * - authorization identity: uid + access fingerprint + epoch (admin-organization-shared)
 * - permission lookup generation: only the newest lookup may settle (admin-organization-shared)
 * - target identity and revision: `TrackedTarget` + `TargetRevision` (version, lastAuditId)
 * - save attempt identity: a reserved audit id that the B4 transaction writes to `lastAuditId`
 * - draft ownership and async operation ownership: form lifecycle tickets
 * - evidence persistence: a reserved evidence id behind an opaque recovery reference
 * - authoritative commit outcome: `CommitOutcome`, never inferred from a version increase alone
 * - recovery state: `SaveState` and the persisted `PendingWriteRef`
 */

export type TrackedTargetType = 'group' | 'settings';

export interface TrackedTarget {
  targetType: TrackedTargetType;
  targetId: string;
  groupId: string | null;
}

export interface TargetRevision {
  version: number;
  lastAuditId: string;
  evidenceId: string | null;
}

/**
 * One logical save from one base revision. `auditIds` lists every audit id this form has sent from
 * that base; the last entry is the current attempt. A retry of an identical draft reuses its id.
 */
export interface WriteAttempt {
  target: TrackedTarget;
  baseVersion: number | null;
  baseAuditId: string | null;
  auditIds: readonly string[];
}

/**
 * Why an outcome is unknown. Only the first two are retryable: the journal that names the attempt is
 * kept so a later read can still prove the result. The others cannot improve for this account.
 * - `target-unavailable`: the target could not be read.
 * - `audit-unavailable`: an authorized audit read failed; the proof may still be read later.
 * - `audit-restricted`: this account may not read audits (delegates), so a later revision hides it.
 * - `revision-ambiguous`: the target carries our audit id at an unexpected revision.
 */
export type UnknownProof = 'target-unavailable' | 'audit-unavailable' | 'audit-restricted' | 'revision-ambiguous';

export type CommitOutcome =
  | { kind: 'committed'; auditId: string }
  | { kind: 'committed-then-changed'; auditId: string }
  | { kind: 'not-committed' }
  | { kind: 'conflict' }
  | { kind: 'unknown'; superseded: boolean; proof: UnknownProof };

/** True when the outcome is unresolved but a later read may still resolve it; keep its journal. */
export function journalRetainable(outcome: CommitOutcome): boolean {
  return outcome.kind === 'unknown' && (outcome.proof === 'target-unavailable' || outcome.proof === 'audit-unavailable');
}

export type TargetClassification = CommitOutcome | { kind: 'needs-audit-proof' };

export function committedVersionOf(attempt: Pick<WriteAttempt, 'baseVersion'>): number {
  return (attempt.baseVersion ?? 0) + 1;
}

/**
 * Classify a fresh server read of the target against one attempt. Only a `lastAuditId` this form
 * reserved proves ownership. A revision that moved past the attempt's own revision needs the audit
 * record itself before anything can be concluded.
 */
export function classifyTargetRevision(attempt: WriteAttempt, target: TargetRevision | null): TargetClassification {
  const committedVersion = committedVersionOf(attempt);
  if (!target) return attempt.baseVersion === null ? { kind: 'not-committed' } : { kind: 'conflict' };
  if (attempt.auditIds.includes(target.lastAuditId)) {
    return target.version === committedVersion
      ? { kind: 'committed', auditId: target.lastAuditId }
      : { kind: 'unknown', superseded: true, proof: 'revision-ambiguous' };
  }
  if (
    attempt.baseVersion !== null &&
    target.version === attempt.baseVersion &&
    target.lastAuditId === attempt.baseAuditId
  ) {
    return { kind: 'not-committed' };
  }
  // Another audit owns the revision this attempt would have produced, so this attempt did not commit.
  if (target.version === committedVersion) return { kind: 'conflict' };
  if (target.version > committedVersion) return { kind: 'needs-audit-proof' };
  return { kind: 'conflict' };
}

export interface AuditEvidence {
  byUid: string;
  targetType: string;
  targetId: string;
  beforeVersion: number | null;
  afterVersion: number;
}

/** True when an audit record proves that `uid` committed this attempt's revision of this target. */
export function auditProvesAttempt(audit: AuditEvidence, attempt: WriteAttempt, uid: string): boolean {
  return (
    audit.byUid === uid &&
    audit.targetType === attempt.target.targetType &&
    audit.targetId === attempt.target.targetId &&
    (audit.beforeVersion ?? null) === attempt.baseVersion &&
    audit.afterVersion === committedVersionOf(attempt)
  );
}

/**
 * Distinct unresolved attempts one journal may name. A new distinct attempt beyond this is admitted
 * only after the earlier ones are reconciled (see `executeTrackedSave`); none is ever evicted.
 */
export const MAX_JOURNAL_ATTEMPTS = 8;

/**
 * Accumulate audit ids sent from one base revision so a later read can recognise any of them. Only
 * the last id is the current operation; a commit by an earlier id is reported as an earlier
 * operation, never as the current one (see `operation-identity.ts`). Nothing is dropped: a result
 * longer than `MAX_JOURNAL_ATTEMPTS` must pass admission before it is journalled. A journal from
 * another base must already have been settled by the caller.
 */
export function mergeAttemptAuditIds(
  stored: Pick<WriteAttempt, 'baseVersion' | 'auditIds'> | null,
  baseVersion: number | null,
  auditId: string,
): string[] {
  const earlier = stored && stored.baseVersion === baseVersion ? stored.auditIds.filter((id) => id !== auditId) : [];
  return [...earlier, auditId];
}

// ---------------------------------------------------------------------------------------------
// Read failures

export type ReadFailure = 'retryable' | 'denied';

const DENIED_CODES = new Set(['permission-denied', 'unauthenticated']);

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code.replace(/^firestore\//, '') : undefined;
}

/**
 * A denied read may mean access was lost, or, for delegated evidence reads, that the document does
 * not exist (the rule reads `resource.data`). Callers confirm access before acting on a denial.
 * Everything else, including transport failures without a code, is retryable and destroys nothing.
 */
export function classifyReadFailure(error: unknown): ReadFailure {
  const code = errorCode(error);
  return code && DENIED_CODES.has(code) ? 'denied' : 'retryable';
}

// ---------------------------------------------------------------------------------------------
// Evidence attempts

/** Keep a stored attempt's original predecessor, including an explicit null. */
export function evidencePredecessorId(
  existingPending: { supersedesEvidenceId: string | null } | null | undefined,
  loadedEvidenceId: string | null | undefined,
): string | null {
  if (existingPending) return existingPending.supersedesEvidenceId;
  return loadedEvidenceId ?? null;
}

/** An evidence record never supersedes itself; the original predecessor is kept instead. */
export function safeEvidencePredecessor(pendingId: string, predecessor: string | null): string | null {
  return predecessor === pendingId ? null : predecessor;
}

// ---------------------------------------------------------------------------------------------
// Form save state

export type SaveState =
  | 'idle'
  | 'loading'
  | 'saving'
  | 'conflict'
  | 'outcome-unknown'
  | 'recovery-unverified'
  | 'access-lost';

export type SaveEvent =
  | 'load-start'
  | 'loaded'
  | 'save-start'
  | 'committed'
  | 'rejected'
  | 'conflict'
  | 'unknown'
  | 'recovery-retryable'
  | 'recovered'
  | 'cleared'
  | 'access-lost';

const TRANSITIONS: Record<SaveState, Partial<Record<SaveEvent, SaveState>>> = {
  idle: {
    'load-start': 'loading',
    'save-start': 'saving',
    'recovery-retryable': 'recovery-unverified',
    unknown: 'outcome-unknown',
    conflict: 'conflict',
    recovered: 'idle',
    cleared: 'idle',
  },
  loading: {
    'load-start': 'loading',
    loaded: 'idle',
    'recovery-retryable': 'recovery-unverified',
    unknown: 'outcome-unknown',
    conflict: 'conflict',
    recovered: 'loading',
    cleared: 'loading',
  },
  saving: {
    committed: 'idle',
    rejected: 'idle',
    conflict: 'conflict',
    unknown: 'outcome-unknown',
    'recovery-retryable': 'recovery-unverified',
  },
  conflict: {
    'load-start': 'loading',
    cleared: 'conflict',
    recovered: 'conflict',
  },
  'outcome-unknown': {
    'load-start': 'loading',
    'save-start': 'saving',
    recovered: 'idle',
    committed: 'idle',
    conflict: 'conflict',
    unknown: 'outcome-unknown',
    cleared: 'outcome-unknown',
  },
  'recovery-unverified': {
    'load-start': 'loading',
    recovered: 'idle',
    'recovery-retryable': 'recovery-unverified',
    cleared: 'idle',
    conflict: 'conflict',
    unknown: 'outcome-unknown',
  },
  'access-lost': {
    'load-start': 'loading',
  },
};

/** The next state, or null when the event is not legal in the current state. Access loss always wins. */
export function transitionSaveState(state: SaveState, event: SaveEvent): SaveState | null {
  if (event === 'access-lost') return 'access-lost';
  return TRANSITIONS[state][event] ?? null;
}

/** Saving is refused while another write is in flight, after a conflict, or before recovery is verified. */
export function saveAllowedIn(state: SaveState): boolean {
  return state === 'idle' || state === 'outcome-unknown';
}

// ---------------------------------------------------------------------------------------------
// Tracked save results

export type TrackedSaveResult =
  | { kind: 'abandoned' }
  | { kind: 'evidence-rejected'; error: unknown }
  | { kind: 'evidence-not-recorded'; error: unknown }
  | { kind: 'evidence-unverified'; error: unknown }
  | { kind: 'rejected'; error: unknown }
  | { kind: 'not-committed'; error: unknown }
  | { kind: 'committed'; auditId: string }
  | { kind: 'committed-earlier'; auditId: string }
  /** This operation committed, but the live draft no longer belongs to it: keep the draft. */
  | { kind: 'committed-draft-changed'; auditId: string }
  | { kind: 'committed-then-changed'; auditId: string }
  | { kind: 'conflict' }
  | { kind: 'unknown'; superseded: boolean; proof: UnknownProof; error: unknown }
  /**
   * This invocation was refused by validation, but whether an earlier journalled attempt committed
   * is still unproven. The refusal is shown; the journal is kept.
   */
  | { kind: 'rejected-unresolved'; superseded: boolean; proof: UnknownProof; error: unknown }
  /**
   * The journal already names `MAX_JOURNAL_ATTEMPTS` unresolved attempts and they could not be
   * reconciled, so this distinct attempt was refused before any evidence or target write.
   */
  | { kind: 'journal-full'; superseded: boolean; proof: UnknownProof };

export interface SavePresentation {
  event: SaveEvent;
  tone: 'success' | 'error' | 'warning';
  /** Null when the caller shows the underlying validation message. */
  message: string | null;
  /** The draft no longer matches the server record; Save stays blocked until reload. */
  markStale: boolean;
  /** Reload the authoritative record into the form (only after this draft committed). */
  reload: boolean;
  /** The reserved evidence attempt is linked or provably unused, so its recovery reference may go. */
  clearEvidenceRef: boolean;
  /** The persisted write attempt has an authoritative outcome and may go. */
  clearWriteRef: boolean;
}

export interface SaveNouns {
  /** "group" or "Trustee settings" */
  subject: string;
  /** "Group saved." */
  saved: string;
  stale: string;
}

/** One mapping from authoritative result to UI and recovery effects, shared by both forms. */
export function presentSaveResult(result: Exclude<TrackedSaveResult, { kind: 'abandoned' }>, nouns: SaveNouns): SavePresentation {
  const base = { markStale: false, reload: false, clearEvidenceRef: false, clearWriteRef: true };
  switch (result.kind) {
    case 'committed':
      return { ...base, event: 'committed', tone: 'success', message: nouns.saved, reload: true, clearEvidenceRef: true };
    case 'committed-then-changed':
      return {
        ...base,
        event: 'conflict',
        tone: 'warning',
        message: `Your ${nouns.subject} save was applied, and the record has changed again since. Reload to see the latest version.`,
        markStale: true,
        clearEvidenceRef: true,
      };
    case 'committed-earlier':
      return {
        ...base,
        event: 'conflict',
        tone: 'warning',
        message: `An earlier attempt of this ${nouns.subject} save was applied, but your current edits were not. They are kept here; reload to review the saved version before saving again.`,
        markStale: true,
      };
    case 'committed-draft-changed':
      return {
        ...base,
        event: 'conflict',
        tone: 'warning',
        message: `Your earlier ${nouns.subject} save was applied, but newer edits in this form were not. They are kept here; reload to review the saved version before saving them.`,
        markStale: true,
        clearEvidenceRef: true,
      };
    case 'conflict':
      return { ...base, event: 'conflict', tone: 'error', message: nouns.stale, markStale: true };
    case 'not-committed':
      return {
        ...base,
        event: 'rejected',
        tone: 'error',
        message: `The ${nouns.subject} save did not reach the server. Your draft is kept; save again to retry.`,
      };
    case 'rejected':
      return { ...base, event: 'rejected', tone: 'error', message: null };
    case 'unknown':
      return {
        ...base,
        event: result.superseded ? 'conflict' : 'unknown',
        tone: 'error',
        message: !result.superseded
          ? `The ${nouns.subject} save outcome is unknown. Your draft is kept; retry the identical attempt or reload once the connection recovers.`
          : result.proof === 'audit-unavailable'
            ? `The ${nouns.subject} changed again before this save could be confirmed, and its audit record could not be read yet. Your draft is kept and the outcome will be checked again; reload to review the latest version.`
            : `The ${nouns.subject} changed again before this save could be confirmed. Your draft is kept; reload to review the latest version.`,
        markStale: result.superseded,
        clearWriteRef: false,
      };
    case 'rejected-unresolved':
      return {
        ...base,
        event: result.superseded ? 'conflict' : 'unknown',
        tone: 'error',
        message: `This attempt was refused, and whether an earlier attempt of this ${nouns.subject} save was applied could not be confirmed yet. Your draft and its recovery are kept; it will be checked again, or reload once the connection recovers.`,
        markStale: result.superseded,
        clearWriteRef: false,
      };
    case 'journal-full':
      return {
        ...base,
        event: result.superseded ? 'conflict' : 'unknown',
        tone: 'error',
        message: `Too many earlier attempts of this ${nouns.subject} save are still unconfirmed, so this one was not sent. Your draft is kept; save again once the connection recovers so the earlier attempts can be confirmed first.`,
        markStale: result.superseded,
        clearWriteRef: false,
      };
    case 'evidence-rejected':
      return { ...base, event: 'rejected', tone: 'error', message: null, clearWriteRef: false };
    case 'evidence-not-recorded':
      return {
        ...base,
        event: 'rejected',
        tone: 'error',
        message: `The evidence locator was not recorded. Your draft and its reserved attempt are kept; save again to retry.`,
        clearWriteRef: false,
      };
    case 'evidence-unverified':
      return {
        ...base,
        event: 'recovery-retryable',
        tone: 'warning',
        message: `Evidence recording could not be confirmed. The reserved attempt is kept; use “Retry identical evidence attempt” once the connection recovers.`,
        clearWriteRef: false,
      };
  }
}
