import { describe, expect, it } from 'vitest';
import {
  auditProvesAttempt,
  classifyReadFailure,
  classifyTargetRevision,
  evidencePredecessorId,
  journalRetainable,
  MAX_JOURNAL_ATTEMPTS,
  mergeAttemptAuditIds,
  presentSaveResult,
  safeEvidencePredecessor,
  saveAllowedIn,
  transitionSaveState,
  type SaveEvent,
  type SaveState,
  type WriteAttempt,
} from '../src/lib/organization/operations/save-lifecycle';
import {
  intentMatchesOperation,
  operationKeyOf,
  resolveSaveOperation,
  settleBackgroundOutcome,
  type SaveIntent,
} from '../src/lib/organization/operations/operation-identity';
import {
  detachedLeftDraftStale,
  FormLifecycle,
  reserveAuditId,
  reserveEvidenceId,
  saveResultMessage,
} from '../src/scripts/admin-organization-form-lifecycle';
import type { OrganizationAccessSnapshot } from '../src/scripts/admin-organization-shared';

const GROUP = { targetType: 'group' as const, targetId: 'g1', groupId: 'g1' };

function attempt(overrides: Partial<WriteAttempt> = {}): WriteAttempt {
  return { target: GROUP, baseVersion: 3, baseAuditId: 'oa_base0000', auditIds: ['oa_mine0001'], ...overrides };
}

const NOUNS = { subject: 'group', saved: 'Group saved.', stale: 'Stale.' };

describe('B5a evidence predecessors', () => {
  it('keeps a stored null predecessor instead of inferring the newly linked target id', () => {
    expect(evidencePredecessorId({ supersedesEvidenceId: null }, 'ev_linked')).toBeNull();
    expect(evidencePredecessorId({ supersedesEvidenceId: 'ev_original' }, 'ev_linked')).toBe('ev_original');
    expect(evidencePredecessorId(null, 'ev_loaded')).toBe('ev_loaded');
    expect(evidencePredecessorId(undefined, null)).toBeNull();
  });

  it('never lets an evidence attempt supersede itself', () => {
    expect(safeEvidencePredecessor('ev_a', 'ev_a')).toBeNull();
    expect(safeEvidencePredecessor('ev_a', 'ev_b')).toBe('ev_b');
    expect(safeEvidencePredecessor('ev_a', null)).toBeNull();
  });
});

describe('B5a commit classification', () => {
  it('confirms success only when the target carries this attempt’s audit id at its own revision', () => {
    expect(classifyTargetRevision(attempt(), { version: 4, lastAuditId: 'oa_mine0001', evidenceId: null })).toEqual({
      kind: 'committed',
      auditId: 'oa_mine0001',
    });
  });

  it('treats a revision increase by another audit as a conflict, never as success (finding 1)', () => {
    expect(classifyTargetRevision(attempt(), { version: 4, lastAuditId: 'oa_other001', evidenceId: 'ev_1' })).toEqual({
      kind: 'conflict',
    });
  });

  it('reports an unchanged base as not committed', () => {
    expect(classifyTargetRevision(attempt(), { version: 3, lastAuditId: 'oa_base0000', evidenceId: null })).toEqual({
      kind: 'not-committed',
    });
  });

  it('needs the audit record when the target moved past this attempt’s revision', () => {
    expect(classifyTargetRevision(attempt(), { version: 6, lastAuditId: 'oa_other001', evidenceId: null })).toEqual({
      kind: 'needs-audit-proof',
    });
  });

  it('recognises any earlier attempt id from the same base', () => {
    const a = attempt({ auditIds: ['oa_first001', 'oa_second02'] });
    expect(classifyTargetRevision(a, { version: 4, lastAuditId: 'oa_first001', evidenceId: null })).toEqual({
      kind: 'committed',
      auditId: 'oa_first001',
    });
  });

  it('handles creates: a missing target did not commit', () => {
    const create = attempt({ baseVersion: null, baseAuditId: null });
    expect(classifyTargetRevision(create, null)).toEqual({ kind: 'not-committed' });
    expect(classifyTargetRevision(create, { version: 1, lastAuditId: 'oa_mine0001', evidenceId: null })).toEqual({
      kind: 'committed',
      auditId: 'oa_mine0001',
    });
    expect(classifyTargetRevision(create, { version: 1, lastAuditId: 'oa_other001', evidenceId: null })).toEqual({
      kind: 'conflict',
    });
  });

  it('our audit id at an unexpected revision is ambiguous, never success', () => {
    expect(classifyTargetRevision(attempt(), { version: 6, lastAuditId: 'oa_mine0001', evidenceId: null })).toEqual({
      kind: 'unknown',
      superseded: true,
      proof: 'revision-ambiguous',
    });
  });

  it('a deleted target after an update is a conflict', () => {
    expect(classifyTargetRevision(attempt(), null)).toEqual({ kind: 'conflict' });
  });

  it('accepts audit proof only from the same actor, target and revision step', () => {
    const audit = { byUid: 'u1', targetType: 'group', targetId: 'g1', beforeVersion: 3, afterVersion: 4 };
    expect(auditProvesAttempt(audit, attempt(), 'u1')).toBe(true);
    expect(auditProvesAttempt(audit, attempt(), 'u2')).toBe(false);
    expect(auditProvesAttempt({ ...audit, targetId: 'g2' }, attempt(), 'u1')).toBe(false);
    expect(auditProvesAttempt({ ...audit, beforeVersion: 4, afterVersion: 5 }, attempt(), 'u1')).toBe(false);
  });
});

