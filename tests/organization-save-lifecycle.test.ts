import { describe, expect, it } from 'vitest';
import {
  classifyTargetSaveOutcome,
  evidencePredecessorId,
  nextSaveLifecycleState,
} from '../src/lib/organization/operations/save-lifecycle';

describe('B5a save lifecycle helpers', () => {
  it('keeps a stored null predecessor instead of inferring the newly linked target id', () => {
    expect(evidencePredecessorId({ supersedesEvidenceId: null }, 'ev_linked')).toBeNull();
    expect(evidencePredecessorId({ supersedesEvidenceId: 'ev_original' }, 'ev_linked')).toBe('ev_original');
    expect(evidencePredecessorId(null, 'ev_loaded')).toBe('ev_loaded');
    expect(evidencePredecessorId(undefined, null)).toBeNull();
  });

  it('classifies committed, evidence-only, unchanged, and conflict outcomes', () => {
    expect(
      classifyTargetSaveOutcome({
        previousVersion: 1,
        previousEvidenceId: null,
        pendingEvidenceId: 'ev_1',
        targetVersion: 2,
        targetEvidenceId: 'ev_1',
      }),
    ).toBe('committed');
    expect(
      classifyTargetSaveOutcome({
        previousVersion: 1,
        previousEvidenceId: 'ev_old',
        pendingEvidenceId: 'ev_1',
        targetVersion: 1,
        targetEvidenceId: 'ev_old',
      }),
    ).toBe('evidence-only');
    expect(
      classifyTargetSaveOutcome({
        previousVersion: 1,
        previousEvidenceId: null,
        pendingEvidenceId: null,
        targetVersion: 2,
        targetEvidenceId: null,
      }),
    ).toBe('committed');
    expect(
      classifyTargetSaveOutcome({
        previousVersion: 1,
        previousEvidenceId: null,
        pendingEvidenceId: 'ev_1',
        targetVersion: 2,
        targetEvidenceId: 'ev_other',
      }),
    ).toBe('conflict');
    expect(
      classifyTargetSaveOutcome({
        previousVersion: 1,
        previousEvidenceId: null,
        pendingEvidenceId: null,
        targetVersion: 1,
        targetEvidenceId: null,
      }),
    ).toBe('unchanged');
  });

  it('fails closed on access loss and resumes after same-access revalidation', () => {
    expect(nextSaveLifecycleState('saving-target', 'auth-check-started')).toBe('authorization-checking');
    expect(nextSaveLifecycleState('authorization-checking', 'auth-same')).toBe('saving-target');
    expect(nextSaveLifecycleState('saving-evidence', 'auth-lost')).toBe('access-lost');
    expect(nextSaveLifecycleState('saving-target', 'target-committed')).toBe('completed');
    expect(nextSaveLifecycleState('authorization-checking', 'reconcile-incomplete')).toBe('incomplete');
    expect(nextSaveLifecycleState('saving-target', 'stale')).toBe('stale-conflict');
  });
});
