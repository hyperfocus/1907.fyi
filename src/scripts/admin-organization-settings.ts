import {
  applyReviewStamps,
  containsContactDetails,
  evidenceProblems,
  evidenceSupports,
  lodgeVerificationFields,
  trusteeConfigurationProblems,
  trusteeModelChangeAllowed,
} from '../lib/organization/operations/lifecycle';
import type {
  EvidenceKind,
  LodgeSettingsRecord,
  TrusteeConfiguration,
  VerificationStatus,
} from '../lib/organization/operations/types';
import { FormController } from '../lib/ui/form-controller';
import { createAsyncAction } from '../lib/ui/async-action';
import { OperationLock } from '../lib/ui/operation-lock';
import { StaleEditorGuard } from '../lib/ui/stale-editor';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import {
  clearSettingsPendingRef,
  matchingSettingsPendingRef,
  purgeAllPendingEvidenceStorage,
  purgeLegacyPendingEvidenceStorage,
  installOrganizationEvidenceDelayHook,
  readSettingsPendingRef,
  waitForOrganizationEvidenceDelay,
  waitForOrganizationTargetResponseDelay,
  waitForOrganizationTargetWriteDelay,
  writeSettingsPendingRef,
  type OpaquePendingEvidenceRef,
} from './admin-organization-evidence-recovery';
import {
  accessSnapshotMatches,
  clearDerivedOrganizationText,
  clearFormControls,
  controlBannerText,
  createLatestRefreshQueue,
  deliberateReviewIntent,
  setOrganizationStatus,
  snapshotAccess,
  subscribeOrganizationPage,
  waitForSettledOrganizationAccess,
  writeBlockedReason,
  type OrganizationAccessSnapshot,
  type OrganizationRuntimeState,
} from './admin-organization-shared';
import { classifyTargetSaveOutcome, evidencePredecessorId } from '../lib/organization/operations/save-lifecycle';

type SettingsDoc = LodgeSettingsRecord & { id: string };

const STALE_MESSAGE =
  'Trustee settings changed since you opened them. Your edits are preserved, but saving stays blocked until you reload.';

const opLock = new OperationLock();
const staleEditor = new StaleEditorGuard();
const refreshQueue = createLatestRefreshQueue();
let runtime: OrganizationRuntimeState | null = null;
let loaded: SettingsDoc | null = null;
let formUi: FormController | null = null;
let pageGeneration = 0;
/** Invalidates in-flight restore/save/supersede work when Clear, replace, or reload happens. */
let evidenceOpGeneration = 0;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function snapshot(): string {
  return JSON.stringify({
    model: el<HTMLSelectElement>('org-settings-model').value,
    verificationStatus: el<HTMLSelectElement>('org-settings-verification').value,
    verifiedDate: el<HTMLInputElement>('org-settings-verified-date').value,
    reviewBy: el<HTMLInputElement>('org-settings-review-by').value,
    reverify: el<HTMLInputElement>('org-settings-reverify').checked,
    evidenceKind: el<HTMLSelectElement>('org-settings-evidence-kind').value,
    evidenceObserved: el<HTMLInputElement>('org-settings-evidence-observed').value,
    evidenceLocator: el<HTMLInputElement>('org-settings-evidence-locator').value,
  });
}

function clearEvidenceDraftFields(): void {
  el<HTMLSelectElement>('org-settings-evidence-kind').value = '';
  el<HTMLInputElement>('org-settings-evidence-observed').value = '';
  el<HTMLInputElement>('org-settings-evidence-locator').value = '';
  el<HTMLInputElement>('org-settings-pending-evidence-id').value = '';
}

function invalidateEvidenceOperations(): void {
  evidenceOpGeneration += 1;
}

function currentSettingsEvidenceAttempt(): string {
  return el<HTMLInputElement>('org-settings-pending-evidence-id').value || loaded?.evidenceId || '';
}

function clearPrivateSettingsDom(): void {
  loaded = null;
  pageGeneration += 1;
  invalidateEvidenceOperations();
  clearFormControls(el<HTMLFormElement>('organization-settings-form'));
  clearDerivedOrganizationText();
  el<HTMLElement>('organization-settings-denied').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
  formUi?.clearErrors();
  formUi?.markClean();
  staleEditor.clear();
}

/** Clear private DOM. Purge opaque recovery only when a settled session is actually lost. */
function clearPrivateSettingsState(options: { purgeRecovery?: boolean } = {}): void {
  const purgeRecovery = options.purgeRecovery ?? Boolean(runtime);
  clearPrivateSettingsDom();
  runtime = null;
  if (purgeRecovery) purgeAllPendingEvidenceStorage();
}

function hidePrivateSettingsForm(): void {
  el<HTMLFormElement>('organization-settings-form').hidden = true;
  el<HTMLElement>('organization-settings-denied').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
}

function syncEvidenceRecoveryUi(): void {
  const pendingId = el<HTMLInputElement>('org-settings-pending-evidence-id').value;
  const box = document.getElementById('org-settings-evidence-recovery');
  const text = document.querySelector('[data-org-settings-evidence-recovery-text]');
  if (!(box instanceof HTMLElement)) return;
  box.hidden = !pendingId;
  if (text) {
    text.textContent = pendingId
      ? `A reserved settings evidence attempt ${pendingId} is outstanding. Retry the identical locator, start a new superseding locator, or clear the pending attempt.`
      : '';
  }
}