function intent(overrides: Partial<SaveIntent> = {}): SaveIntent {
  return {
    accountUid: 'u1',
    target: GROUP,
    baseVersion: 3,
    baseAuditId: 'oa_base0000',
    payload: { localSummary: 'Same visible text', evidenceId: 'ev_a', reviewBy: '2026-12-18' },
    reasonCode: 'correction',
    review: {},
    evidence: {
      id: 'ev_a',
      record: {
        groupId: 'g1',
        targetType: 'group',
        targetId: 'g1',
        kind: 'minutes',
        locator: 'Same locator text',
        observedDate: '2026-12-01',
        reviewBy: '2026-12-18',
        supersedesEvidenceId: null,
      },
    },
    ...overrides,
  };
}

/** Intent B: same visible values as A, but a new reserved evidence id superseding A. */
function supersedingIntent(base = intent()): SaveIntent {
  return {
    ...base,
    payload: { ...base.payload, evidenceId: 'ev_b' },
    evidence: { id: 'ev_b', record: { ...base.evidence!.record, supersedesEvidenceId: 'ev_a' } },
  };
}

describe('B5a operation identity', () => {
  const reserver = () => {
    let n = 0;
    return () => `oa_new${++n}xxxxx`;
  };

  it('an identical retry reuses its operation and audit id', () => {
    const reserve = reserver();
    const a = resolveSaveOperation(null, intent(), reserve);
    expect(resolveSaveOperation(a, intent(), reserve)).toBe(a);
    expect(Object.isFrozen(a)).toBe(true);
  });

  it('the same visible text with a new evidence id and predecessor is a distinct operation (review finding)', () => {
    const reserve = reserver();
    const a = resolveSaveOperation(null, intent(), reserve);
    const b = resolveSaveOperation(a, supersedingIntent(), reserve);
    expect(b.auditId).not.toBe(a.auditId);
    expect(b.evidenceId).toBe('ev_b');
    expect(intentMatchesOperation(a, supersedingIntent())).toBe(false);
  });

  it('every part of the persistence intent separates operations', () => {
    const base = intent();
    const evidence = base.evidence!;
    const variants: SaveIntent[] = [
      intent({ evidence: { ...evidence, id: 'ev_other' } }),
      intent({ evidence: { ...evidence, record: { ...evidence.record, supersedesEvidenceId: 'ev_prev' } } }),
      intent({ evidence: { ...evidence, record: { ...evidence.record, locator: 'Changed locator' } } }),
      intent({ evidence: null }),
      intent({ payload: { ...base.payload, localSummary: 'Changed' } }),
      intent({ review: { verify: true } }),
      intent({ review: { approve: true } }),
      intent({ reasonCode: 'routine-review' }),
      intent({ baseVersion: 4 }),
      intent({ baseAuditId: 'oa_other000' }),
      intent({ accountUid: 'u2' }),
      intent({ target: { targetType: 'group', targetId: 'g2', groupId: 'g2' } }),
    ];
    const keys = new Set([operationKeyOf(base), ...variants.map(operationKeyOf)]);
    expect(keys.size).toBe(variants.length + 1);
  });

  it('keys are independent of property order and omit undefined members', () => {
    const a = intent({ payload: { b: 1, a: 2 } });
    const b = intent({ payload: { a: 2, b: 1, c: undefined } });
    expect(operationKeyOf(a)).toBe(operationKeyOf(b));
  });

  it('an earlier commit never confirms the newer operation', () => {
    const reserve = reserver();
    const a = resolveSaveOperation(null, intent(), reserve);
    const b = resolveSaveOperation(a, supersedingIntent(), reserve);
    const earlier = settleBackgroundOutcome(
      { kind: 'committed', auditId: a.auditId },
      { operation: b, draftMatches: () => true, draftOwned: true },
    );
    expect(earlier).toEqual({
      kind: 'report',
      result: { kind: 'committed-earlier', auditId: a.auditId },
      evidenceId: null,
      clearJournal: true,
      ownCommit: false,
    });
    const changed = settleBackgroundOutcome(
      { kind: 'committed-then-changed', auditId: a.auditId },
      { operation: b, draftMatches: () => true, draftOwned: true },
    );
    expect(changed).toMatchObject({ result: { kind: 'committed-earlier' }, evidenceId: null });
  });

  it('a commit replaces the draft only when identity matches and the live draft is still owned', () => {
    const reserve = reserver();
    const a = resolveSaveOperation(null, intent(), reserve);
    const committed = { kind: 'committed', auditId: a.auditId } as const;
    expect(settleBackgroundOutcome(committed, { operation: a, draftMatches: () => true, draftOwned: true })).toEqual({
      kind: 'current-committed',
      auditId: a.auditId,
      evidenceId: 'ev_a',
    });
    // Identity alone (the persistence intent still matches) never authorizes replacing the form.
    expect(settleBackgroundOutcome(committed, { operation: a, draftMatches: () => true, draftOwned: false })).toEqual({
      kind: 'report',
      result: { kind: 'committed-draft-changed', auditId: a.auditId },
      evidenceId: 'ev_a',
      clearJournal: true,
      ownCommit: true,
    });
    expect(
      settleBackgroundOutcome(committed, { operation: a, draftMatches: () => false, draftOwned: true }),
    ).toMatchObject({ kind: 'report', result: { kind: 'committed-draft-changed' }, ownCommit: true });
    expect(
      settleBackgroundOutcome(committed, { operation: null, draftMatches: () => true, draftOwned: true }),
    ).toMatchObject({ kind: 'report', evidenceId: null, ownCommit: false });
  });

  it('conflicts clear no evidence reference; retryable unknowns keep the journal', () => {
    const op = resolveSaveOperation(null, intent(), reserver());
    const context = { operation: op, draftMatches: () => true, draftOwned: true };
    expect(settleBackgroundOutcome({ kind: 'conflict' }, context)).toEqual({
      kind: 'report',
      result: { kind: 'conflict' },
      evidenceId: null,
      clearJournal: true,
      ownCommit: false,
    });
    expect(settleBackgroundOutcome({ kind: 'unknown', superseded: false, proof: 'target-unavailable' }, context)).toEqual({
      kind: 'retry',
    });
    expect(
      settleBackgroundOutcome({ kind: 'unknown', superseded: true, proof: 'audit-unavailable' }, context),
    ).toMatchObject({ kind: 'report', evidenceId: null, clearJournal: false });
    expect(
      settleBackgroundOutcome({ kind: 'unknown', superseded: true, proof: 'audit-restricted' }, context),
    ).toMatchObject({ kind: 'report', evidenceId: null, clearJournal: true });
    expect(settleBackgroundOutcome({ kind: 'not-committed' }, context)).toEqual({ kind: 'not-committed' });
  });

  it('only retryable proof keeps an unresolved journal', () => {
    expect(journalRetainable({ kind: 'unknown', superseded: false, proof: 'target-unavailable' })).toBe(true);
    expect(journalRetainable({ kind: 'unknown', superseded: true, proof: 'audit-unavailable' })).toBe(true);
    expect(journalRetainable({ kind: 'unknown', superseded: true, proof: 'audit-restricted' })).toBe(false);
    expect(journalRetainable({ kind: 'unknown', superseded: true, proof: 'revision-ambiguous' })).toBe(false);
    expect(journalRetainable({ kind: 'committed', auditId: 'oa_x' })).toBe(false);
    expect(journalRetainable({ kind: 'conflict' })).toBe(false);
    expect(journalRetainable({ kind: 'not-committed' })).toBe(false);
  });

  it('the form lifecycle reuses, separates and forgets operations under save ownership', () => {
    const { env, lifecycle } = harness();
    const save = lifecycle.begin('save', access())!;
    const a = lifecycle.resolveSaveOperation(save, intent())!;
    expect(lifecycle.resolveSaveOperation(save, intent())).toBe(a);
    expect(lifecycle.isCurrentOperation(a.auditId, intent())).toBe(true);
    expect(lifecycle.isCurrentOperation(a.auditId, supersedingIntent())).toBe(false);
    expect(lifecycle.isCurrentOperation(a.auditId, null)).toBe(false);
    const b = lifecycle.resolveSaveOperation(save, supersedingIntent())!;
    expect(b.auditId).not.toBe(a.auditId);
    expect(lifecycle.isCurrentOperation(a.auditId, intent())).toBe(false);
    // An intent for another account, or a non-save ticket, never resolves.
    expect(lifecycle.resolveSaveOperation(save, intent({ accountUid: 'u2' }))).toBeNull();
    lifecycle.end(save);
    const load = lifecycle.begin('load', access())!;
    expect(lifecycle.resolveSaveOperation(load, intent())).toBeNull();
    lifecycle.end(load);
    // A routine same-access refresh keeps the operation; access loss forgets it.
    expect(lifecycle.currentSaveOperation).toBe(b);
    env.accessOk = true;
    lifecycle.invalidate();
    expect(lifecycle.currentSaveOperation).toBeNull();
  });

  it('identity keys stay in memory: the persisted journal and references carry opaque ids only', () => {
    const op = resolveSaveOperation(null, intent(), reserver());
    expect(op.key).toContain('Same locator text');
    expect(Object.keys(op).sort()).toEqual(['auditId', 'baseVersion', 'evidenceId', 'key', 'target']);
  });
});

