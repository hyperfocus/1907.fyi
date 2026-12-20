import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp, collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, where, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OrganizationValidationError,
  createGroup,
  getLodgeSettingsFromServer,
  getOrganizationGroupFromServer,
  grantGroupAccess,
  setTrusteeConfiguration,
  updateGroup,
  type EvidenceInput,
  type GroupInput,
} from '../../src/lib/firebase/organization';
import {
  adminAuditReader,
  executeTrackedSave,
  reconcileWriteAttempt,
  recoverEvidenceAttempt,
  type SaveFaults,
} from '../../src/lib/firebase/organization-save';
import {
  intentMatchesOperation,
  resolveSaveOperation,
  settleBackgroundOutcome,
  type SaveIntent,
} from '../../src/lib/organization/operations/operation-identity';
import {
  journalRetainable,
  MAX_JOURNAL_ATTEMPTS,
  mergeAttemptAuditIds,
  presentSaveResult,
  type TargetRevision,
  type TrackedSaveResult,
  type TrackedTarget,
  type WriteAttempt,
} from '../../src/lib/organization/operations/save-lifecycle';
import {
  ORGANIZATION_COLLECTIONS as C,
  grantCapabilities,
  type GrantCapability,
  type LodgeSettingsRecord,
  type OrganizationGroupRecord,
} from '../../src/lib/organization/operations/types';

/**
 * B5a save lifecycle against the emulator: the real orchestrator, the real adapter transactions
 * and the real security rules, with deterministic transport faults at every await boundary.
 */

const PROJECT_ID = 'demo-1907-fyi-save-lifecycle';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

const ADMIN = 'save-admin';
const ADMIN_TWO = 'save-admin-two';
const COORDINATOR = 'save-coordinator';
const ALL_CAPS: GrantCapability[] = [...grantCapabilities];

const GROUP: TrackedTarget = { targetType: 'group', targetId: 'activities', groupId: 'activities' };
const SETTINGS: TrackedTarget = { targetType: 'settings', targetId: 'lodge', groupId: null };

const transportError = () => Object.assign(new Error('Simulated transport failure.'), { code: 'unavailable' });

/** A fault point that fails the next `times` calls with a transport error, then passes. */
function failTimes(times = 1): () => Promise<void> {
  let remaining = times;
  return async () => {
    if (remaining > 0) {
      remaining -= 1;
      throw transportError();
    }
  };
}

function standingGroup(overrides: Partial<GroupInput> = {}): GroupInput {
  return {
    groupId: 'activities',
    classification: 'standing-committee',
    name: null,
    localSummary: null,
    recognition: 'established-by-general-laws',
    operatingStatus: 'active',
    recruitment: { status: 'not-configured', modes: [], opensOn: null, closesOn: null },
    verificationStatus: 'unverified',
    verifiedDate: null,
    evidenceId: null,
    reviewBy: null,
    publication: 'private',
    ...overrides,
  };
}

function evidenceInput(target: TrackedTarget, locator: string, supersedesEvidenceId: string | null = null): EvidenceInput {
  return {
    groupId: target.groupId,
    targetType: target.targetType,
    targetId: target.targetId,
    kind: 'lodge-minutes-reference',
    locator,
    observedDate: '2026-12-18',
    reviewBy: null,
    supersedesEvidenceId,
  };
}

function userProfile(uid: string, role: string) {
  const now = Timestamp.now();
  return { uid, email: `${uid}@example.com`, displayName: uid, photoURL: null, role, createdAt: now, updatedAt: now };
}

