import { describe, expect, it } from 'vitest';
import {
  auditProvesAttempt,
  classifyReadFailure,
  classifyTargetRevision,
  evidencePredecessorId,
  mergeAttemptAuditIds,
  nextAttemptAuditId,
  presentSaveResult,
  safeEvidencePredecessor,
  saveAllowedIn,
  transitionSaveState,
  type SaveEvent,
  type SaveState,
  type WriteAttempt,
} from '../src/lib/organization/operations/save-lifecycle';
import { FormLifecycle, reserveAuditId, reserveEvidenceId } from '../src/scripts/admin-organization-form-lifecycle';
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

describe('B5a attempt identity', () => {
  it('reuses the audit id only for an identical draft from the same base', () => {
    let n = 0;
    const reserve = () => `oa_new${++n}xxxxx`;
    const previous = { auditId: 'oa_prev0001', fingerprint: 'draft-a', baseVersion: 3 };
    expect(nextAttemptAuditId(previous, 'draft-a', 3, reserve)).toBe('oa_prev0001');
    expect(nextAttemptAuditId(previous, 'draft-b', 3, reserve)).toBe('oa_new1xxxxx');
    expect(nextAttemptAuditId(previous, 'draft-a', 4, reserve)).toBe('oa_new2xxxxx');
    expect(nextAttemptAuditId(null, 'draft-a', 3, reserve)).toBe('oa_new3xxxxx');
  });

  it('accumulates ids from one base without duplicates and drops ids from another base', () => {
    expect(mergeAttemptAuditIds({ baseVersion: 3, auditIds: ['oa_a', 'oa_b'] }, 3, 'oa_c')).toEqual(['oa_a', 'oa_b', 'oa_c']);
    expect(mergeAttemptAuditIds({ baseVersion: 3, auditIds: ['oa_a', 'oa_b'] }, 3, 'oa_a')).toEqual(['oa_b', 'oa_a']);
    expect(mergeAttemptAuditIds({ baseVersion: 2, auditIds: ['oa_a'] }, 3, 'oa_c')).toEqual(['oa_c']);
    const many = Array.from({ length: 12 }, (_, i) => `oa_${i}`);
    expect(mergeAttemptAuditIds({ baseVersion: 3, auditIds: many }, 3, 'oa_z')).toHaveLength(8);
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
      { kind: 'unknown', superseded: false, error: null } as const,
      { kind: 'committed-earlier', auditId: 'oa_x' } as const,
      { kind: 'evidence-unverified', error: null } as const,
    ]) {
      expect(presentSaveResult(result, NOUNS).reload).toBe(false);
    }
  });

  it('keeps the draft and the persisted write attempt when the outcome is unknown', () => {
    const view = presentSaveResult({ kind: 'unknown', superseded: false, error: null }, NOUNS);
    expect(view).toMatchObject({ event: 'unknown', clearWriteRef: false, clearEvidenceRef: false });
    expect(view.message).toMatch(/draft is kept/);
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
  };
  const lifecycle = new FormLifecycle({
    lock: { get isBusy() { return env.busy; } },
    targetKey: () => env.target,
    runtime: () => env.runtime,
    accessMatches: () => env.accessOk,
    waitForSettled: () => env.settle,
  });
  return { env, lifecycle };
}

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