describe('B5a attempt journal', () => {
  it('accumulates ids from one base without duplicates and drops ids from another base', () => {
    expect(mergeAttemptAuditIds({ baseVersion: 3, auditIds: ['oa_a', 'oa_b'] }, 3, 'oa_c')).toEqual(['oa_a', 'oa_b', 'oa_c']);
    expect(mergeAttemptAuditIds({ baseVersion: 3, auditIds: ['oa_a', 'oa_b'] }, 3, 'oa_a')).toEqual(['oa_b', 'oa_a']);
    expect(mergeAttemptAuditIds({ baseVersion: 2, auditIds: ['oa_a'] }, 3, 'oa_c')).toEqual(['oa_c']);
  });

  it('never evicts an unresolved id: a merge past the bound keeps every id for admission to settle', () => {
    const full = Array.from({ length: MAX_JOURNAL_ATTEMPTS }, (_, i) => `oa_${i}`);
    const merged = mergeAttemptAuditIds({ baseVersion: 3, auditIds: full }, 3, 'oa_z');
    expect(merged).toEqual([...full, 'oa_z']);
    expect(merged[0]).toBe('oa_0');
    // An identical retry of any journalled id never grows the journal.
    expect(mergeAttemptAuditIds({ baseVersion: 3, auditIds: full }, 3, 'oa_0')).toEqual([...full.slice(1), 'oa_0']);
    expect(mergeAttemptAuditIds({ baseVersion: 3, auditIds: full }, 3, 'oa_0')).toHaveLength(MAX_JOURNAL_ATTEMPTS);
  });

  it('a refused invocation with unresolved earlier attempts, and a refused admission, keep the journal', () => {
    for (const result of [
      { kind: 'rejected-unresolved', superseded: false, proof: 'target-unavailable', error: new Error('x') },
      { kind: 'journal-full', superseded: false, proof: 'target-unavailable' },
    ] as const) {
      const view = presentSaveResult(result, NOUNS);
      expect(view).toMatchObject({ event: 'unknown', clearWriteRef: false, clearEvidenceRef: false, reload: false, markStale: false });
      expect(transitionSaveState('saving', view.event)).toBe('outcome-unknown');
      expect(saveAllowedIn('outcome-unknown')).toBe(true);
    }
    const superseded = presentSaveResult({ kind: 'rejected-unresolved', superseded: true, proof: 'audit-unavailable', error: null }, NOUNS);
    expect(superseded).toMatchObject({ event: 'conflict', markStale: true, clearWriteRef: false });
    // Only an authoritative rejection clears it.
    expect(presentSaveResult({ kind: 'rejected', error: null }, NOUNS).clearWriteRef).toBe(true);
  });

  it('the status line keeps the validation message of a refused invocation with unresolved earlier attempts', () => {
    const result = { kind: 'rejected-unresolved', superseded: false, proof: 'target-unavailable', error: new Error('That group already exists.') } as const;
    const message = saveResultMessage(result, presentSaveResult(result, NOUNS).message);
    expect(message).toContain('That group already exists.');
    expect(message).toContain('could not be confirmed yet');
  });

  it('reserves ids in the shapes the rules and adapter accept', () => {
    expect(reserveAuditId()).toMatch(/^oa_[A-Za-z0-9]{8,40}$/);
    expect(reserveEvidenceId()).toMatch(/^ev_[a-f0-9]{20}$/);
    expect(reserveAuditId()).not.toBe(reserveAuditId());
  });
});

