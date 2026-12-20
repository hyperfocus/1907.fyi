/**
 * Pure B5a save/revalidation helpers. Authorization identity, lookup generation, and
 * save-attempt ownership stay separate so a same-access poll cannot abandon a valid save
 * or infer a self-superseding predecessor from a newly linked target.
 */

export type SaveReconcileKind = 'committed' | 'evidence-only' | 'unchanged' | 'conflict';

export type SaveLifecycleState =
  | 'idle'
  | 'dirty'
  | 'saving-evidence'
  | 'saving-target'
  | 'authorization-checking'
  | 'completed'
  | 'incomplete'
  | 'reconciled'
  | 'stale-conflict'
  | 'access-lost';

/** Keep a stored attempt's original predecessor, including an explicit null. */
export function evidencePredecessorId(
  existingPending: { supersedesEvidenceId: string | null } | null | undefined,
  loadedEvidenceId: string | null | undefined,
): string | null {
  if (existingPending) return existingPending.supersedesEvidenceId;
  return loadedEvidenceId ?? null;
}

export function classifyTargetSaveOutcome(input: {
  previousVersion: number | null;
  previousEvidenceId: string | null;
  pendingEvidenceId: string | null;
  targetVersion: number | null;
  targetEvidenceId: string | null;
}): SaveReconcileKind {
  const previousVersion = input.previousVersion ?? 0;
  if (input.targetVersion == null) {
    return input.pendingEvidenceId ? 'evidence-only' : 'unchanged';
  }
  if (input.pendingEvidenceId && input.targetEvidenceId === input.pendingEvidenceId) {
    return 'committed';
  }
  if (!input.pendingEvidenceId && input.targetVersion === previousVersion + 1) {
    return 'committed';
  }
  if (input.targetVersion === previousVersion && input.targetEvidenceId === input.previousEvidenceId) {
    return input.pendingEvidenceId ? 'evidence-only' : 'unchanged';
  }
  if (input.targetVersion > previousVersion) return 'conflict';
  return input.pendingEvidenceId ? 'evidence-only' : 'unchanged';
}

export function nextSaveLifecycleState(
  current: SaveLifecycleState,
  event:
    | 'edit'
    | 'submit'
    | 'evidence-committed'
    | 'target-started'
    | 'target-committed'
    | 'auth-check-started'
    | 'auth-same'
    | 'auth-lost'
    | 'reconcile-committed'
    | 'reconcile-incomplete'
    | 'stale'
    | 'abandon',
): SaveLifecycleState {
  if (event === 'auth-lost' || event === 'abandon') return 'access-lost';
  if (event === 'auth-check-started' && current !== 'access-lost') return 'authorization-checking';
  if (event === 'auth-same') {
    if (current === 'authorization-checking') return 'saving-target';
    return current;
  }
  if (event === 'stale') return 'stale-conflict';
  if (event === 'edit' && (current === 'idle' || current === 'completed' || current === 'reconciled')) return 'dirty';
  if (event === 'submit' && (current === 'idle' || current === 'dirty' || current === 'incomplete')) {
    return 'saving-evidence';
  }
  if (event === 'evidence-committed' && current === 'saving-evidence') return 'saving-target';
  if (event === 'target-started' && (current === 'saving-evidence' || current === 'dirty')) return 'saving-target';
  if (event === 'target-committed' && current === 'saving-target') return 'completed';
  if (event === 'reconcile-committed') return 'reconciled';
  if (event === 'reconcile-incomplete') return 'incomplete';
  return current;
}