function canReadSettingsEvidence(state: OrganizationRuntimeState): boolean {
  return state.role === 'administrator';
}

async function waitForEvidenceDelay(kind: 'read' | 'write'): Promise<void> {
  installOrganizationEvidenceDelayHook();
  await waitForOrganizationEvidenceDelay(kind);
}

function settingsAccessStillCurrent(access: OrganizationAccessSnapshot, generation: number): boolean {
  if (generation !== pageGeneration || !accessSnapshotMatches(access) || !runtime) return false;
  return runtime.uid === access.uid && runtime.accessKey === access.accessKey;
}

async function settingsAccessStillCurrentAfterSettle(
  access: OrganizationAccessSnapshot,
  generation: number,
): Promise<boolean> {
  if (!(await waitForSettledOrganizationAccess(access))) return false;
  return settingsAccessStillCurrent(access, generation);
}

async function settingsAttemptStillAuthorizedAfterSettle(
  access: OrganizationAccessSnapshot,
  generation: number,
): Promise<boolean> {
  return (await settingsAccessStillCurrentAfterSettle(access, generation)) && Boolean(runtime) && canReadSettingsEvidence(runtime!);
}

function settingsAttemptStillAuthorized(access: OrganizationAccessSnapshot, generation: number): boolean {
  return settingsAccessStillCurrent(access, generation) && Boolean(runtime) && canReadSettingsEvidence(runtime!);
}

function settingsSupersedeStillCurrent(
  access: OrganizationAccessSnapshot,
  generation: number,
  previousPending: string,
  opGeneration: number,
  expectedUid: string,
): boolean {
  return (
    settingsAttemptStillAuthorized(access, generation) &&
    runtime?.uid === expectedUid &&
    evidenceOpGeneration === opGeneration &&
    currentSettingsEvidenceAttempt() === previousPending
  );
}

function settingsSaveAttemptStillCurrent(pendingEvidenceId: string | null): boolean {
  if (!runtime) return false;
  if (!pendingEvidenceId) return true;
  const currentPending = el<HTMLInputElement>('org-settings-pending-evidence-id').value;
  if (currentPending && currentPending !== pendingEvidenceId) return false;
  const stored = matchingSettingsPendingRef(runtime.uid, pendingEvidenceId);
  return currentPending === pendingEvidenceId || Boolean(stored);
}

function settingsSaveStillOwnsCompletion(
  access: OrganizationAccessSnapshot,
  generation: number,
  opGeneration: number,
  pendingEvidenceId: string | null,
): boolean {
  return (
    settingsAccessStillCurrent(access, generation) &&
    evidenceOpGeneration === opGeneration &&
    settingsSaveAttemptStillCurrent(pendingEvidenceId)
  );
}

function saveOperationBusy(): boolean {
  return opLock.isBusy;
}

async function settingsSaveStillOwnsCompletionAfterSettle(
  access: OrganizationAccessSnapshot,
  generation: number,
  opGeneration: number,
  pendingEvidenceId: string | null,
): Promise<boolean> {
  if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return false;
  return settingsSaveStillOwnsCompletion(access, generation, opGeneration, pendingEvidenceId);
}

async function reconcileOutstandingSettingsSave(
  state: OrganizationRuntimeState,
  access: OrganizationAccessSnapshot,
  generation: number,
): Promise<void> {
  if (opLock.isBusy) return;
  if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
  const stored = readSettingsPendingRef(state.uid);
  if (!stored || stored.targetType !== 'settings' || !state.persistenceAvailable) return;
  try {
    const { organizationClientDb, getOrganizationEvidenceFromServer, getLodgeSettingsFromServer } =
      await import('../lib/firebase/organization');
    const target = await getLodgeSettingsFromServer(organizationClientDb());
    if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
    const evidence = stored.committed
      ? await getOrganizationEvidenceFromServer(organizationClientDb(), stored.pendingId)
      : null;
    if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
    const outcome = classifyTargetSaveOutcome({
      previousVersion: loaded?.version ?? null,
      previousEvidenceId: loaded?.evidenceId ?? null,
      pendingEvidenceId: stored.pendingId,
      targetVersion: target?.version ?? null,
      targetEvidenceId: target?.evidenceId ?? null,
    });
    if (outcome === 'committed') {
      el<HTMLInputElement>('org-settings-pending-evidence-id').value = '';
      clearSettingsPendingRef(state.uid);
      syncEvidenceRecoveryUi();
      if (runtime) await loadSettings(runtime, access);
      return;
    }
    if (outcome === 'conflict') {
      staleEditor.markStale();
      setOrganizationStatus(el('organization-admin-status'), STALE_MESSAGE, 'error');
      syncEvidenceRecoveryUi();
      return;
    }
    if (evidence) {
      setOrganizationStatus(
        el('organization-admin-status'),
        'Evidence was recorded, but the Trustee save is incomplete. Retry the identical attempt or reload.',
        'warning',
      );
    }
    syncEvidenceRecoveryUi();
  } catch {
    if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
    setOrganizationStatus(
      el('organization-admin-status'),
      'The Trustee save outcome is unknown. Retry the identical attempt or reload after access is confirmed.',
      'warning',
    );
  }
}