describe('B5a read failures', () => {
  it('only authorization codes are denials; transport failures are retryable', () => {
    expect(classifyReadFailure({ code: 'permission-denied' })).toBe('denied');
    expect(classifyReadFailure({ code: 'firestore/unauthenticated' })).toBe('denied');
    expect(classifyReadFailure({ code: 'unavailable' })).toBe('retryable');
    expect(classifyReadFailure({ code: 'deadline-exceeded' })).toBe('retryable');
    expect(classifyReadFailure(new Error('network'))).toBe('retryable');
    expect(classifyReadFailure(null)).toBe('retryable');
  });
});

describe('B5a save state machine', () => {
  const states: SaveState[] = ['idle', 'loading', 'saving', 'conflict', 'outcome-unknown', 'recovery-unverified', 'access-lost'];

  it('access loss wins from every state, and only a load leaves access-lost', () => {
    for (const state of states) expect(transitionSaveState(state, 'access-lost')).toBe('access-lost');
    const events: SaveEvent[] = ['loaded', 'save-start', 'committed', 'rejected', 'conflict', 'unknown', 'recovered', 'cleared'];
    for (const event of events) expect(transitionSaveState('access-lost', event)).toBeNull();
    expect(transitionSaveState('access-lost', 'load-start')).toBe('loading');
  });

  it('a save always leaves the saving state', () => {
    expect(transitionSaveState('saving', 'committed')).toBe('idle');
    expect(transitionSaveState('saving', 'rejected')).toBe('idle');
    expect(transitionSaveState('saving', 'conflict')).toBe('conflict');
    expect(transitionSaveState('saving', 'unknown')).toBe('outcome-unknown');
    expect(transitionSaveState('saving', 'recovery-retryable')).toBe('recovery-unverified');
    expect(transitionSaveState('saving', 'save-start')).toBeNull();
  });

  it('a conflict blocks saving until a reload; Clear does not unblock it', () => {
    expect(saveAllowedIn('conflict')).toBe(false);
    expect(transitionSaveState('conflict', 'save-start')).toBeNull();
    expect(transitionSaveState('conflict', 'cleared')).toBe('conflict');
    expect(transitionSaveState('conflict', 'load-start')).toBe('loading');
  });

  it('allows an identical retry after an unknown outcome but not during unverified recovery', () => {
    expect(saveAllowedIn('outcome-unknown')).toBe(true);
    expect(saveAllowedIn('recovery-unverified')).toBe(false);
    expect(saveAllowedIn('saving')).toBe(false);
    expect(saveAllowedIn('idle')).toBe(true);
  });
});

