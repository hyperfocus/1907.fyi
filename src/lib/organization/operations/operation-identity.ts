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

import type { CommitOutcome, TrackedSaveResult, TrackedTarget } from './save-lifecycle';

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
  /** The current draft is exactly the committed operation: report success and clear its references. */
  | { kind: 'current-committed'; auditId: string; evidenceId: string | null }
  | { kind: 'not-committed' }
  /**
   * Report without success. `evidenceId` names the only evidence reference that may be cleared
   * (the current operation's own, after it committed and the record moved on); otherwise null.
   */
  | { kind: 'report'; result: Exclude<TrackedSaveResult, { kind: 'abandoned' }>; evidenceId: string | null };

/**
 * Decide what a background reconciliation may do. A commit confirms the draft only when the committed
 * audit id is the current operation and the draft still describes exactly that operation. A commit by
 * any earlier operation is an earlier commit and leaves the current draft's references alone.
 */
export function settleBackgroundOutcome(
  outcome: CommitOutcome,
  context: { operation: SaveOperation | null; draftMatches: (auditId: string) => boolean },
): BackgroundDecision {
  switch (outcome.kind) {
    case 'not-committed':
      return { kind: 'not-committed' };
    case 'committed':
    case 'committed-then-changed': {
      const operation = context.operation;
      const current = operation?.auditId === outcome.auditId && context.draftMatches(outcome.auditId);
      if (!current || !operation) {
        return { kind: 'report', result: { kind: 'committed-earlier', auditId: outcome.auditId }, evidenceId: null };
      }
      if (outcome.kind === 'committed') {
        return { kind: 'current-committed', auditId: outcome.auditId, evidenceId: operation.evidenceId };
      }
      return { kind: 'report', result: outcome, evidenceId: operation.evidenceId };
    }
    case 'conflict':
      return { kind: 'report', result: outcome, evidenceId: null };
    case 'unknown':
      return { kind: 'report', result: { kind: 'unknown', superseded: true, error: null }, evidenceId: null };
  }
}