function disableSettingsFormControls(): void {
  el<HTMLFormElement>('organization-settings-form')
    .querySelectorAll('input, select, textarea, button')
    .forEach((node) => {
      if (
        node instanceof HTMLInputElement ||
        node instanceof HTMLSelectElement ||
        node instanceof HTMLTextAreaElement ||
        node instanceof HTMLButtonElement
      ) {
        node.disabled = true;
      }
    });
}

function applySaveLockChrome(busy: boolean): void {
  const form = el<HTMLFormElement>('organization-settings-form');
  form.setAttribute('aria-busy', busy ? 'true' : 'false');
  if (busy) {
    disableSettingsFormControls();
    setOrganizationStatus(el('organization-admin-status'), 'Saving Trustee settings…');
    return;
  }
  if (!runtime || form.hidden) return;
  setWritable(!writeBlockedReason(runtime));
}

async function restorePendingAttempt(
  state: OrganizationRuntimeState,
  options: { access?: OrganizationAccessSnapshot; generation?: number; opGeneration?: number } = {},
): Promise<boolean> {
  const access = options.access ?? snapshotAccess(state);
  const generation = options.generation ?? pageGeneration;
  const opGeneration = options.opGeneration ?? evidenceOpGeneration;
  if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return false;
  if (evidenceOpGeneration !== opGeneration) return true;

  purgeLegacyPendingEvidenceStorage();
  const stored = readSettingsPendingRef(state.uid);
  if (!stored || stored.targetType !== 'settings') {
    if (settingsAccessStillCurrent(access, generation)) syncEvidenceRecoveryUi();
    return settingsAccessStillCurrent(access, generation);
  }
  if (!canReadSettingsEvidence(state)) {
    if (settingsAccessStillCurrent(access, generation)) {
      clearSettingsPendingRef(state.uid);
      clearEvidenceDraftFields();
      syncEvidenceRecoveryUi();
    }
    return settingsAccessStillCurrent(access, generation);
  }

  if (!settingsAttemptStillAuthorized(access, generation)) return false;
  el<HTMLInputElement>('org-settings-pending-evidence-id').value = stored.pendingId;
  if (!stored.committed || !state.persistenceAvailable) {
    if (settingsAccessStillCurrent(access, generation)) syncEvidenceRecoveryUi();
    return settingsAccessStillCurrent(access, generation);
  }

  try {
    const { organizationClientDb, getOrganizationEvidenceFromServer, getLodgeSettingsFromServer } =
      await import('../lib/firebase/organization');
    await waitForEvidenceDelay('read');
    const evidence = await getOrganizationEvidenceFromServer(organizationClientDb(), stored.pendingId);
    if (!(await settingsAttemptStillAuthorizedAfterSettle(access, generation))) return false;
    if (evidenceOpGeneration !== opGeneration) return settingsAccessStillCurrent(access, generation);
    const current = matchingSettingsPendingRef(state.uid, stored.pendingId);
    if (!current) {
      syncEvidenceRecoveryUi();
      return true;
    }
    if (!evidence || evidence.targetType !== 'settings' || evidence.targetId !== 'lodge') {
      syncEvidenceRecoveryUi();
      return true;
    }
    const target = await getLodgeSettingsFromServer(organizationClientDb());
    if (!(await settingsAttemptStillAuthorizedAfterSettle(access, generation))) return false;
    if (evidenceOpGeneration !== opGeneration) return settingsAccessStillCurrent(access, generation);
    if (target?.evidenceId === stored.pendingId) {
      el<HTMLInputElement>('org-settings-pending-evidence-id').value = '';
      clearSettingsPendingRef(state.uid);
      syncEvidenceRecoveryUi();
      return true;
    }
    el<HTMLSelectElement>('org-settings-evidence-kind').value = evidence.kind;
    el<HTMLInputElement>('org-settings-evidence-observed').value = evidence.observedDate;
    el<HTMLInputElement>('org-settings-evidence-locator').value = evidence.locator;
    if (evidence.reviewBy) el<HTMLInputElement>('org-settings-review-by').value = evidence.reviewBy;
  } catch {
    if (!(await settingsAttemptStillAuthorizedAfterSettle(access, generation))) return false;
    if (evidenceOpGeneration !== opGeneration) return settingsAccessStillCurrent(access, generation);
    const current = matchingSettingsPendingRef(state.uid, stored.pendingId);
    if (!current) {
      syncEvidenceRecoveryUi();
      return true;
    }
    clearSettingsPendingRef(state.uid);
    clearEvidenceDraftFields();
  }
  if (!settingsAccessStillCurrent(access, generation)) return false;
  if (evidenceOpGeneration !== opGeneration) return true;
  syncEvidenceRecoveryUi();
  return true;
}

function rememberOpaquePending(
  uid: string,
  pendingId: string,
  supersedesEvidenceId: string | null,
  committed: boolean,
): OpaquePendingEvidenceRef | null {
  if (!runtime || runtime.uid !== uid) return null;
  const existing = matchingSettingsPendingRef(uid, pendingId);
  const ref: OpaquePendingEvidenceRef = {
    version: 2,
    pendingId,
    targetType: 'settings',
    targetId: 'lodge',
    groupId: null,
    supersedesEvidenceId: existing ? existing.supersedesEvidenceId : supersedesEvidenceId,
    committed: committed || existing?.committed === true,
  };
  writeSettingsPendingRef(uid, ref);
  return ref;
}