describe('B5a result presentation', () => {
  it('only a committed result reloads and releases the evidence reference', () => {
    const committed = presentSaveResult({ kind: 'committed', auditId: 'oa_x' }, NOUNS);
    expect(committed).toMatchObject({ event: 'committed', reload: true, clearEvidenceRef: true, clearWriteRef: true });
    for (const result of [
      { kind: 'conflict' } as const,
      { kind: 'not-committed', error: null } as const,
      { kind: 'unknown', superseded: false, proof: 'target-unavailable', error: null } as const,
      { kind: 'committed-earlier', auditId: 'oa_x' } as const,
      { kind: 'committed-draft-changed', auditId: 'oa_x' } as const,
      { kind: 'evidence-unverified', error: null } as const,
    ]) {
      expect(presentSaveResult(result, NOUNS).reload).toBe(false);
    }
  });

  it('keeps the draft and the persisted write attempt when the outcome is unknown', () => {
    const view = presentSaveResult({ kind: 'unknown', superseded: false, proof: 'target-unavailable', error: null }, NOUNS);
    expect(view).toMatchObject({ event: 'unknown', clearWriteRef: false, clearEvidenceRef: false });
    expect(view.message).toMatch(/draft is kept/);
    const audit = presentSaveResult({ kind: 'unknown', superseded: true, proof: 'audit-unavailable', error: null }, NOUNS);
    expect(audit).toMatchObject({ event: 'conflict', clearWriteRef: false, markStale: true });
    expect(audit.message).toMatch(/audit record could not be read yet/);
  });

  it('an own commit under a changed draft keeps the draft and releases only its own references', () => {
    const view = presentSaveResult({ kind: 'committed-draft-changed', auditId: 'oa_x' }, NOUNS);
    expect(view).toMatchObject({ event: 'conflict', reload: false, markStale: true, clearEvidenceRef: true, clearWriteRef: true });
    expect(view.message).toMatch(/earlier group save was applied, but newer edits/);
  });

  it('a conflict reports the stale message, never success', () => {
    const view = presentSaveResult({ kind: 'conflict' }, NOUNS);
    expect(view).toMatchObject({ event: 'conflict', tone: 'error', message: 'Stale.', markStale: true });
  });

  it('an unverified evidence attempt keeps its recovery reference', () => {
    const view = presentSaveResult({ kind: 'evidence-unverified', error: null }, NOUNS);
    expect(view).toMatchObject({ event: 'recovery-retryable', clearEvidenceRef: false, clearWriteRef: false });
  });
});