describe('B5a tracked save lifecycle (emulator)', () => {
  let testEnv: RulesTestEnvironment;

  function as(uid: string): Firestore {
    return testEnv.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore() as unknown as Firestore;
  }

  async function seed(path: string, data: Record<string, unknown>) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore() as unknown as Firestore, path), data);
    });
  }

  async function raw<T>(path: string): Promise<T | null> {
    let value: T | null = null;
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const snap = await getDoc(doc(context.firestore() as unknown as Firestore, path));
      value = snap.exists() ? (snap.data() as T) : null;
    });
    return value;
  }

  async function count(collectionName: string, field: string, value: string): Promise<number> {
    let size = 0;
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore() as unknown as Firestore;
      size = (await getDocs(query(collection(db, collectionName), where(field, '==', value)))).size;
    });
    return size;
  }

  const auditsFor = (targetId: string) => count(C.audits, 'targetId', targetId);
  const evidenceFor = (targetId: string) => count(C.evidence, 'targetId', targetId);
  const auditExists = async (auditId: string) => (await raw(`${C.audits}/${auditId}`)) !== null;
  const group = () => raw<OrganizationGroupRecord>(`${C.groups}/activities`);
  const lodge = () => raw<LodgeSettingsRecord>(`${C.settings}/lodge`);

  function revisionOf(record: { version: number; lastAuditId: string; evidenceId: string | null } | null): TargetRevision | null {
    return record ? { version: record.version, lastAuditId: record.lastAuditId, evidenceId: record.evidenceId } : null;
  }

  interface Run {
    uid: string;
    target: TrackedTarget;
    base: { version: number | null; lastAuditId: string | null };
    auditIds: string[];
    evidence?: { id: string; record: EvidenceInput } | null;
    /** Group patch or Trustee payload; `evidenceId` is filled from `evidence`. */
    change?: Record<string, unknown>;
    faults?: SaveFaults;
    owns?: () => Promise<boolean>;
    confirmAccess?: () => Promise<boolean>;
  }

  function writeFor(run: Run, db: Firestore): (auditId: string) => Promise<void> {
    const actor = { uid: run.uid };
    const evidenceId = run.evidence?.id;
    if (run.target.targetType === 'group') {
      const patch = { localSummary: 'Tracked edit', ...run.change, ...(evidenceId ? { evidenceId } : {}) };
      return (auditId) =>
        run.base.version === null
          ? createGroup(db, actor, standingGroup(patch as Partial<GroupInput>), 'initial-record', { auditId })
          : updateGroup(db, actor, 'activities', run.base.version, patch, 'routine-review', {}, { auditId });
    }
    const payload = {
      trusteeModel: 'unknown' as const,
      verificationStatus: 'unverified' as const,
      verifiedDate: null,
      reviewBy: '2027-06-01',
      evidenceId: evidenceId ?? null,
      ...run.change,
    };
    return (auditId) =>
      setTrusteeConfiguration(db, actor, payload as never, run.base.version, 'trustee-configuration', {}, { auditId });
  }

  function readTargetFor(target: TrackedTarget, db: Firestore): () => Promise<TargetRevision | null> {
    return target.targetType === 'group'
      ? async () => revisionOf(await getOrganizationGroupFromServer(db, 'activities'))
      : async () => revisionOf(await getLodgeSettingsFromServer(db));
  }

  function attemptOf(run: Run): WriteAttempt {
    return { target: run.target, baseVersion: run.base.version, baseAuditId: run.base.lastAuditId, auditIds: run.auditIds };
  }

  async function save(run: Run): Promise<{ result: TrackedSaveResult; journal: string[] }> {
    const db = as(run.uid);
    const journal: string[] = [];
    const result = await executeTrackedSave({
      actor: { uid: run.uid },
      writeDb: db,
      readDb: db,
      attempt: attemptOf(run),
      evidence: run.evidence ?? null,
      write: writeFor(run, db),
      readTarget: readTargetFor(run.target, db),
      readAudit: run.uid === COORDINATOR ? undefined : adminAuditReader(db),
      owns: run.owns ?? (async () => true),
      confirmAccess: run.confirmAccess ?? (async () => true),
      journal: {
        evidenceAppended: () => journal.push('evidence-appended'),
        targetWriteStarting: () => journal.push('target-write-starting'),
      },
      faults: run.faults,
    });
    return { result, journal };
  }

  function recover(uid: string, target: TrackedTarget, evidenceId: string, faults: SaveFaults = {}, confirmAccess = async () => true) {
    const db = as(uid);
    return recoverEvidenceAttempt({
      readDb: db,
      evidenceId,
      target,
      readTarget: readTargetFor(target, db),
      owns: async () => true,
      confirmAccess,
      faults,
    });
  }

  async function baseOf(target: TrackedTarget): Promise<{ version: number; lastAuditId: string }> {
    const record = target.targetType === 'group' ? await group() : await lodge();
    return { version: record!.version, lastAuditId: record!.lastAuditId };
  }

  async function seedTargets() {
    await createGroup(as(ADMIN), { uid: ADMIN }, standingGroup(), 'initial-record');
    await setTrusteeConfiguration(
      as(ADMIN),
      { uid: ADMIN },
      { trusteeModel: 'unknown', verificationStatus: 'unverified', verifiedDate: null, reviewBy: null, evidenceId: null },
      null,
    );
    await grantGroupAccess(as(ADMIN), { uid: ADMIN }, { uid: COORDINATOR, groupId: 'activities', capabilities: ALL_CAPS });
  }

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
  }, 60_000);

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await seed(`users/${ADMIN}`, userProfile(ADMIN, 'administrator'));
    await seed(`users/${ADMIN_TWO}`, userProfile(ADMIN_TWO, 'administrator'));
    await seed(`users/${COORDINATOR}`, userProfile(COORDINATOR, 'member'));
    await seed('organizationSettings/control', { enabled: true });
    await seedTargets();
  });

  for (const target of [GROUP, SETTINGS]) {
    const name = target.targetType === 'group' ? 'group configuration' : 'Trustee settings';

    describe(`${name}`, () => {
      it('normal save: confirmed success, one target audit carrying the reserved id, one evidence record', async () => {
        const base = await baseOf(target);
        const auditsBefore = await auditsFor(target.targetId);
        const evidence = { id: `ev_normal_${target.targetType}`, record: evidenceInput(target, 'Normal save locator') };
        const { result, journal } = await save({ uid: ADMIN, target, base, auditIds: ['oa_normal0001'], evidence });
        expect(result).toEqual({ kind: 'committed', auditId: 'oa_normal0001' });
        expect(journal).toEqual(['evidence-appended', 'target-write-starting']);
        expect(await baseOf(target)).toEqual({ version: base.version + 1, lastAuditId: 'oa_normal0001' });
        expect(await auditsFor(target.targetId)).toBe(auditsBefore + 1);
        expect(await evidenceFor(target.targetId)).toBe(1);
        expect(await auditsFor(evidence.id)).toBe(1);
      });

      it('transport failure before commit: not committed, draft kept, identical retry commits once', async () => {
        const base = await baseOf(target);
        const auditsBefore = await auditsFor(target.targetId);
        const evidence = { id: `ev_before_${target.targetType}`, record: evidenceInput(target, 'Before-commit locator') };
        const first = await save({
          uid: ADMIN, target, base, auditIds: ['oa_before0001'], evidence, faults: { beforeTargetWrite: failTimes() },
        });
        expect(first.result.kind).toBe('not-committed');
        const view = presentSaveResult(first.result as Exclude<TrackedSaveResult, { kind: 'abandoned' }>, {
          subject: name, saved: 'Saved.', stale: 'Stale.',
        });
        expect(view).toMatchObject({ reload: false, clearEvidenceRef: false });
        expect(await baseOf(target)).toEqual(base);
        expect(await auditExists('oa_before0001')).toBe(false);

        const retry = await save({ uid: ADMIN, target, base, auditIds: ['oa_before0001'], evidence });
        expect(retry.result).toEqual({ kind: 'committed', auditId: 'oa_before0001' });
        expect(await auditsFor(target.targetId)).toBe(auditsBefore + 1);
        expect(await evidenceFor(target.targetId)).toBe(1);
        expect(await auditsFor(evidence.id)).toBe(1);
      });

      it('transport failure after commit: authoritative reconciliation confirms the commit', async () => {
        const base = await baseOf(target);
        const { result } = await save({
          uid: ADMIN, target, base, auditIds: ['oa_after00001'], faults: { afterTargetWrite: failTimes() },
        });
        expect(result).toEqual({ kind: 'committed', auditId: 'oa_after00001' });
        expect((await baseOf(target)).lastAuditId).toBe('oa_after00001');
      });

      it('concurrent update by another editor: conflict, never false success (finding 1)', async () => {
        const base = await baseOf(target);
        await save({ uid: ADMIN_TWO, target, base, auditIds: ['oa_otheredit1'], change: target.targetType === 'group' ? { localSummary: 'Other editor' } : { reviewBy: '2027-07-01' } });
        const evidence = { id: `ev_conflict_${target.targetType}`, record: evidenceInput(target, 'Conflict locator') };
        const { result } = await save({
          uid: ADMIN, target, base, auditIds: ['oa_mine000001'], evidence, faults: { beforeTargetWrite: failTimes() },
        });
        expect(result).toEqual({ kind: 'conflict' });
        const after = await baseOf(target);
        expect(after).toEqual({ version: base.version + 1, lastAuditId: 'oa_otheredit1' });
        expect(await auditExists('oa_mine000001')).toBe(false);
        const unfaulted = await save({ uid: ADMIN, target, base, auditIds: ['oa_mine000001'], evidence });
        expect(unfaulted.result).toEqual({ kind: 'conflict' });
      });

      it('two later edits: the audit record proves an administrator’s commit; otherwise a conflict', async () => {
        const base = await baseOf(target);
        const auditIds = ['oa_proof00001'];
        const unknownAfterCommit = await save({
          uid: ADMIN, target, base, auditIds, faults: { afterTargetWrite: failTimes(), beforeTargetRead: failTimes() },
        });
        expect(unknownAfterCommit.result).toMatchObject({ kind: 'unknown', superseded: false });
        const next = await baseOf(target);
        await save({ uid: ADMIN_TWO, target, base: next, auditIds: ['oa_laterone01'], change: target.targetType === 'group' ? { localSummary: 'Later edit' } : { reviewBy: '2027-08-01' } });
        const db = as(ADMIN);
        const outcome = await reconcileWriteAttempt({
          attempt: { target, baseVersion: base.version, baseAuditId: base.lastAuditId, auditIds },
          actorUid: ADMIN,
          readTarget: readTargetFor(target, db),
          readAudit: adminAuditReader(db),
        });
        expect(outcome).toEqual({ kind: 'committed-then-changed', auditId: 'oa_proof00001' });
        const notMine = await reconcileWriteAttempt({
          attempt: { target, baseVersion: base.version, baseAuditId: base.lastAuditId, auditIds: ['oa_nevertried'] },
          actorUid: ADMIN,
          readTarget: readTargetFor(target, db),
          readAudit: adminAuditReader(db),
        });
        expect(notMine).toEqual({ kind: 'conflict' });
      });

      it('audit proof temporarily unavailable keeps the journal; a later audit read proves the commit', async () => {
        const base = await baseOf(target);
        const auditsBefore = await auditsFor(target.targetId);
        const auditIds = ['oa_auditlate01'];
        const first = await save({
          uid: ADMIN, target, base, auditIds, faults: { afterTargetWrite: failTimes(), beforeTargetRead: failTimes() },
        });
        expect(first.result).toMatchObject({ kind: 'unknown', superseded: false, proof: 'target-unavailable' });
        const next = await baseOf(target);
        await save({ uid: ADMIN_TWO, target, base: next, auditIds: ['oa_auditother'], change: target.targetType === 'group' ? { localSummary: 'Advanced by another editor' } : { reviewBy: '2027-09-01' } });
        const db = as(ADMIN);
        const attemptA = { target, baseVersion: base.version, baseAuditId: base.lastAuditId, auditIds };
        const unavailable = await reconcileWriteAttempt({
          attempt: attemptA,
          actorUid: ADMIN,
          readTarget: readTargetFor(target, db),
          readAudit: adminAuditReader(db),
          faults: { beforeAuditRead: failTimes() },
        });
        expect(unavailable).toEqual({ kind: 'unknown', superseded: true, proof: 'audit-unavailable' });
        expect(journalRetainable(unavailable)).toBe(true);
        const view = presentSaveResult({ ...unavailable, error: null } as Exclude<TrackedSaveResult, { kind: 'abandoned' }>, {
          subject: name, saved: 'Saved.', stale: 'Stale.',
        });
        expect(view).toMatchObject({ clearWriteRef: false, clearEvidenceRef: false, reload: false });
        const later = await reconcileWriteAttempt({
          attempt: attemptA,
          actorUid: ADMIN,
          readTarget: readTargetFor(target, db),
          readAudit: adminAuditReader(db),
        });
        expect(later).toEqual({ kind: 'committed-then-changed', auditId: 'oa_auditlate01' });
        expect(journalRetainable(later)).toBe(false);
        expect(await baseOf(target)).toEqual({ version: base.version + 2, lastAuditId: 'oa_auditother' });
        expect(await auditsFor(target.targetId)).toBe(auditsBefore + 2);
      });

      for (const reviewBy of [null, '2027-03-01']) {
        it(`restores every immutable evidence field exactly (${reviewBy ? 'dated' : 'null'} review) and an identical retry links it once`, async () => {
          const base = await baseOf(target);
          const auditsBefore = await auditsFor(target.targetId);
          const suffix = reviewBy ? 'dated' : 'null';
          const evidence = {
            id: `ev_exact_${target.targetType}_${suffix}`,
            record: { ...evidenceInput(target, `Exact ${suffix} locator`), reviewBy },
          };
          const auditId = `oa_exact${suffix}${target.targetType.slice(0, 2)}`;
          const first = await save({ uid: ADMIN, target, base, auditIds: [auditId], evidence, faults: { beforeTargetWrite: failTimes() } });
          expect(first.result.kind).toBe('not-committed');
          const restored = await recover(ADMIN, target, evidence.id);
          expect(restored.kind).toBe('restored');
          const record = (restored as Extract<typeof restored, { kind: 'restored' }>).record;
          const fields = ['groupId', 'targetType', 'targetId', 'kind', 'locator', 'observedDate', 'reviewBy', 'supersedesEvidenceId'] as const;
          for (const field of fields) expect(record[field] ?? null).toEqual(evidence.record[field] ?? null);

          // A different review date is a different payload: refused, never replaced by new evidence.
          const changed = await save({
            uid: ADMIN, target, base, auditIds: [auditId],
            evidence: { id: evidence.id, record: { ...evidence.record, reviewBy: reviewBy ? null : '2027-04-01' } },
          });
          expect(changed.result.kind).toBe('evidence-rejected');
          expect(await baseOf(target)).toEqual(base);

          const fromServer = Object.fromEntries(fields.map((field) => [field, record[field] ?? null])) as unknown as EvidenceInput;
          const retry = await save({ uid: ADMIN, target, base, auditIds: [auditId], evidence: { id: evidence.id, record: fromServer } });
          expect(retry.result).toEqual({ kind: 'committed', auditId });
          expect(await evidenceFor(target.targetId)).toBe(1);
          expect(await auditsFor(evidence.id)).toBe(1);
          expect(await auditsFor(target.targetId)).toBe(auditsBefore + 1);
          const stored = await raw<{ reviewBy: string | null; supersedesEvidenceId: string | null }>(`${C.evidence}/${evidence.id}`);
          expect(stored?.reviewBy ?? null).toBe(reviewBy);
          expect(stored?.supersedesEvidenceId ?? null).toBeNull();
          expect(await recover(ADMIN, target, evidence.id)).toEqual({ kind: 'linked' });
        });
      }

      it('repeated identical retries after an ambiguous commit: no duplicate evidence or audits', async () => {
        const base = await baseOf(target);
        const auditsBefore = await auditsFor(target.targetId);
        const evidence = { id: `ev_retry_${target.targetType}`, record: evidenceInput(target, 'Retry locator') };
        const run: Run = { uid: ADMIN, target, base, auditIds: ['oa_retry00001'], evidence };
        const first = await save({ ...run, faults: { afterTargetWrite: failTimes(), beforeTargetRead: failTimes() } });
        expect(first.result).toMatchObject({ kind: 'unknown', superseded: false });
        for (let i = 0; i < 3; i += 1) {
          const retry = await save(run);
          expect(retry.result).toEqual({ kind: 'committed', auditId: 'oa_retry00001' });
        }
        expect(await baseOf(target)).toEqual({ version: base.version + 1, lastAuditId: 'oa_retry00001' });
        expect(await auditsFor(target.targetId)).toBe(auditsBefore + 1);
        expect(await evidenceFor(target.targetId)).toBe(1);
        expect(await auditsFor(evidence.id)).toBe(1);
      });

      it('evidence committed before an interrupted response is recovered and reused, never duplicated', async () => {
        const base = await baseOf(target);
        const evidence = { id: `ev_interrupt_${target.targetType}`, record: evidenceInput(target, 'Interrupted locator') };
        const first = await save({
          uid: ADMIN, target, base, auditIds: ['oa_interrupt1'], evidence,
          faults: { afterEvidenceAppend: failTimes(), beforeEvidenceRead: failTimes() },
        });
        expect(first.result.kind).toBe('evidence-unverified');
        expect(first.journal).toEqual([]);
        expect(await baseOf(target)).toEqual(base);
        expect(await evidenceFor(target.targetId)).toBe(1);

        // Transient restore failure keeps the reference and exposes nothing.
        expect(await recover(ADMIN, target, evidence.id, { beforeEvidenceRead: failTimes() })).toMatchObject({ kind: 'unverified' });
        // The committed hint was never set; recovery reads the server anyway.
        const recovered = await recover(ADMIN, target, evidence.id);
        expect(recovered).toMatchObject({ kind: 'restored', record: { id: evidence.id, locator: 'Interrupted locator' } });

        const retry = await save({ uid: ADMIN, target, base, auditIds: ['oa_interrupt1'], evidence });
        expect(retry.result).toEqual({ kind: 'committed', auditId: 'oa_interrupt1' });
        expect(await evidenceFor(target.targetId)).toBe(1);
        expect(await auditsFor(evidence.id)).toBe(1);
        expect(await recover(ADMIN, target, evidence.id)).toEqual({ kind: 'linked' });
      });

      it('an interrupted evidence append whose read succeeds continues to the target write', async () => {
        const base = await baseOf(target);
        const evidence = { id: `ev_continue_${target.targetType}`, record: evidenceInput(target, 'Continue locator') };
        const { result } = await save({
          uid: ADMIN, target, base, auditIds: ['oa_continue01'], evidence, faults: { afterEvidenceAppend: failTimes() },
        });
        expect(result).toEqual({ kind: 'committed', auditId: 'oa_continue01' });
        expect((await baseOf(target)).version).toBe(base.version + 1);
        expect(await evidenceFor(target.targetId)).toBe(1);
      });

      it('superseding evidence keeps the original predecessor and rejects a changed payload under the same id', async () => {
        const base = await baseOf(target);
        const original = { id: `ev_orig_${target.targetType}`, record: evidenceInput(target, 'Original locator') };
        await save({ uid: ADMIN, target, base, auditIds: ['oa_original01'], evidence: original });
        const linked = await baseOf(target);
        const successor = { id: `ev_succ_${target.targetType}`, record: evidenceInput(target, 'Successor locator', original.id) };
        const changed = { ...successor, record: { ...successor.record, locator: 'Edited locator' } };
        const interrupted = await save({
          uid: ADMIN, target, base: linked, auditIds: ['oa_successor1'], evidence: successor,
          faults: { beforeTargetWrite: failTimes() },
        });
        expect(interrupted.result.kind).toBe('not-committed');
        const mismatch = await save({ uid: ADMIN, target, base: linked, auditIds: ['oa_successor2'], evidence: changed });
        expect(mismatch.result.kind).toBe('evidence-rejected');
        const retry = await save({ uid: ADMIN, target, base: linked, auditIds: ['oa_successor1'], evidence: successor });
        expect(retry.result).toEqual({ kind: 'committed', auditId: 'oa_successor1' });
        const stored = await raw<{ supersedesEvidenceId: string | null }>(`${C.evidence}/${successor.id}`);
        expect(stored?.supersedesEvidenceId).toBe(original.id);
        expect(await evidenceFor(target.targetId)).toBe(2);
      });

      it('losing ownership after an await stops the save before any further write', async () => {
        const base = await baseOf(target);
        let owned = true;
        const evidence = { id: `ev_abandon_${target.targetType}`, record: evidenceInput(target, 'Abandoned locator') };
        const { result, journal } = await save({
          uid: ADMIN, target, base, auditIds: ['oa_abandon001'], evidence,
          faults: { afterEvidenceAppend: async () => { owned = false; } },
          owns: async () => owned,
        });
        expect(result).toEqual({ kind: 'abandoned' });
        expect(journal).toEqual([]);
        expect(await baseOf(target)).toEqual(base);
        expect(await auditExists('oa_abandon001')).toBe(false);
      });

      describe('operation identity (review finding: superseding B after an unknown commit of A)', () => {
        let serial = 0;
        const reserve = () => `oa_ident${target.targetType.slice(0, 3)}${String(++serial).padStart(4, '0')}`;

        function intentFor(base: { version: number; lastAuditId: string }, evidence: { id: string; record: EvidenceInput }): SaveIntent {
          return {
            accountUid: ADMIN,
            target,
            baseVersion: base.version,
            baseAuditId: base.lastAuditId,
            payload: { localSummary: 'Same visible text', evidenceId: evidence.id },
            reasonCode: 'correction',
            review: {},
            evidence: { id: evidence.id, record: { ...evidence.record } },
          };
        }

        /** A commits, its response is lost and the immediate reconcile fails: the outcome is unknown. */
        async function commitAWithUnknownOutcome() {
          const base = await baseOf(target);
          const auditsBefore = await auditsFor(target.targetId);
          const evidenceA = { id: `ev_identA_${target.targetType}`, record: evidenceInput(target, 'Same locator text') };
          const opA = resolveSaveOperation(null, intentFor(base, evidenceA), reserve);
          const first = await save({
            uid: ADMIN, target, base, auditIds: [opA.auditId], evidence: evidenceA,
            change: target.targetType === 'group' ? { localSummary: 'Same visible text' } : {},
            faults: { afterTargetWrite: failTimes(), beforeTargetRead: failTimes() },
          });
          expect(first.result).toMatchObject({ kind: 'unknown', superseded: false });
          expect(await baseOf(target)).toEqual({ version: base.version + 1, lastAuditId: opA.auditId });
          // B: a new reserved evidence id superseding A, with the same visible values.
          const evidenceB = {
            id: `ev_identB_${target.targetType}`,
            record: evidenceInput(target, 'Same locator text', evidenceA.id),
          };
          const intentB = intentFor(base, evidenceB);
          const opB = resolveSaveOperation(opA, intentB, reserve);
          return { base, auditsBefore, evidenceA, evidenceB, opA, opB, intentB };
        }

        it('B never reuses A’s audit id', async () => {
          const { opA, opB, intentB } = await commitAWithUnknownOutcome();
          expect(opB.auditId).not.toBe(opA.auditId);
          expect(resolveSaveOperation(opB, intentB, reserve)).toBe(opB);
        });

        it('background reconciliation confirms A as an earlier commit and leaves B’s draft and references alone', async () => {
          const { base, opA, opB, intentB, evidenceB } = await commitAWithUnknownOutcome();
          const db = as(ADMIN);
          const outcome = await reconcileWriteAttempt({
            attempt: { target, baseVersion: base.version, baseAuditId: base.lastAuditId, auditIds: [opA.auditId] },
            actorUid: ADMIN,
            readTarget: readTargetFor(target, db),
            readAudit: adminAuditReader(db),
          });
          expect(outcome).toEqual({ kind: 'committed', auditId: opA.auditId });
          const decision = settleBackgroundOutcome(outcome, {
            operation: opB,
            draftMatches: (auditId) => auditId === opB.auditId && intentMatchesOperation(opB, intentB),
            draftOwned: true,
          });
          expect(decision).toEqual({
            kind: 'report',
            result: { kind: 'committed-earlier', auditId: opA.auditId },
            evidenceId: null,
            clearJournal: true,
            ownCommit: false,
          });
          const view = presentSaveResult(
            (decision as Extract<typeof decision, { kind: 'report' }>).result,
            { subject: name, saved: 'Saved.', stale: 'Stale.' },
          );
          expect(view).toMatchObject({ event: 'conflict', reload: false, clearEvidenceRef: false });
          expect(await raw(`${C.evidence}/${evidenceB.id}`)).toBeNull();
        });

        it('saving B before reconciliation reports the earlier commit, never success, and B recovers after reload', async () => {
          const { base, auditsBefore, evidenceA, evidenceB, opA, opB } = await commitAWithUnknownOutcome();
          const auditIds = mergeAttemptAuditIds({ baseVersion: base.version, auditIds: [opA.auditId] }, base.version, opB.auditId);
          expect(auditIds).toEqual([opA.auditId, opB.auditId]);
          const b = await save({
            uid: ADMIN, target, base, auditIds, evidence: evidenceB,
            change: target.targetType === 'group' ? { localSummary: 'Same visible text' } : {},
          });
          expect(b.result).toEqual({ kind: 'committed-earlier', auditId: opA.auditId });
          const view = presentSaveResult(b.result as Exclude<TrackedSaveResult, { kind: 'abandoned' }>, {
            subject: name, saved: 'Saved.', stale: 'Stale.',
          });
          expect(view).toMatchObject({ event: 'conflict', tone: 'warning', reload: false, clearEvidenceRef: false, markStale: true });
          expect(await baseOf(target)).toEqual({ version: base.version + 1, lastAuditId: opA.auditId });
          expect(await auditExists(opB.auditId)).toBe(false);
          expect(await auditsFor(target.targetId)).toBe(auditsBefore + 1);
          const storedB = await raw<{ supersedesEvidenceId: string | null }>(`${C.evidence}/${evidenceB.id}`);
          expect(storedB?.supersedesEvidenceId).toBe(evidenceA.id);
          expect(await evidenceFor(target.targetId)).toBe(2);
          expect(await recover(ADMIN, target, evidenceB.id)).toMatchObject({ kind: 'restored', record: { id: evidenceB.id } });

          // After reload B is a new operation on the new base; it links B without duplicating evidence.
          const reloaded = await baseOf(target);
          const opB2 = resolveSaveOperation(opB, intentFor(reloaded, evidenceB), reserve);
          expect(opB2.auditId).not.toBe(opB.auditId);
          const retry = await save({
            uid: ADMIN, target, base: reloaded, auditIds: [opB2.auditId], evidence: evidenceB,
            change: target.targetType === 'group' ? { localSummary: 'Same visible text' } : {},
          });
          expect(retry.result).toEqual({ kind: 'committed', auditId: opB2.auditId });
          const after = target.targetType === 'group' ? await group() : await lodge();
          expect(after).toMatchObject({ version: base.version + 2, lastAuditId: opB2.auditId, evidenceId: evidenceB.id });
          expect(await evidenceFor(target.targetId)).toBe(2);
          expect(await auditsFor(evidenceB.id)).toBe(1);
          expect(await auditsFor(target.targetId)).toBe(auditsBefore + 2);
          expect(await recover(ADMIN, target, evidenceB.id)).toEqual({ kind: 'linked' });
        });
      });

      it('operational controls disabled: the write is refused and nothing is committed', async () => {
        const base = await baseOf(target);
        await seed('organizationSettings/control', { enabled: false });
        const { result } = await save({ uid: ADMIN, target, base, auditIds: ['oa_disabled01'] });
        expect(result.kind).not.toBe('committed');
        expect(await auditExists('oa_disabled01')).toBe(false);
        expect(await baseOf(target)).toEqual(base);
      });
    });
  }

  describe('delegated group coordinator', () => {
    it('a denied read of an unwritten reserved id is absent only after access is confirmed', async () => {
      expect(await recover(COORDINATOR, GROUP, 'ev_never_written_1')).toEqual({ kind: 'absent' });
      expect(await recover(COORDINATOR, GROUP, 'ev_never_written_1', {}, async () => false)).toEqual({ kind: 'abandoned' });
    });

    it('a delegate cannot prove a superseded attempt, so the outcome stays unknown rather than success', async () => {
      const base = await baseOf(GROUP);
      const first = await save({
        uid: COORDINATOR, target: GROUP, base, auditIds: ['oa_delegate01'],
        faults: { afterTargetWrite: failTimes(), beforeTargetRead: failTimes() },
      });
      expect(first.result).toMatchObject({ kind: 'unknown', superseded: false });
      await save({ uid: ADMIN, target: GROUP, base: await baseOf(GROUP), auditIds: ['oa_adminlater'], change: { localSummary: 'Admin later' } });
      const db = as(COORDINATOR);
      const outcome = await reconcileWriteAttempt({
        attempt: { target: GROUP, baseVersion: base.version, baseAuditId: base.lastAuditId, auditIds: ['oa_delegate01'] },
        actorUid: COORDINATOR,
        readTarget: readTargetFor(GROUP, db),
      });
      // Audit proof is restricted by authorization (not expanded for delegates): the journal may go.
      expect(outcome).toEqual({ kind: 'unknown', superseded: true, proof: 'audit-restricted' });
      expect(journalRetainable(outcome)).toBe(false);
    });

    it('a revoked grant fails closed: the save writes nothing', async () => {
      const base = await baseOf(GROUP);
      await testEnv.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore() as unknown as Firestore;
        const grants = await getDocs(query(collection(db, C.grants), where('uid', '==', COORDINATOR)));
        for (const grant of grants.docs) await setDoc(grant.ref, { ...grant.data(), status: 'revoked' });
      });
      const evidence = { id: 'ev_revoked_append', record: evidenceInput(GROUP, 'Revoked locator') };
      const { result } = await save({
        uid: COORDINATOR, target: GROUP, base, auditIds: ['oa_revoked001'], evidence, confirmAccess: async () => false,
      });
      expect(['abandoned', 'evidence-not-recorded', 'evidence-unverified']).toContain(result.kind);
      expect(await raw(`${C.evidence}/ev_revoked_append`)).toBeNull();
      expect(await baseOf(GROUP)).toEqual(base);
    });
  });

  describe('local group creation recovery', () => {
    const LOCAL_ID = 'local-recovery-create';
    const LOCAL: TrackedTarget = { targetType: 'group', targetId: LOCAL_ID, groupId: LOCAL_ID };

    function localGroup(overrides: Partial<GroupInput> = {}): GroupInput {
      return standingGroup({
        groupId: LOCAL_ID,
        classification: 'local-committee',
        name: 'Recovery working group',
        recognition: 'proposed',
        operatingStatus: 'inactive',
        ...overrides,
      });
    }

    const readLocal = (db: Firestore) => async () => revisionOf(await getOrganizationGroupFromServer(db, LOCAL_ID));

    async function create(
      uid: string,
      auditIds: string[],
      options: { evidence?: { id: string; record: EvidenceInput } | null; faults?: SaveFaults; summary?: string } = {},
    ) {
      const db = as(uid);
      const evidenceId = options.evidence?.id ?? null;
      return executeTrackedSave({
        actor: { uid },
        writeDb: db,
        readDb: db,
        attempt: { target: LOCAL, baseVersion: null, baseAuditId: null, auditIds },
        evidence: options.evidence ?? null,
        write: (auditId) =>
          createGroup(db, { uid }, localGroup({ evidenceId, localSummary: options.summary ?? null }), 'initial-record', { auditId }),
        readTarget: readLocal(db),
        readAudit: adminAuditReader(db),
        owns: async () => true,
        confirmAccess: async () => true,
        journal: { evidenceAppended: () => undefined, targetWriteStarting: () => undefined },
        faults: options.faults,
      });
    }

    function reconcileCreate(uid: string, auditIds: string[]) {
      const db = as(uid);
      return reconcileWriteAttempt({
        attempt: { target: LOCAL, baseVersion: null, baseAuditId: null, auditIds },
        actorUid: uid,
        readTarget: readLocal(db),
        readAudit: adminAuditReader(db),
      });
    }

    for (const withEvidence of [false, true]) {
      const label = withEvidence ? 'with evidence' : 'without evidence';
      const evidence = withEvidence
        ? { id: 'ev_localcreate01', record: evidenceInput(LOCAL, 'Local create locator') }
        : null;

      it(`${label}: interrupted before the create is not committed; the identical retry creates once`, async () => {
        const auditIds = [`oa_crbefore${withEvidence ? 'ev' : 'no'}`];
        const first = await create(ADMIN, auditIds, { evidence, faults: { beforeTargetWrite: failTimes() } });
        expect(first.kind).toBe('not-committed');
        expect(await reconcileCreate(ADMIN, auditIds)).toEqual({ kind: 'not-committed' });
        expect(await raw(`${C.groups}/${LOCAL_ID}`)).toBeNull();
        const retry = await create(ADMIN, auditIds, { evidence });
        expect(retry).toEqual({ kind: 'committed', auditId: auditIds[0] });
        expect(await auditsFor(LOCAL_ID)).toBe(1);
        expect(await evidenceFor(LOCAL_ID)).toBe(withEvidence ? 1 : 0);
        expect(await raw(`${C.groups}/${LOCAL_ID}`)).toMatchObject({ version: 1, lastAuditId: auditIds[0], evidenceId: evidence?.id ?? null });
      });

      it(`${label}: interrupted after the create, reconciliation proves our create by its reserved audit id`, async () => {
        const auditIds = [`oa_crafter${withEvidence ? 'ev' : 'no'}`];
        const first = await create(ADMIN, auditIds, {
          evidence,
          faults: { afterTargetWrite: failTimes(), beforeTargetRead: failTimes() },
        });
        expect(first).toMatchObject({ kind: 'unknown', superseded: false, proof: 'target-unavailable' });
        expect(journalRetainable(first as never)).toBe(true);
        expect(await reconcileCreate(ADMIN, auditIds)).toEqual({ kind: 'committed', auditId: auditIds[0] });
        // An identical retry never creates a duplicate: it reports the earlier commit.
        const retry = await create(ADMIN, auditIds, { evidence });
        expect(['committed', 'committed-earlier']).toContain(retry.kind);
        expect(await auditsFor(LOCAL_ID)).toBe(1);
        expect(await evidenceFor(LOCAL_ID)).toBe(withEvidence ? 1 : 0);
        expect((await raw<{ version: number }>(`${C.groups}/${LOCAL_ID}`))?.version).toBe(1);
      });
    }

    it('another editor’s create is a conflict, never adopted as ours, and writes nothing of ours', async () => {
      await create(ADMIN_TWO, ['oa_crothered1'], { summary: 'Other editor created this group.' });
      const mine = ['oa_crmine0001'];
      const evidence = { id: 'ev_localconflict', record: evidenceInput(LOCAL, 'Conflicting create locator') };
      const result = await create(ADMIN, mine, { evidence, faults: { beforeTargetWrite: failTimes() } });
      expect(['conflict', 'rejected']).toContain(result.kind);
      expect(await reconcileCreate(ADMIN, mine)).toEqual({ kind: 'conflict' });
      expect(await auditExists('oa_crmine0001')).toBe(false);
      expect(await raw(`${C.groups}/${LOCAL_ID}`)).toMatchObject({ version: 1, lastAuditId: 'oa_crothered1' });
      expect(await auditsFor(LOCAL_ID)).toBe(1);
    });

    it('a create later changed by another editor is proven ours only through the audit record', async () => {
      const auditIds = ['oa_crchanged1'];
      await create(ADMIN, auditIds, { faults: { afterTargetWrite: failTimes(), beforeTargetRead: failTimes() } });
      await updateGroup(as(ADMIN_TWO), { uid: ADMIN_TWO }, LOCAL_ID, 1, { localSummary: 'Changed after create.' }, 'routine-review', {}, { auditId: 'oa_crlater001' });
      expect(await reconcileCreate(ADMIN, auditIds)).toEqual({ kind: 'committed-then-changed', auditId: 'oa_crchanged1' });
      expect(await reconcileCreate(ADMIN, ['oa_crnevermine'])).toEqual({ kind: 'conflict' });
    });
  });

  /**
   * Review 6432225618: an unresolved transaction stays recoverable until an authoritative read
   * establishes its outcome. `journalled` runs the production merge, orchestrator and presentation
   * exactly as the forms do, against one persisted journal.
   */
  describe('unresolved journal integrity', () => {
    const down = async () => {
      throw transportError();
    };
    const NOUNS = { subject: 'record', saved: 'Saved.', stale: 'Stale.' };

    interface Journal {
      baseVersion: number | null;
      auditIds: string[];
    }

    interface Spec {
      uid: string;
      target: TrackedTarget;
      base: { version: number | null; lastAuditId: string | null };
      write: (db: Firestore, auditId: string) => Promise<void>;
      readTarget: (db: Firestore) => () => Promise<TargetRevision | null>;
    }

    async function journalled(
      store: { journal: Journal | null },
      spec: Spec,
      auditId: string,
      options: { evidence?: { id: string; record: EvidenceInput } | null; faults?: SaveFaults } = {},
    ): Promise<TrackedSaveResult> {
      const db = as(spec.uid);
      const stored = store.journal;
      let journalLatest = stored?.baseVersion === spec.base.version ? stored.auditIds[stored.auditIds.length - 1] : null;
      const result = await executeTrackedSave({
        actor: { uid: spec.uid },
        writeDb: db,
        readDb: db,
        attempt: {
          target: spec.target,
          baseVersion: spec.base.version,
          baseAuditId: spec.base.lastAuditId,
          auditIds: mergeAttemptAuditIds(stored, spec.base.version, auditId),
        },
        evidence: options.evidence ?? null,
        write: (id) => spec.write(db, id),
        readTarget: spec.readTarget(db),
        readAudit: spec.uid === COORDINATOR ? undefined : adminAuditReader(db),
        owns: async () => true,
        confirmAccess: async () => true,
        journal: {
          evidenceAppended: () => undefined,
          targetWriteStarting: (ids) => {
            store.journal = { baseVersion: spec.base.version, auditIds: [...ids] };
            journalLatest = auditId;
          },
        },
        faults: options.faults,
      });
      if (result.kind !== 'abandoned') {
        const view = presentSaveResult(result, NOUNS);
        const current = store.journal;
        if (view.clearWriteRef && current && current.auditIds[current.auditIds.length - 1] === journalLatest) {
          store.journal = null;
        }
      }
      return result;
    }

    function reconcileJournal(spec: Spec, journal: Journal) {
      const db = as(spec.uid);
      return reconcileWriteAttempt({
        attempt: { target: spec.target, baseVersion: journal.baseVersion, baseAuditId: spec.base.lastAuditId, auditIds: journal.auditIds },
        actorUid: spec.uid,
        readTarget: spec.readTarget(db),
        readAudit: spec.uid === COORDINATOR ? undefined : adminAuditReader(db),
      });
    }

    const groupReader = (id: string) => (db: Firestore) => async () => revisionOf(await getOrganizationGroupFromServer(db, id));
    const settingsReader = (db: Firestore) => async () => revisionOf(await getLodgeSettingsFromServer(db));

    function localCreateSpec(uid: string, id = 'local-integrity'): Spec & { summary: (s: string) => Spec } {
      const target: TrackedTarget = { targetType: 'group', targetId: id, groupId: id };
      const make = (summary: string | null): Spec => ({
        uid,
        target,
        base: { version: null, lastAuditId: null },
        write: (db, auditId) =>
          createGroup(
            db,
            { uid },
            standingGroup({ groupId: id, classification: 'local-committee', name: 'Integrity working group', recognition: 'proposed', operatingStatus: 'inactive', localSummary: summary }),
            'initial-record',
            { auditId },
          ),
        readTarget: groupReader(id),
      });
      return { ...make(null), summary: (s) => make(s) };
    }

    function standingCreateSpec(uid: string): Spec & { summary: (s: string) => Spec } {
      const target: TrackedTarget = { targetType: 'group', targetId: 'membership', groupId: 'membership' };
      const make = (summary: string | null): Spec => ({
        uid,
        target,
        base: { version: null, lastAuditId: null },
        write: (db, auditId) =>
          createGroup(db, { uid }, standingGroup({ groupId: 'membership', localSummary: summary }), 'initial-record', { auditId }),
        readTarget: groupReader('membership'),
      });
      return { ...make(null), summary: (s) => make(s) };
    }

    for (const [label, specOf] of [
      ['local group creation', (uid: string) => localCreateSpec(uid)],
      ['standing overlay creation', (uid: string) => standingCreateSpec(uid)],
    ] as const) {
      for (const withEvidence of [false, true]) {
        it(`${label} ${withEvidence ? 'with' : 'without'} evidence: a real duplicate-create refusal during failed reconciliation keeps the journal until recovery`, async () => {
          const spec = specOf(ADMIN);
          const targetId = spec.target.targetId;
          const evidence = withEvidence
            ? { id: `ev_integrity_${targetId.slice(0, 8)}`, record: evidenceInput(spec.target, 'Integrity locator') }
            : null;
          const store: { journal: Journal | null } = { journal: null };
          // 1-3. The create commits, its response is lost and the immediate reconciliation read fails.
          const first = await journalled(store, spec, 'oa_intA0001', { evidence, faults: { afterTargetWrite: failTimes(), beforeTargetRead: down } });
          expect(first).toMatchObject({ kind: 'unknown', superseded: false, proof: 'target-unavailable' });
          expect(store.journal).toEqual({ baseVersion: null, auditIds: ['oa_intA0001'] });

          // 4-6. Identical retry: the adapter's real duplicate-create refusal, then the read fails again.
          const identical = await journalled(store, spec, 'oa_intA0001', { evidence, faults: { beforeTargetRead: down } });
          expect(identical).toMatchObject({ kind: 'rejected-unresolved', superseded: false, proof: 'target-unavailable' });
          expect((identical as { error: unknown }).error).toBeInstanceOf(OrganizationValidationError);
          expect(String((identical as { error: Error }).error.message)).toContain('That group already exists.');
          expect(presentSaveResult(identical as never, NOUNS)).toMatchObject({ event: 'unknown', clearWriteRef: false, clearEvidenceRef: false });
          expect(store.journal).toEqual({ baseVersion: null, auditIds: ['oa_intA0001'] });

          // Modified retry: a new audit id joins the journal; the earliest id is never lost.
          const modified = await journalled(store, spec.summary('Modified retry'), 'oa_intB0001', { faults: { beforeTargetRead: down } });
          expect(modified.kind).toBe('rejected-unresolved');
          expect(store.journal).toEqual({ baseVersion: null, auditIds: ['oa_intA0001', 'oa_intB0001'] });

          // Repeated identical retries never duplicate audits or evidence.
          await journalled(store, spec.summary('Modified retry'), 'oa_intB0001', { faults: { beforeTargetRead: down } });
          expect(store.journal?.auditIds).toEqual(['oa_intA0001', 'oa_intB0001']);
          expect(await auditsFor(targetId)).toBe(1);
          expect(await evidenceFor(targetId)).toBe(withEvidence ? 1 : 0);
          expect(await auditExists('oa_intB0001')).toBe(false);
          expect(await raw(`${C.groups}/${targetId}`)).toMatchObject({ version: 1, lastAuditId: 'oa_intA0001' });

          // Reload while unresolved: the journal still proves the earliest commit once reads recover.
          expect(await reconcileJournal(spec, store.journal!)).toEqual({ kind: 'committed', auditId: 'oa_intA0001' });
          // Connectivity returns during a save: the earlier commit is reported and only then settled.
          const recovered = await journalled(store, spec.summary('Modified retry'), 'oa_intB0001');
          expect(recovered).toEqual({ kind: 'committed-earlier', auditId: 'oa_intA0001' });
          expect(store.journal).toBeNull();
          expect(await auditsFor(targetId)).toBe(1);
          expect(await evidenceFor(targetId)).toBe(withEvidence ? 1 : 0);
        });
      }
    }

    it('an identical create retry whose read recovers proves its own commit', async () => {
      const spec = localCreateSpec(ADMIN);
      const store: { journal: Journal | null } = { journal: null };
      await journalled(store, spec, 'oa_intOwn001', { faults: { afterTargetWrite: failTimes(), beforeTargetRead: down } });
      expect(await journalled(store, spec, 'oa_intOwn001')).toEqual({ kind: 'committed', auditId: 'oa_intOwn001' });
      expect(store.journal).toBeNull();
      expect(await auditsFor(spec.target.targetId)).toBe(1);
    });

    it('a validation refusal with a readable target that proves nothing committed is an ordinary rejection', async () => {
      await createGroup(as(ADMIN_TWO), { uid: ADMIN_TWO }, standingGroup({ groupId: 'membership' }), 'initial-record', { auditId: 'oa_intOther1' });
      const spec = standingCreateSpec(ADMIN);
      const store: { journal: Journal | null } = { journal: null };
      const result = await journalled(store, spec, 'oa_intMine01');
      expect(result.kind).toBe('rejected');
      expect(store.journal).toBeNull();
      expect(await auditExists('oa_intMine01')).toBe(false);
    });

    it('Trustee settings initialization: a duplicate initialization during failed reconciliation stays unresolved', async () => {
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await deleteDoc(doc(context.firestore() as unknown as Firestore, `${C.settings}/lodge`));
      });
      const settingsCreate = (reviewBy: string): Spec => ({
        uid: ADMIN,
        target: SETTINGS,
        base: { version: null, lastAuditId: null },
        write: (db, auditId) =>
          setTrusteeConfiguration(
            db,
            { uid: ADMIN },
            { trusteeModel: 'unknown', verificationStatus: 'unverified', verifiedDate: null, reviewBy, evidenceId: null } as never,
            null,
            'trustee-configuration',
            {},
            { auditId },
          ),
        readTarget: settingsReader,
      });
      const auditsBefore = await auditsFor('lodge');
      const store: { journal: Journal | null } = { journal: null };
      const first = await journalled(store, settingsCreate('2027-06-01'), 'oa_intSet001', {
        faults: { afterTargetWrite: failTimes(), beforeTargetRead: down },
      });
      expect(first).toMatchObject({ kind: 'unknown', proof: 'target-unavailable' });
      for (const [auditId, reviewBy] of [['oa_intSet001', '2027-06-01'], ['oa_intSet002', '2027-07-01']] as const) {
        const retry = await journalled(store, settingsCreate(reviewBy), auditId, { faults: { beforeTargetRead: down } });
        expect(['unknown', 'rejected-unresolved']).toContain(retry.kind);
        expect(presentSaveResult(retry as never, NOUNS).clearWriteRef).toBe(false);
      }
      expect(store.journal).toEqual({ baseVersion: null, auditIds: ['oa_intSet001', 'oa_intSet002'] });
      expect(await auditsFor('lodge')).toBe(auditsBefore + 1);
      expect(await reconcileJournal(settingsCreate('2027-07-01'), store.journal!)).toEqual({ kind: 'committed', auditId: 'oa_intSet001' });
      expect(await journalled(store, settingsCreate('2027-07-01'), 'oa_intSet002')).toEqual({ kind: 'committed-earlier', auditId: 'oa_intSet001' });
      expect(store.journal).toBeNull();
      expect((await lodge())?.lastAuditId).toBe('oa_intSet001');
    });

    const updateSpec = (uid: string, target: TrackedTarget, base: { version: number; lastAuditId: string }, n: number): Spec => ({
      uid,
      target,
      base,
      write: (db, auditId) =>
        target.targetType === 'group'
          ? updateGroup(db, { uid }, 'activities', base.version, { localSummary: `Attempt ${n}` }, 'routine-review', {}, { auditId })
          : setTrusteeConfiguration(
              db,
              { uid },
              { trusteeModel: 'unknown', verificationStatus: 'unverified', verifiedDate: null, reviewBy: `2027-0${(n % 9) + 1}-01`, evidenceId: null } as never,
              base.version,
              'trustee-configuration',
              {},
              { auditId },
            ),
      readTarget: target.targetType === 'group' ? groupReader('activities') : settingsReader,
    });

    for (const [label, uid, target] of [
      ['administrator group update', ADMIN, GROUP],
      ['administrator Trustee settings update', ADMIN, SETTINGS],
      ['delegated coordinator group update', COORDINATOR, GROUP],
    ] as const) {
      it(`${label}: more than ${MAX_JOURNAL_ATTEMPTS} distinct attempts never evict the earliest commit; capacity refuses safely`, async () => {
        const base = await baseOf(target);
        const auditsBefore = await auditsFor(target.targetId);
        const evidenceBefore = await evidenceFor(target.targetId);
        const store: { journal: Journal | null } = { journal: null };
        const first = await journalled(store, updateSpec(uid, target, base, 0), 'oa_capA00000', {
          faults: { afterTargetWrite: failTimes(), beforeTargetRead: down },
        });
        expect(first).toMatchObject({ kind: 'unknown', proof: 'target-unavailable' });
        const ids = ['oa_capA00000'];
        for (let n = 1; n < MAX_JOURNAL_ATTEMPTS; n += 1) {
          const id = `oa_capB0000${n}`;
          const result = await journalled(store, updateSpec(uid, target, base, n), id, { faults: { beforeTargetRead: down } });
          expect(result.kind).toBe('unknown');
          ids.push(id);
          expect(store.journal?.auditIds).toEqual(ids);
        }
        expect(store.journal?.auditIds).toHaveLength(MAX_JOURNAL_ATTEMPTS);

        // At capacity a distinct attempt is refused before any evidence or target write.
        const evidence = { id: `ev_capacity_${target.targetType}`, record: evidenceInput(target, 'Capacity locator') };
        const refused = await journalled(store, updateSpec(uid, target, base, 9), 'oa_capOver01', {
          evidence,
          faults: { beforeTargetRead: down },
        });
        expect(refused).toEqual({ kind: 'journal-full', superseded: false, proof: 'target-unavailable' });
        expect(presentSaveResult(refused as never, NOUNS)).toMatchObject({ event: 'unknown', clearWriteRef: false });
        expect(store.journal?.auditIds).toEqual(ids);
        expect(await raw(`${C.evidence}/${evidence.id}`)).toBeNull();
        expect(await auditExists('oa_capOver01')).toBe(false);

        // An identical retry of a journalled attempt stays possible at capacity.
        const identical = await journalled(store, updateSpec(uid, target, base, 3), 'oa_capB00003', { faults: { beforeTargetRead: down } });
        expect(identical.kind).toBe('unknown');
        expect(store.journal?.auditIds).toHaveLength(MAX_JOURNAL_ATTEMPTS);
        expect(store.journal?.auditIds[0]).toBe('oa_capA00000');

        // Connectivity returns: admission reconciles first and recognises the earliest commit.
        const recovered = await journalled(store, updateSpec(uid, target, base, 9), 'oa_capOver01', { evidence });
        expect(recovered).toEqual({ kind: 'committed-earlier', auditId: 'oa_capA00000' });
        expect(store.journal).toBeNull();
        expect(await baseOf(target)).toEqual({ version: base.version + 1, lastAuditId: 'oa_capA00000' });
        expect(await auditsFor(target.targetId)).toBe(auditsBefore + 1);
        expect(await evidenceFor(target.targetId)).toBe(evidenceBefore);
        for (const id of ids.slice(1)) expect(await auditExists(id)).toBe(false);
      });
    }

    it('admission that proves no earlier attempt committed restarts the journal with the new attempt alone', async () => {
      const base = await baseOf(GROUP);
      const store: { journal: Journal | null } = { journal: null };
      for (let n = 0; n < MAX_JOURNAL_ATTEMPTS; n += 1) {
        const result = await journalled(store, updateSpec(ADMIN, GROUP, base, n), `oa_capNone0${n}`, {
          faults: { beforeTargetWrite: failTimes(), beforeTargetRead: down },
        });
        expect(result.kind).toBe('unknown');
      }
      expect(store.journal?.auditIds).toHaveLength(MAX_JOURNAL_ATTEMPTS);
      const next = await journalled(store, updateSpec(ADMIN, GROUP, base, 9), 'oa_capNone99');
      expect(next).toEqual({ kind: 'committed', auditId: 'oa_capNone99' });
      expect(store.journal).toBeNull();
      expect(await baseOf(GROUP)).toEqual({ version: base.version + 1, lastAuditId: 'oa_capNone99' });
    });

    it('local creation at capacity: duplicate-create refusals accumulate and the earliest create is still adopted', async () => {
      const spec = localCreateSpec(ADMIN, 'local-capacity');
      const store: { journal: Journal | null } = { journal: null };
      await journalled(store, spec, 'oa_ccA000000', { faults: { afterTargetWrite: failTimes(), beforeTargetRead: down } });
      for (let n = 1; n < MAX_JOURNAL_ATTEMPTS; n += 1) {
        const result = await journalled(store, spec.summary(`Attempt ${n}`), `oa_ccB00000${n}`, { faults: { beforeTargetRead: down } });
        expect(result.kind).toBe('rejected-unresolved');
      }
      const refused = await journalled(store, spec.summary('Over capacity'), 'oa_ccOver001', { faults: { beforeTargetRead: down } });
      expect(refused.kind).toBe('journal-full');
      expect(store.journal?.auditIds[0]).toBe('oa_ccA000000');
      expect(await journalled(store, spec.summary('Over capacity'), 'oa_ccOver001')).toEqual({ kind: 'committed-earlier', auditId: 'oa_ccA000000' });
      expect(store.journal).toBeNull();
      expect(await auditsFor('local-capacity')).toBe(1);
    });

    it('a revoked delegate at capacity is refused without writing evidence or the target', async () => {
      const base = await baseOf(GROUP);
      const store: { journal: Journal | null } = { journal: null };
      for (let n = 0; n < MAX_JOURNAL_ATTEMPTS; n += 1) {
        await journalled(store, updateSpec(COORDINATOR, GROUP, base, n), `oa_revCap0${n}`, {
          faults: { beforeTargetWrite: failTimes(), beforeTargetRead: down },
        });
      }
      await testEnv.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore() as unknown as Firestore;
        const grants = await getDocs(query(collection(db, C.grants), where('uid', '==', COORDINATOR)));
        for (const grant of grants.docs) await setDoc(grant.ref, { ...grant.data(), status: 'revoked' });
      });
      const evidence = { id: 'ev_revoked_capacity', record: evidenceInput(GROUP, 'Revoked capacity locator') };
      const result = await journalled(store, updateSpec(COORDINATOR, GROUP, base, 9), 'oa_revCap99', { evidence });
      expect(['journal-full', 'unknown', 'evidence-not-recorded', 'evidence-unverified']).toContain(result.kind);
      expect(store.journal?.auditIds).toHaveLength(MAX_JOURNAL_ATTEMPTS);
      expect(await raw(`${C.evidence}/${evidence.id}`)).toBeNull();
      expect(await auditExists('oa_revCap99')).toBe(false);
      expect(await baseOf(GROUP)).toEqual(base);
    });
  });
});