function fillForm(record: SettingsDoc | null): void {
  invalidateEvidenceOperations();
  loaded = record;
  el<HTMLInputElement>('org-settings-version').value = record ? String(record.version) : '';
  el<HTMLInputElement>('org-settings-evidence-id').value = record?.evidenceId ?? '';
  el<HTMLInputElement>('org-settings-pending-evidence-id').value = '';
  el<HTMLSelectElement>('org-settings-model').value = record?.trusteeModel ?? 'unknown';
  el<HTMLSelectElement>('org-settings-verification').value = record?.verificationStatus ?? 'unverified';
  el<HTMLInputElement>('org-settings-verified-date').value = record?.verifiedDate ?? '';
  el<HTMLInputElement>('org-settings-review-by').value = record?.reviewBy ?? '';
  el<HTMLInputElement>('org-settings-reverify').checked = false;
  el<HTMLSelectElement>('org-settings-evidence-kind').value = '';
  el<HTMLInputElement>('org-settings-evidence-observed').value = '';
  el<HTMLInputElement>('org-settings-evidence-locator').value = '';
  const dependents = document.querySelector('[data-org-settings-dependents]');
  if (dependents) {
    dependents.textContent = record
      ? `Current Trustee-dependent assignments: ${record.activeDependentAssignments}. A model change needs zero.`
      : 'No lodge settings document yet. The Trustee model is treated as unknown until recorded.';
  }
  const evidence = document.querySelector('[data-org-settings-current-evidence]');
  if (evidence) {
    evidence.textContent = record?.evidenceId
      ? `Current evidence id: ${record.evidenceId}`
      : 'No settings evidence linked yet.';
  }
  staleEditor.clear();
  formUi?.clearErrors();
  formUi?.markClean();
}

function setWritable(enabled: boolean): void {
  el<HTMLFormElement>('organization-settings-form')
    .querySelectorAll('input, select, textarea, button')
    .forEach((node) => {
      if (
        !(
          node instanceof HTMLInputElement ||
          node instanceof HTMLSelectElement ||
          node instanceof HTMLTextAreaElement ||
          node instanceof HTMLButtonElement
        )
      ) {
        return;
      }
      if (node.id === 'org-settings-reload') {
        node.disabled = opLock.isBusy;
        return;
      }
      node.disabled = !enabled || opLock.isBusy;
    });
}

function readEvidenceDraftFields(): {
  kind: string;
  locator: string;
  observedDate: string;
  partial: boolean;
  complete: boolean;
} {
  const kind = el<HTMLSelectElement>('org-settings-evidence-kind').value;
  const locator = el<HTMLInputElement>('org-settings-evidence-locator').value.trim();
  const observedDate = el<HTMLInputElement>('org-settings-evidence-observed').value;
  const any = Boolean(kind || locator || observedDate);
  const complete = Boolean(kind && locator && observedDate);
  return { kind, locator, observedDate, partial: any && !complete, complete };
}

async function loadSettings(state: OrganizationRuntimeState, access: OrganizationAccessSnapshot): Promise<void> {
  const form = el<HTMLFormElement>('organization-settings-form');
  const denied = el<HTMLElement>('organization-settings-denied');
  form.hidden = true;
  denied.hidden = true;
  loaded = null;
  const generation = pageGeneration;
  if (!(await waitForSettledOrganizationAccess(access))) return;

  if (state.role !== 'administrator') {
    denied.hidden = false;
    setOrganizationStatus(el('organization-admin-status'), 'Trustee settings are administrator-only.', 'error');
    return;
  }

  if (!state.persistenceAvailable) {
    fillForm(null);
    const restored = await restorePendingAttempt(state, { access, generation });
    if (!restored || !accessSnapshotMatches(access) || generation !== pageGeneration) return;
    setWritable(false);
    form.hidden = false;
    setOrganizationStatus(
      el('organization-admin-status'),
      'Organization persistence is off in this build. Trustee settings remain unknown.',
      'warning',
    );
    return;
  }

  const { organizationClientDb, getLodgeSettingsFromServer } = await import('../lib/firebase/organization');
  const record = await getLodgeSettingsFromServer(organizationClientDb());
  if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
  fillForm(record);
  const restored = await restorePendingAttempt(state, { access, generation });
  if (!restored || !accessSnapshotMatches(access) || generation !== pageGeneration) return;
  setWritable(!writeBlockedReason(state));
  form.hidden = false;
  setOrganizationStatus(
    el('organization-admin-status'),
    record ? `Trustee model: ${record.trusteeModel}.` : 'Trustee model unknown — no lodge settings document.',
  );
}