function access(uid = 'u1', accessKey = 'k1'): OrganizationAccessSnapshot {
  return { uid, role: 'administrator', generation: 1, accessKey, operationsEnabled: true, grants: [] };
}

function harness() {
  const env = {
    busy: false,
    runtime: { uid: 'u1', accessKey: 'k1' } as { uid: string; accessKey: string } | null,
    accessOk: true,
    target: 'g1',
    settle: Promise.resolve(true) as Promise<boolean>,
    draft: '' as string,
  };
  const lifecycle = new FormLifecycle({
    lock: { get isBusy() { return env.busy; } },
    targetKey: () => env.target,
    runtime: () => env.runtime,
    accessMatches: () => env.accessOk,
    waitForSettled: () => env.settle,
    draftFingerprint: () => env.draft,
  });
  return { env, lifecycle };
}

describe('B5a live draft ownership', () => {
  it('a claim holds only while the draft is unchanged and claimed by that operation', () => {
    const { env, lifecycle } = harness();
    expect(lifecycle.ownsDraft()).toBe(false);
    env.draft = 'summary=A';
    lifecycle.claimDraft('oa_a');
    expect(lifecycle.ownsDraft('oa_a')).toBe(true);
    expect(lifecycle.ownsDraft()).toBe(true);
    expect(lifecycle.ownsDraft('oa_b')).toBe(false);
    expect(lifecycle.ownsDraft(null)).toBe(false);
  });

  it('partial, incomplete or reserved-only changes retire the claim even when the intent is unchanged', () => {
    const { env, lifecycle } = harness();
    env.draft = JSON.stringify({ summary: 'A', locator: '', pending: '' });
    lifecycle.claimDraft('oa_a');
    // A partial locator is not part of any persistence intent, but the member owns it.
    env.draft = JSON.stringify({ summary: 'A', locator: 'Minutes p', pending: '' });
    expect(lifecycle.ownsDraft('oa_a')).toBe(false);
    env.draft = JSON.stringify({ summary: 'A', locator: '', pending: '' });
    expect(lifecycle.ownsDraft('oa_a')).toBe(true);
    // A reserved but unsaved evidence id changes the draft too.
    env.draft = JSON.stringify({ summary: 'A', locator: '', pending: 'ev_new' });
    expect(lifecycle.ownsDraft('oa_a')).toBe(false);
  });

  it('any member edit retires the claim, even one that restores the same text', () => {
    const { env, lifecycle } = harness();
    env.draft = 'x';
    lifecycle.claimDraft('oa_a');
    lifecycle.noteDraftEdit();
    expect(lifecycle.ownsDraft('oa_a')).toBe(false);
    lifecycle.claimDraft(null);
    expect(lifecycle.ownsDraft()).toBe(true);
    expect(lifecycle.ownsDraft('oa_a')).toBe(false);
  });

  it('a detached commit may replace only an untouched loaded draft or the committed operation’s own draft', () => {
    const { env, lifecycle } = harness();
    env.draft = 'loaded';
    lifecycle.claimDraft(null);
    expect(lifecycle.draftReplaceableBy('oa_a')).toBe(true);
    // A newer operation refused before it was journalled claimed the draft: it never belongs to A.
    env.draft = 'ninth attempt';
    lifecycle.claimDraft('oa_refused');
    expect(lifecycle.ownsDraft()).toBe(true);
    expect(lifecycle.draftReplaceableBy('oa_a')).toBe(false);
    expect(lifecycle.draftReplaceableBy('oa_refused')).toBe(true);
    lifecycle.claimDraft('oa_a');
    expect(lifecycle.draftReplaceableBy('oa_a')).toBe(true);
    lifecycle.noteDraftEdit();
    expect(lifecycle.draftReplaceableBy('oa_a')).toBe(false);
  });

  it('a detached settlement that moved the record past the shown base leaves the draft stale', () => {
    const journal = { baseVersion: 3 };
    expect(detachedLeftDraftStale({ kind: 'committed', auditId: 'oa_a' }, journal, 3)).toBe(true);
    expect(detachedLeftDraftStale({ kind: 'committed-then-changed', auditId: 'oa_a' }, journal, 3)).toBe(true);
    expect(detachedLeftDraftStale({ kind: 'conflict' }, journal, 3)).toBe(true);
    expect(detachedLeftDraftStale({ kind: 'unknown', superseded: true, proof: 'audit-restricted' }, journal, 3)).toBe(true);
    expect(detachedLeftDraftStale({ kind: 'not-committed' }, journal, 3)).toBe(false);
    expect(detachedLeftDraftStale({ kind: 'unknown', superseded: false, proof: 'target-unavailable' }, journal, 3)).toBe(false);
    // The form already shows a later revision.
    expect(detachedLeftDraftStale({ kind: 'committed', auditId: 'oa_a' }, journal, 5)).toBe(false);
    // A null base is a real revision: a confirmed earlier create leaves a form showing no record stale.
    const create = { baseVersion: null };
    expect(detachedLeftDraftStale({ kind: 'committed', auditId: 'oa_a' }, create, null)).toBe(true);
    expect(detachedLeftDraftStale({ kind: 'committed-then-changed', auditId: 'oa_a' }, create, null)).toBe(true);
    expect(detachedLeftDraftStale({ kind: 'conflict' }, create, null)).toBe(true);
    expect(detachedLeftDraftStale({ kind: 'unknown', superseded: true, proof: 'audit-restricted' }, create, null)).toBe(true);
    expect(detachedLeftDraftStale({ kind: 'not-committed' }, create, null)).toBe(false);
    expect(detachedLeftDraftStale({ kind: 'unknown', superseded: false, proof: 'target-unavailable' }, create, null)).toBe(false);
    // A form already loaded at a revision is not stale against a create journal.
    expect(detachedLeftDraftStale({ kind: 'committed', auditId: 'oa_a' }, create, 1)).toBe(false);
  });

  it('access loss and private clears release the claim', () => {
    const { lifecycle } = harness();
    lifecycle.claimDraft('oa_a');
    lifecycle.invalidate();
    expect(lifecycle.ownsDraft()).toBe(false);
    lifecycle.claimDraft('oa_a');
    lifecycle.releaseDraft();
    expect(lifecycle.ownsDraft('oa_a')).toBe(false);
  });
});

