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
  accessSnapshotMatches,
  clearDerivedOrganizationText,
  clearFormControls,
  controlBannerText,
  createLatestRefreshQueue,
  deliberateReviewIntent,
  setOrganizationStatus,
  snapshotAccess,
  subscribeOrganizationPage,
  writeBlockedReason,
  type OrganizationAccessSnapshot,
  type OrganizationRuntimeState,
} from './admin-organization-shared';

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

function clearPrivateSettingsState(): void {
  loaded = null;
  runtime = null;
  pageGeneration += 1;
  clearFormControls(el<HTMLFormElement>('organization-settings-form'));
  clearDerivedOrganizationText();
  el<HTMLElement>('organization-settings-denied').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
  formUi?.clearErrors();
  formUi?.markClean();
  staleEditor.clear();
}

function hidePrivateSettingsForm(): void {
  el<HTMLFormElement>('organization-settings-form').hidden = true;
  el<HTMLElement>('organization-settings-denied').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
}

type PendingEvidenceAttempt = {
  pendingId: string;
  kind: string;
  locator: string;
  observedDate: string;
  reviewBy: string;
  supersedesEvidenceId: string | null;
};

function pendingStorageKey(uid: string): string {
  return `1907.org.pendingEvidence.settings.${uid}`;
}

function readPendingAttempt(uid: string): PendingEvidenceAttempt | null {
  try {
    const raw = sessionStorage.getItem(pendingStorageKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingEvidenceAttempt;
    return parsed?.pendingId ? parsed : null;
  } catch {
    return null;
  }
}

function writePendingAttempt(uid: string, attempt: PendingEvidenceAttempt | null): void {
  const key = pendingStorageKey(uid);
  if (!attempt) {
    sessionStorage.removeItem(key);
    return;
  }
  sessionStorage.setItem(key, JSON.stringify(attempt));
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

function restorePendingAttempt(uid: string): void {
  const stored = readPendingAttempt(uid);
  if (!stored) {
    syncEvidenceRecoveryUi();
    return;
  }
  el<HTMLInputElement>('org-settings-pending-evidence-id').value = stored.pendingId;
  if (stored.kind) el<HTMLSelectElement>('org-settings-evidence-kind').value = stored.kind;
  if (stored.locator) el<HTMLInputElement>('org-settings-evidence-locator').value = stored.locator;
  if (stored.observedDate) el<HTMLInputElement>('org-settings-evidence-observed').value = stored.observedDate;
  if (stored.reviewBy) el<HTMLInputElement>('org-settings-review-by').value = stored.reviewBy;
  syncEvidenceRecoveryUi();
}

function fillForm(record: SettingsDoc | null): void {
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
        node.disabled = false;
        return;
      }
      node.disabled = !enabled;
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
  if (!accessSnapshotMatches(access)) return;

  if (state.role !== 'administrator') {
    denied.hidden = false;
    setOrganizationStatus(el('organization-admin-status'), 'Trustee settings are administrator-only.', 'error');
    return;
  }

  if (!state.persistenceAvailable) {
    fillForm(null);
    restorePendingAttempt(state.uid);
    setWritable(false);
    form.hidden = false;
    setOrganizationStatus(
      el('organization-admin-status'),
      'Organization persistence is off in this build. Trustee settings remain unknown.',
      'warning',
    );
    return;
  }

  const { organizationClientDb, getLodgeSettings } = await import('../lib/firebase/organization');
  const record = await getLodgeSettings(organizationClientDb());
  if (!accessSnapshotMatches(access)) return;
  fillForm(record);
  restorePendingAttempt(state.uid);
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
      `ev_${crypto.randomUUID().replace(/-/g, '')}`;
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

  const evidencePayload = hasEvidenceDraft
    ? {
        groupId: null as string | null,
        targetType: 'settings' as const,
        targetId: 'lodge',
        kind: evidenceFields.kind as EvidenceKind,
        locator: evidenceFields.locator,
        observedDate: evidenceFields.observedDate,
        reviewBy,
        supersedesEvidenceId:
          readPendingAttempt(expectedUid)?.supersedesEvidenceId ?? expectedLoaded?.evidenceId ?? null,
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

  if (!accessSnapshotMatches(access) || loaded !== expectedLoaded) {
    notify('Your organization access changed. The save was cancelled; reload and try again.', 'error');
    return;
  }

  const {
    organizationDb,
    setTrusteeConfiguration,
    recordEvidence,
    isStaleOrganizationRecordError,
    OrganizationValidationError,
  } = await import('../lib/firebase/organization');

  if (!accessSnapshotMatches(access) || loaded !== expectedLoaded) {
    notify('Your organization access changed. The save was cancelled; reload and try again.', 'error');
    return;
  }

  if (pendingEvidenceId) {
    el<HTMLInputElement>('org-settings-pending-evidence-id').value = pendingEvidenceId;
    writePendingAttempt(expectedUid, {
      pendingId: pendingEvidenceId,
      kind: evidenceFields.kind,
      locator: evidenceFields.locator,
      observedDate: evidenceFields.observedDate,
      reviewBy: reviewBy ?? '',
      supersedesEvidenceId:
        readPendingAttempt(expectedUid)?.supersedesEvidenceId ?? expectedLoaded?.evidenceId ?? null,
    });
    syncEvidenceRecoveryUi();
  }

  const db = organizationDb();
  const actor = { uid: expectedUid };

  if (evidencePayload && pendingEvidenceId) {
    try {
      evidenceId = await recordEvidence(db, actor, evidencePayload, pendingEvidenceId);
      if (!accessSnapshotMatches(access) || loaded !== expectedLoaded) {
        notify(
          'Evidence may have been recorded, but access changed before Trustee settings were saved. Use the evidence recovery actions after access is restored.',
          'error',
        );
        return;
      }
      payload.evidenceId = evidenceId;
    } catch (error) {
      if (!accessSnapshotMatches(access)) return;
      if (error instanceof OrganizationValidationError) {
        const message = `${humanizeError(error)} Use “Start a new superseding locator” for a changed payload, or “Retry identical evidence attempt” if the locator is unchanged.`;
        formUi?.showFailure(error);
        notify(message, 'error');
        setOrganizationStatus(el('organization-admin-status'), message, 'error');
        syncEvidenceRecoveryUi();
        return;
      }
      throw error;
    }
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
  } catch (error) {
    if (!accessSnapshotMatches(access)) return;
    if (isStaleOrganizationRecordError(error)) {
      staleEditor.markStale();
      notify(STALE_MESSAGE, 'error');
      setOrganizationStatus(el('organization-admin-status'), STALE_MESSAGE, 'error');
      syncEvidenceRecoveryUi();
      return;
    }
    syncEvidenceRecoveryUi();
    throw error;
  }

  if (!accessSnapshotMatches(access)) {
    notify('Save finished after organization access changed. Reload before editing again.', 'error');
    return;
  }

  el<HTMLInputElement>('org-settings-pending-evidence-id').value = '';
  writePendingAttempt(expectedUid, null);
  syncEvidenceRecoveryUi();
  el<HTMLInputElement>('org-settings-reverify').checked = false;
  notify('Trustee settings saved.', 'success');
  setOrganizationStatus(el('organization-admin-status'), 'Trustee settings saved.');
  await loadSettings(runtime, access);
}

export function initOrganizationSettingsPage(): void {
  if (!document.querySelector('[data-organization-surface="settings"]')) return;

  formUi = new FormController({
    form: el('organization-settings-form'),
    summary: el('organization-settings-form-summary'),
    fieldMap: { evidenceLocator: 'org-settings-evidence-locator' },
    snapshot,
  });
  formUi.guardUnload(true);

  const saveAction = createAsyncAction(el<HTMLButtonElement>('org-settings-save'), { busy: 'Saving…' }, opLock);
  el<HTMLFormElement>('organization-settings-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void saveAction.run(async () => {
      const accessAtStart = runtime ? snapshotAccess(runtime) : null;
      try {
        await saveSettings();
      } catch (error) {
        if (accessAtStart && !accessSnapshotMatches(accessAtStart)) return;
        formUi?.showFailure(error);
        notify(humanizeError(error), 'error');
        setOrganizationStatus(el('organization-admin-status'), humanizeError(error), 'error');
        syncEvidenceRecoveryUi();
      }
    });
  });

  el('org-settings-evidence-retry').addEventListener('click', () => {
    el<HTMLFormElement>('organization-settings-form').requestSubmit();
  });
  el('org-settings-evidence-supersede').addEventListener('click', () => {
    const previousPending =
      el<HTMLInputElement>('org-settings-pending-evidence-id').value || loaded?.evidenceId || null;
    const pending = `ev_${crypto.randomUUID().replace(/-/g, '')}`;
    el<HTMLInputElement>('org-settings-pending-evidence-id').value = pending;
    el<HTMLSelectElement>('org-settings-evidence-kind').value = '';
    el<HTMLInputElement>('org-settings-evidence-observed').value = '';
    el<HTMLInputElement>('org-settings-evidence-locator').value = '';
    if (runtime) {
      writePendingAttempt(runtime.uid, {
        pendingId: pending,
        kind: '',
        locator: '',
        observedDate: '',
        reviewBy: el<HTMLInputElement>('org-settings-review-by').value,
        supersedesEvidenceId: previousPending,
      });
    }
    syncEvidenceRecoveryUi();
  });
  el('org-settings-evidence-clear-pending').addEventListener('click', () => {
    el<HTMLInputElement>('org-settings-pending-evidence-id').value = '';
    el<HTMLInputElement>('org-settings-evidence-id').value = loaded?.evidenceId ?? '';
    if (runtime) writePendingAttempt(runtime.uid, null);
    syncEvidenceRecoveryUi();
  });

  el('org-settings-reload').addEventListener('click', () => {
    if (formUi?.isDirty() && !window.confirm('Reload and discard unsaved edits?')) return;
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
      clearPrivateSettingsState();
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
      setOrganizationStatus(el('organization-admin-status'), 'Access revalidated. Unsaved edits were kept.');
      return;
    }
    if (meta?.sameAccess && !formUi?.isDirty() && loaded) {
      runtime = state;
      banner.hidden = false;
      banner.textContent = controlBannerText(state);
      el<HTMLFormElement>('organization-settings-form').hidden = false;
      return;
    }

    runtime = state;
    const access = snapshotAccess(state);
    pageGeneration += 1;
    const generation = pageGeneration;
    banner.hidden = false;
    banner.textContent = controlBannerText(state);
    el<HTMLFormElement>('organization-settings-form').hidden = true;
    if (meta?.accessChanged) {
      loaded = null;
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
