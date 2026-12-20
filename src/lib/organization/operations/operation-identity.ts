/**
 * Immutable save-operation identity for the B5a group and Trustee forms. Pure and DOM-free.
 *
 * An operation is the complete normalized persistence intent of one save, computed after reserved
 * ids are resolved: the account, the target, the base revision and base audit, the target write
 * payload, the reason and review intent, and the evidence append (resolved id, immutable payload,
 * original predecessor). Two saves are the same operation only when every part is equal, so an
 * identical retry reuses its audit id and any other change gets a new one. Visible form values are
 * not an identity: a new evidence id or predecessor with the same visible text is a new operation.
 *
 * Identity keys contain private draft text. They live only in memory and are never written to
 * browser storage; the persisted journal holds opaque ids and versions only.
 */

import { journalRetainable, type CommitOutcome, type TrackedSaveResult, type TrackedTarget } from './save-lifecycle';

export interface EvidenceIntent {
  /** The resolved, reserved evidence id. */
  id: string;
  /** The immutable evidence payload, including its original predecessor. */
  record: {
    groupId: string | null;
    targetType: string;
    targetId: string;
    kind: string;
    locator: string;
    observedDate: string;
    reviewBy: string | null;
    supersedesEvidenceId: string | null;
  };
}

export interface SaveIntent {
  accountUid: string;
  target: TrackedTarget;
  baseVersion: number | null;
  baseAuditId: string | null;
  /** The normalized target write payload, with the resolved evidence id. */
  payload: Readonly<Record<string, unknown>>;
  reasonCode: string;
  /** Verification and publication intent. */
  review: Readonly<Record<string, unknown>>;
  evidence: EvidenceIntent | null;
}

export interface SaveOperation {
  readonly key: string;
  readonly auditId: string;
  readonly target: TrackedTarget;
  readonly baseVersion: number | null;
  readonly evidenceId: string | null;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([key, child]) => [key, canonical(child)]));
  }
  return value === undefined ? null : value;
}

/** A stable key: equal exactly when the normalized persistence intents are equal. */
export function operationKeyOf(intent: SaveIntent): string {
  return JSON.stringify(
    canonical({
      v: 1,
      accountUid: intent.accountUid,
      target: intent.target,
      baseVersion: intent.baseVersion,
      baseAuditId: intent.baseAuditId,
      payload: intent.payload,
      reasonCode: intent.reasonCode,
      review: intent.review,
      evidence: intent.evidence,
    }),
  );
}

/** Reuse the previous operation only when the intent is identical; otherwise reserve a new audit id. */
export function resolveSaveOperation(
  previous: SaveOperation | null,
  intent: SaveIntent,
  reserveAuditId: () => string,
): SaveOperation {
  const key = operationKeyOf(intent);
  if (previous && previous.key === key) return previous;
  return Object.freeze({
    key,
    auditId: reserveAuditId(),
    target: Object.freeze({ ...intent.target }),
    baseVersion: intent.baseVersion,
    evidenceId: intent.evidence?.id ?? null,
  });
}

/** True only when the draft describes exactly this operation. */
export function intentMatchesOperation(operation: SaveOperation | null, intent: SaveIntent | null): boolean {
  return Boolean(operation && intent && operation.key === operationKeyOf(intent));
}

export type BackgroundDecision =
  /** A retryable read failure on the target: change nothing and keep the journal. */
  | { kind: 'retry' }
  /** Proven not committed: the journal may go; the draft stays. */
  | { kind: 'not-committed' }
  /**
   * The current operation committed, the draft still describes exactly it, and the live draft is
   * still owned by it: report success, clear its references and replace the draft.
   */
  | { kind: 'current-committed'; auditId: string; evidenceId: string | null }
  /**
   * Report without replacing the draft. `evidenceId` names the only evidence reference that may be
   * cleared (the current operation's own, after it committed); `clearJournal` is false while the
   * proof is still retryable; `ownCommit` is true when this account's current operation committed.
   */
  | {
      kind: 'report';
      result: Exclude<TrackedSaveResult, { kind: 'abandoned' }>;
      evidenceId: string | null;
      clearJournal: boolean;
      ownCommit: boolean;
    };

/**
 * Decide what a background reconciliation may do. Three independent questions are answered
 * separately: the persistence identity (is the committed audit id the current operation, and does the
 * draft still describe exactly it), live draft ownership (has the form been edited or replaced since
 * that operation claimed it), and the authoritative outcome (is the result proven, or retryable).
 * Only all three together authorize replacing the draft. A commit by an earlier operation never
 * confirms the current one, and a retryable unknown never discards the journal.
 */
export function settleBackgroundOutcome(
  outcome: CommitOutcome,
  context: { operation: SaveOperation | null; draftMatches: (auditId: string) => boolean; draftOwned: boolean },
): BackgroundDecision {
  switch (outcome.kind) {
    case 'not-committed':
      return { kind: 'not-committed' };
    case 'committed':
    case 'committed-then-changed': {
      const operation = context.operation;
      if (!operation || operation.auditId !== outcome.auditId) {
        return {
          kind: 'report',
          result: { kind: 'committed-earlier', auditId: outcome.auditId },
          evidenceId: null,
          clearJournal: true,
          ownCommit: false,
        };
      }
      const owned = context.draftOwned && context.draftMatches(outcome.auditId);
      if (outcome.kind === 'committed' && owned) {
        return { kind: 'current-committed', auditId: outcome.auditId, evidenceId: operation.evidenceId };
      }
      return {
        kind: 'report',
        result: outcome.kind === 'committed' ? { kind: 'committed-draft-changed', auditId: outcome.auditId } : outcome,
        evidenceId: operation.evidenceId,
        clearJournal: true,
        ownCommit: true,
      };
    }
    case 'conflict':
      return { kind: 'report', result: outcome, evidenceId: null, clearJournal: true, ownCommit: false };
    case 'unknown':
      if (!outcome.superseded) return { kind: 'retry' };
      return {
        kind: 'report',
        result: { kind: 'unknown', superseded: true, proof: outcome.proof, error: null },
        evidenceId: null,
        clearJournal: !journalRetainable(outcome),
        ownCommit: false,
      };
  }
}