describe('B5a form lifecycle ownership', () => {
  it('a newer operation retires an older one, whose late effects are refused (finding 2)', () => {
    const { lifecycle } = harness();
    const older = lifecycle.begin('reconcile', access())!;
    const newer = lifecycle.begin('load', access())!;
    expect(lifecycle.owns(older)).toBe(false);
    expect(lifecycle.owns(newer)).toBe(true);
    expect(lifecycle.transition('load-start', older)).toBe(false);
    expect(lifecycle.state).toBe('idle');
    lifecycle.end(older);
    expect(lifecycle.operation).toBe('load');
  });

  it('a save is exclusive: nothing but access loss preempts it', () => {
    const { lifecycle } = harness();
    const save = lifecycle.begin('save', access())!;
    expect(lifecycle.begin('load', access())).toBeNull();
    expect(lifecycle.begin('reconcile', access())).toBeNull();
    expect(lifecycle.begin('save', access())).toBeNull();
    expect(lifecycle.preempt()).toBe(false);
    expect(lifecycle.owns(save)).toBe(true);
    lifecycle.invalidate();
    expect(lifecycle.owns(save)).toBe(false);
    expect(lifecycle.state).toBe('access-lost');
  });

  it('background reconciliation never starts over other work or while the save lock is held', () => {
    const { env, lifecycle } = harness();
    env.busy = true;
    expect(lifecycle.begin('reconcile', access())).toBeNull();
    env.busy = false;
    const load = lifecycle.begin('load', access())!;
    expect(lifecycle.begin('reconcile', access())).toBeNull();
    lifecycle.end(load);
    expect(lifecycle.begin('reconcile', access())).not.toBeNull();
  });

  it('member edits preempt background work', () => {
    const { lifecycle } = harness();
    const reconcile = lifecycle.begin('reconcile', access())!;
    expect(lifecycle.preempt()).toBe(true);
    expect(lifecycle.owns(reconcile)).toBe(false);
  });

  it('ownership needs the same account, access fingerprint and target', () => {
    const { env, lifecycle } = harness();
    const ticket = lifecycle.begin('load', access())!;
    env.runtime = { uid: 'u2', accessKey: 'k1' };
    expect(lifecycle.owns(ticket)).toBe(false);
    env.runtime = { uid: 'u1', accessKey: 'k2' };
    expect(lifecycle.owns(ticket)).toBe(false);
    env.runtime = { uid: 'u1', accessKey: 'k1' };
    env.target = 'g2';
    expect(lifecycle.owns(ticket)).toBe(false);
    env.target = 'g1';
    env.accessOk = false;
    expect(lifecycle.owns(ticket)).toBe(false);
    env.accessOk = true;
    env.runtime = null;
    expect(lifecycle.owns(ticket)).toBe(false);
  });

  it('a routine same-access refresh does not abandon a save; a failed settle does', async () => {
    const { env, lifecycle } = harness();
    const save = lifecycle.begin('save', access())!;
    expect(await lifecycle.stillOwns(save)).toBe(true);
    env.settle = Promise.resolve(false);
    expect(await lifecycle.stillOwns(save)).toBe(false);
  });

  it('illegal transitions change nothing', () => {
    const { lifecycle } = harness();
    const ticket = lifecycle.begin('load', access())!;
    expect(lifecycle.transition('committed', ticket)).toBe(false);
    expect(lifecycle.state).toBe('idle');
    expect(lifecycle.transition('load-start', ticket)).toBe(true);
    expect(lifecycle.state).toBe('loading');
  });
});