async function saveSettings(): Promise<void> {
  if (!runtime || runtime.role !== 'administrator') return;
  const access = snapshotAccess(runtime);
  const generation = pageGeneration;
  const opGeneration = evidenceOpGeneration;
  const expectedLoaded = loaded;
  const expectedUid = access.uid;
  if (staleEditor.needsReconcile) {
    notify(STALE_MESSAGE, 'error');
    setOrganizationStatus(el('organization-admin-status'), STALE_MESSAGE, 'error');
    return;
  }
  const blocked = writeBlockedReason(runtime);
  if (blocked) {
    notify(blocked, 'error');
    setOrganizationStatus(el('organization-admin-status'), blocked, 'error');
    return;
  }

  const evidenceFields = readEvidenceDraftFields();
  if (evidenceFields.partial) {
    formUi?.showFieldErrors([
      {
        field: 'evidenceLocator',
        message: 'Finish the settings evidence locator (kind, observed date, and locator) or clear those fields.',
      },
    ]);
    return;
  }

  const trusteeModel = el<HTMLSelectElement>('org-settings-model').value as TrusteeConfiguration;
  const verificationStatus = el<HTMLSelectElement>('org-settings-verification').value as VerificationStatus;
  const verifiedDate = el<HTMLInputElement>('org-settings-verified-date').value || null;
  const reviewBy = el<HTMLInputElement>('org-settings-review-by').value || null;
  const hasEvidenceDraft = evidenceFields.complete;

  if (evidenceFields.locator && containsContactDetails(evidenceFields.locator)) {
    formUi?.showFieldErrors([{ field: 'evidenceLocator', message: 'Do not put contact details in an evidence locator.' }]);
    return;
  }

  let pendingEvidenceId: string | null = null;
  let evidenceId = el<HTMLInputElement>('org-settings-evidence-id').value || null;
  if (hasEvidenceDraft) {
    pendingEvidenceId =
      el<HTMLInputElement>('org-settings-pending-evidence-id').value ||
      `ev_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    evidenceId = pendingEvidenceId;
  }

  const payload = {
    trusteeModel,
    verificationStatus,
    verifiedDate: verificationStatus === 'verified' ? verifiedDate : null,
    reviewBy,
    evidenceId,
  };

  const intent = deliberateReviewIntent({
    nextVerification: verificationStatus,
    beforeVerification: expectedLoaded?.verificationStatus ?? null,
    reverify: el<HTMLInputElement>('org-settings-reverify').checked,
  });

  if (
    expectedLoaded &&
    expectedLoaded.verificationStatus === 'verified' &&
    !intent.verify &&
    (expectedLoaded.trusteeModel !== trusteeModel ||
      expectedLoaded.evidenceId !== evidenceId ||
      expectedLoaded.verifiedDate !== verifiedDate)
  ) {
    if (trusteeModel !== 'unknown' && verificationStatus === 'verified') {
      formUi?.showFailure(
        new Error(
          'A known Trustee model cannot drop to needs-review. Check “Re-verify this Trustee configuration revision” (with fresh evidence when needed), or set the model to unknown.',
        ),
      );
      return;
    }
  }

  if (expectedLoaded && !trusteeModelChangeAllowed(expectedLoaded, trusteeModel)) {
    formUi?.showFailure(
      new Error(
        `There are ${expectedLoaded.activeDependentAssignments} current Trustee-dependent assignment(s). End or void those seats before changing the Trustee structure. No evidence was written.`,
      ),
    );
    notify('Trustee model change blocked by dependent seats.', 'error');
    return;
  }

  const existingPending = pendingEvidenceId
    ? matchingSettingsPendingRef(expectedUid, pendingEvidenceId)
    : readSettingsPendingRef(expectedUid);
  const evidencePayload = hasEvidenceDraft
    ? {
        groupId: null as string | null,
        targetType: 'settings' as const,
        targetId: 'lodge',
        kind: evidenceFields.kind as EvidenceKind,
        locator: evidenceFields.locator,
        observedDate: evidenceFields.observedDate,
        reviewBy,
        supersedesEvidenceId: evidencePredecessorId(existingPending, expectedLoaded?.evidenceId ?? null),
      }
    : null;

  if (evidencePayload) {
    const evidenceIssues = evidenceProblems(evidencePayload as Parameters<typeof evidenceProblems>[0]);
    if (evidenceIssues.length) {
      formUi?.showFailure(new Error(evidenceIssues.join(' ')));
      notify(evidenceIssues[0] ?? 'Evidence validation failed.', 'error');
      return;
    }
    if (
      verificationStatus === 'verified' &&
      !evidenceSupports(evidencePayload, {
        targetType: 'settings',
        targetId: 'lodge',
        groupId: null,
        verifiedDate: payload.verifiedDate,
      })
    ) {
      formUi?.showFailure(
        new Error('Settings evidence observed date must be on or before the verified date, and must target lodge.'),
      );
      return;
    }
  }

  const stamped = applyReviewStamps(
    expectedLoaded,
    {
      ...payload,
      verifiedVersion: expectedLoaded?.verifiedVersion ?? null,
      activeDependentAssignments: expectedLoaded?.activeDependentAssignments ?? 0,
      lastDependentAssignmentId: expectedLoaded?.lastDependentAssignmentId ?? null,
      lastDependentAction: expectedLoaded?.lastDependentAction ?? null,
    },
    { verification: lodgeVerificationFields },
    {
      verify: intent.verify === true || (expectedLoaded === null && verificationStatus === 'verified'),
    },
  );
  const problems = trusteeConfigurationProblems(stamped);
  if (problems.length) {
    formUi?.showFailure(new Error(problems.join(' ')));
    notify(problems[0] ?? 'Validation failed.', 'error');
    return;
  }

  if (!(await settingsAccessStillCurrentAfterSettle(access, generation)) || loaded !== expectedLoaded) {
    notify('Your organization access changed. The save was cancelled; reload and try again.', 'error');
    return;
  }

  const {
    organizationDb,
    setTrusteeConfiguration,
    recordEvidence,
    isStaleOrganizationRecordError,
    OrganizationValidationError,
    organizationClientDb,
    getOrganizationEvidenceFromServer,
    getLodgeSettingsFromServer,
  } = await import('../lib/firebase/organization');

  if (!(await settingsAccessStillCurrentAfterSettle(access, generation)) || loaded !== expectedLoaded) {
    notify('Your organization access changed. The save was cancelled; reload and try again.', 'error');
    return;
  }

  if (pendingEvidenceId) {
    el<HTMLInputElement>('org-settings-pending-evidence-id').value = pendingEvidenceId;
    if (!existingPending || existingPending.pendingId === pendingEvidenceId) {
      rememberOpaquePending(
        expectedUid,
        pendingEvidenceId,
        evidencePayload?.supersedesEvidenceId ?? null,
        existingPending?.committed === true,
      );
    }
    syncEvidenceRecoveryUi();
  }

  const db = organizationDb();
  const actor = { uid: expectedUid };

  if (evidencePayload && pendingEvidenceId) {
    try {
      evidenceId = await recordEvidence(db, actor, evidencePayload, pendingEvidenceId);
      await waitForEvidenceDelay('write');
      if (!(await settingsAttemptStillAuthorizedAfterSettle(access, generation)) || loaded !== expectedLoaded) {
        if (settingsAccessStillCurrent(access, generation)) {
          notify(
            'Evidence may have been recorded, but access changed before Trustee settings were saved. Use the evidence recovery actions after access is restored.',
            'error',
          );
        }
        return;
      }
      if (!settingsSaveAttemptStillCurrent(pendingEvidenceId)) {
        return;
      }
      payload.evidenceId = evidenceId;
      rememberOpaquePending(expectedUid, evidenceId, evidencePayload.supersedesEvidenceId, true);
    } catch (error) {
      if (!(await settingsAttemptStillAuthorizedAfterSettle(access, generation))) return;
      if (!settingsSaveAttemptStillCurrent(pendingEvidenceId)) return;
      if (error instanceof OrganizationValidationError) {
        const message = `${humanizeError(error)} Use “Start a new superseding locator” for a changed payload, or “Retry identical evidence attempt” if the locator is unchanged.`;
        formUi?.showFailure(error);
        notify(message, 'error');
        setOrganizationStatus(el('organization-admin-status'), message, 'error');
        if (runtime) await restorePendingAttempt(runtime, { access, generation });
        return;
      }
      throw error;
    }
  }

  await waitForOrganizationTargetWriteDelay();
  if (!(await settingsSaveStillOwnsCompletionAfterSettle(access, generation, opGeneration, pendingEvidenceId))) {
    if (settingsAccessStillCurrent(access, generation)) {
      notify(
        'The Trustee save finished after this draft changed. Reload to reconcile the saved version with the current form.',
        'error',
      );
    }
    return;
  }

  try {
    await setTrusteeConfiguration(
      db,
      actor,
      payload,
      expectedLoaded ? expectedLoaded.version : null,
      'trustee-configuration',
      intent,
    );
    await waitForOrganizationTargetResponseDelay();
  } catch (error) {
    if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
    if (!(await settingsSaveStillOwnsCompletionAfterSettle(access, generation, opGeneration, pendingEvidenceId))) {
      notify(
        'The Trustee save did not finish on the current draft. Reload to reconcile the saved version if needed.',
        'error',
      );
      return;
    }
    if (isStaleOrganizationRecordError(error)) {
      staleEditor.markStale();
      notify(STALE_MESSAGE, 'error');
      setOrganizationStatus(el('organization-admin-status'), STALE_MESSAGE, 'error');
      syncEvidenceRecoveryUi();
      return;
    }
    if (error instanceof OrganizationValidationError) {
      formUi?.showFailure(error);
      notify(humanizeError(error), 'error');
      setOrganizationStatus(el('organization-admin-status'), humanizeError(error), 'error');
      syncEvidenceRecoveryUi();
      return;
    }
    try {
      const target = await getLodgeSettingsFromServer(organizationClientDb());
      if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
      const evidence = pendingEvidenceId
        ? await getOrganizationEvidenceFromServer(organizationClientDb(), pendingEvidenceId)
        : null;
      if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
      const outcome = classifyTargetSaveOutcome({
        previousVersion: expectedLoaded?.version ?? null,
        previousEvidenceId: expectedLoaded?.evidenceId ?? null,
        pendingEvidenceId,
        targetVersion: target?.version ?? null,
        targetEvidenceId: target?.evidenceId ?? null,
      });
      if (outcome === 'committed') {
        el<HTMLInputElement>('org-settings-pending-evidence-id').value = '';
        clearSettingsPendingRef(expectedUid);
        syncEvidenceRecoveryUi();
        notify('Trustee settings saved.', 'success');
        setOrganizationStatus(el('organization-admin-status'), 'Trustee settings saved.');
        if (runtime) await loadSettings(runtime, access);
        return;
      }
      if (outcome === 'conflict') {
        staleEditor.markStale();
        notify(STALE_MESSAGE, 'error');
        setOrganizationStatus(el('organization-admin-status'), STALE_MESSAGE, 'error');
        syncEvidenceRecoveryUi();
        return;
      }
      const message = evidence
        ? 'Evidence was recorded, but the Trustee save is incomplete. Retry the identical attempt.'
        : 'The Trustee save outcome is unknown. Retry the identical attempt or reload.';
      notify(message, 'error');
      setOrganizationStatus(el('organization-admin-status'), message, 'error');
      syncEvidenceRecoveryUi();
      return;
    } catch {
      if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
      syncEvidenceRecoveryUi();
      throw error;
    }
  }

  if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) {
    return;
  }
  if (!(await settingsSaveStillOwnsCompletionAfterSettle(access, generation, opGeneration, pendingEvidenceId))) {
    notify(
      'Trustee settings were saved, but this form now has a newer draft. Reload to reconcile the saved version.',
      'error',
    );
    return;
  }

  const confirmed = await getLodgeSettingsFromServer(organizationClientDb());
  if (!(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
  if (pendingEvidenceId && confirmed?.evidenceId !== pendingEvidenceId) {
    const message = 'Evidence was recorded, but the Trustee save is incomplete. Retry the identical attempt.';
    notify(message, 'error');
    setOrganizationStatus(el('organization-admin-status'), message, 'warning');
    syncEvidenceRecoveryUi();
    return;
  }

  el<HTMLInputElement>('org-settings-pending-evidence-id').value = '';
  clearSettingsPendingRef(expectedUid);
  syncEvidenceRecoveryUi();
  el<HTMLInputElement>('org-settings-reverify').checked = false;
  notify('Trustee settings saved.', 'success');
  setOrganizationStatus(el('organization-admin-status'), 'Trustee settings saved.');
  if (!runtime || !(await settingsAccessStillCurrentAfterSettle(access, generation))) return;
  await loadSettings(runtime, access);
}

export function initOrganizationSettingsPage(): void {
  if (!document.querySelector('[data-organization-surface="settings"]')) return;
  installOrganizationEvidenceDelayHook();

  formUi = new FormController({
    form: el('organization-settings-form'),
    summary: el('organization-settings-form-summary'),
    fieldMap: { evidenceLocator: 'org-settings-evidence-locator' },
    snapshot,
  });
  formUi.guardUnload(true);

  const saveAction = createAsyncAction(el<HTMLButtonElement>('org-settings-save'), { busy: 'Saving…' }, opLock);
  opLock.subscribe((busy) => applySaveLockChrome(busy));
  el<HTMLFormElement>('organization-settings-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (saveOperationBusy()) return;
    void saveAction.run(async () => {
      invalidateEvidenceOperations();
      const accessAtStart = runtime ? snapshotAccess(runtime) : null;
      const generationAtStart = pageGeneration;
      try {
        await saveSettings();
      } catch (error) {
        if (accessAtStart && !(await waitForSettledOrganizationAccess(accessAtStart))) return;
        if (generationAtStart !== pageGeneration) return;
        formUi?.showFailure(error);
        notify(humanizeError(error), 'error');
        setOrganizationStatus(el('organization-admin-status'), humanizeError(error), 'error');
        syncEvidenceRecoveryUi();
      }
    });
  });

  el('org-settings-evidence-retry').addEventListener('click', () => {
    if (saveOperationBusy()) return;
    el<HTMLFormElement>('organization-settings-form').requestSubmit();
  });
  el('org-settings-evidence-supersede').addEventListener('click', () => {
    void (async () => {
      if (saveOperationBusy()) return;
      if (!runtime || !canReadSettingsEvidence(runtime)) {
        notify('Current access cannot read Trustee evidence, so a superseding locator cannot start.', 'error');
        return;
      }
      const previousPending =
        el<HTMLInputElement>('org-settings-pending-evidence-id').value || loaded?.evidenceId || null;
      if (!previousPending) {
        notify('There is no confirmed evidence attempt to supersede.', 'error');
        return;
      }
      invalidateEvidenceOperations();
      const access = snapshotAccess(runtime);
      const generation = pageGeneration;
      const opGeneration = evidenceOpGeneration;
      const expectedUid = runtime.uid;
      try {
        const { organizationClientDb, getOrganizationEvidenceFromServer } = await import('../lib/firebase/organization');
        await waitForEvidenceDelay('read');
        if (!(await waitForSettledOrganizationAccess(access))) return;
        const existing = await getOrganizationEvidenceFromServer(organizationClientDb(), previousPending);
        if (!(await waitForSettledOrganizationAccess(access))) return;
        if (!settingsSupersedeStillCurrent(access, generation, previousPending, opGeneration, expectedUid)) {
          return;
        }
        if (!existing || existing.targetType !== 'settings' || existing.targetId !== 'lodge') {
          notify('Only a confirmed existing evidence locator can be superseded.', 'error');
          return;
        }
        const pending = `ev_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
        clearEvidenceDraftFields();
        el<HTMLInputElement>('org-settings-pending-evidence-id').value = pending;
        writeSettingsPendingRef(expectedUid, {
          version: 2,
          pendingId: pending,
          targetType: 'settings',
          targetId: 'lodge',
          groupId: null,
          supersedesEvidenceId: previousPending,
          committed: false,
        });
        syncEvidenceRecoveryUi();
        setOrganizationStatus(
          el('organization-admin-status'),
          'Enter a new locator that supersedes the previous attempt, then save.',
        );
      } catch (error) {
        if (!(await waitForSettledOrganizationAccess(access))) return;
        if (!settingsSupersedeStillCurrent(access, generation, previousPending, opGeneration, expectedUid)) {
          return;
        }
        notify(humanizeError(error), 'error');
      }
    })();
  });
  el('org-settings-evidence-clear-pending').addEventListener('click', () => {
    if (saveOperationBusy()) return;
    invalidateEvidenceOperations();
    clearEvidenceDraftFields();
    el<HTMLInputElement>('org-settings-evidence-id').value = loaded?.evidenceId ?? '';
    if (runtime) clearSettingsPendingRef(runtime.uid);
    syncEvidenceRecoveryUi();
    setOrganizationStatus(
      el('organization-admin-status'),
      'Cleared the pending evidence attempt. Save without a new locator, or enter a fresh complete draft.',
    );
  });

  el('org-settings-reload').addEventListener('click', () => {
    if (saveOperationBusy()) return;
    if (formUi?.isDirty() && !window.confirm('Reload and discard unsaved edits?')) return;
    invalidateEvidenceOperations();
    if (!runtime) return;
    const access = snapshotAccess(runtime);
    refreshQueue.schedule(async () => {
      if (!accessSnapshotMatches(access) || !runtime) return;
      await loadSettings(runtime, access);
    });
  });

  subscribeOrganizationPage((state, meta) => {
    const banner = el<HTMLElement>('organization-control-banner');

    if (meta?.pending) {
      hidePrivateSettingsForm();
      setOrganizationStatus(el('organization-admin-status'), 'Checking organization access…');
      return;
    }

    if (meta?.error || !state) {
      // Auth initializing on reload emits null without pending; keep opaque refs for B4 restore.
      // Purge only after a settled runtime is lost (sign-out / account change) or on hard error.
      clearPrivateSettingsState({ purgeRecovery: Boolean(runtime) || Boolean(meta?.error) });
      setOrganizationStatus(
        el('organization-admin-status'),
        meta?.error || 'Waiting for administrative access…',
        meta?.error ? 'error' : 'info',
      );
      banner.hidden = true;
      return;
    }

    if (meta?.sameAccess && formUi?.isDirty()) {
      runtime = state;
      banner.hidden = false;
      banner.textContent = controlBannerText(state);
      el<HTMLFormElement>('organization-settings-form').hidden = false;
      setWritable(!writeBlockedReason(state));
      if (opLock.isBusy) {
        applySaveLockChrome(true);
      } else {
        setOrganizationStatus(el('organization-admin-status'), 'Access revalidated. Unsaved edits were kept.');
        void reconcileOutstandingSettingsSave(state, snapshotAccess(state), pageGeneration);
      }
      return;
    }
    if (meta?.sameAccess && !formUi?.isDirty() && loaded) {
      runtime = state;
      banner.hidden = false;
      banner.textContent = controlBannerText(state);
      el<HTMLFormElement>('organization-settings-form').hidden = false;
      setWritable(!writeBlockedReason(state));
      if (opLock.isBusy) {
        applySaveLockChrome(true);
      } else {
        // Restore a readable status after the pending “Checking…” flash on same-access polls.
        setOrganizationStatus(
          el('organization-admin-status'),
          `Trustee model: ${loaded.trusteeModel}.`,
        );
        void reconcileOutstandingSettingsSave(state, snapshotAccess(state), pageGeneration);
      }
      return;
    }

    const previousRuntime = runtime;
    runtime = state;
    const access = snapshotAccess(state);
    pageGeneration += 1;
    const generation = pageGeneration;
    banner.hidden = false;
    banner.textContent = controlBannerText(state);
    el<HTMLFormElement>('organization-settings-form').hidden = true;
    // Purge opaque recovery only when access actually changes on an already-settled page.
    // First settle after reload keeps sessionStorage so authorized B4 restore can run.
    if (
      meta?.accessChanged &&
      previousRuntime &&
      previousRuntime.accessKey !== state.accessKey
    ) {
      loaded = null;
      purgeAllPendingEvidenceStorage();
      clearFormControls(el<HTMLFormElement>('organization-settings-form'));
      clearDerivedOrganizationText();
    }
    refreshQueue.schedule(async () => {
      if (generation !== pageGeneration || !accessSnapshotMatches(access)) return;
      try {
        await loadSettings(state, access);
      } catch (loadError) {
        if (generation !== pageGeneration || !accessSnapshotMatches(access)) return;
        clearPrivateSettingsState();
        setOrganizationStatus(el('organization-admin-status'), humanizeError(loadError), 'error');
      }
    });
  });
}
