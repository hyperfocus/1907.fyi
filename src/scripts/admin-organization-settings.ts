import { containsContactDetails, trusteeConfigurationProblems } from '../lib/organization/operations/lifecycle';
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
  controlBannerText,
  setOrganizationStatus,
  subscribeOrganizationPage,
  writeBlockedReason,
  type OrganizationRuntimeState,
} from './admin-organization-shared';

type SettingsDoc = LodgeSettingsRecord & { id: string };

const STALE_MESSAGE =
  'Trustee settings changed since you opened them. Your edits are preserved, but saving stays blocked until you reload.';

const opLock = new OperationLock();
const staleEditor = new StaleEditorGuard();
let runtime: OrganizationRuntimeState | null = null;
let loaded: SettingsDoc | null = null;
let formUi: FormController | null = null;
let authGeneration = 0;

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
    evidenceKind: el<HTMLSelectElement>('org-settings-evidence-kind').value,
    evidenceObserved: el<HTMLInputElement>('org-settings-evidence-observed').value,
    evidenceLocator: el<HTMLInputElement>('org-settings-evidence-locator').value,
  });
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
      if (!(node instanceof HTMLInputElement || node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement || node instanceof HTMLButtonElement)) {
        return;
      }
      if (node.id === 'org-settings-reload') {
        node.disabled = false;
        return;
      }
      node.disabled = !enabled;
    });
}

async function loadSettings(state: OrganizationRuntimeState): Promise<void> {
  const form = el<HTMLFormElement>('organization-settings-form');
  const denied = el<HTMLElement>('organization-settings-denied');
  if (state.role !== 'administrator') {
    denied.hidden = false;
    form.hidden = true;
    setOrganizationStatus(el('organization-admin-status'), 'Trustee settings are administrator-only.', 'error');
    return;
  }
  denied.hidden = true;
  form.hidden = false;

  if (!state.persistenceAvailable) {
    fillForm(null);
    setWritable(false);
    setOrganizationStatus(
      el('organization-admin-status'),
      'Organization persistence is off in this build. Trustee settings remain unknown.',
      'warning',
    );
    return;
  }

  const { organizationClientDb, getLodgeSettings } = await import('../lib/firebase/organization');
  const record = await getLodgeSettings(organizationClientDb());
  fillForm(record);
  setWritable(!writeBlockedReason(state));
  setOrganizationStatus(
    el('organization-admin-status'),
    record ? `Trustee model: ${record.trusteeModel}.` : 'Trustee model unknown — no lodge settings document.',
  );
}

async function saveSettings(): Promise<void> {
  if (!runtime || runtime.role !== 'administrator') return;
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

  const trusteeModel = el<HTMLSelectElement>('org-settings-model').value as TrusteeConfiguration;
  const verificationStatus = el<HTMLSelectElement>('org-settings-verification').value as VerificationStatus;
  const verifiedDate = el<HTMLInputElement>('org-settings-verified-date').value || null;
  const reviewBy = el<HTMLInputElement>('org-settings-review-by').value || null;
  const evidenceKind = el<HTMLSelectElement>('org-settings-evidence-kind').value as EvidenceKind | '';
  const evidenceLocator = el<HTMLInputElement>('org-settings-evidence-locator').value.trim();
  const evidenceObserved = el<HTMLInputElement>('org-settings-evidence-observed').value;
  let evidenceId = el<HTMLInputElement>('org-settings-evidence-id').value || null;

  if (evidenceLocator && containsContactDetails(evidenceLocator)) {
    formUi?.showFieldErrors([{ field: 'evidenceLocator', message: 'Do not put contact details in an evidence locator.' }]);
    return;
  }

  const draft = {
    trusteeModel,
    verificationStatus,
    verifiedDate: verificationStatus === 'verified' ? verifiedDate : null,
    reviewBy,
    evidenceId,
    verifiedVersion: null as number | null,
  };
  const problems = trusteeConfigurationProblems(draft);
  if (problems.length && !(evidenceKind && evidenceLocator && evidenceObserved) && verificationStatus === 'verified' && !evidenceId) {
    formUi?.showFailure(new Error(problems.join(' ')));
    return;
  }

  if (
    loaded &&
    loaded.activeDependentAssignments > 0 &&
    loaded.trusteeModel !== trusteeModel &&
    !window.confirm(
      `There are ${loaded.activeDependentAssignments} current Trustee-dependent assignment(s). The save will be refused until those seats are cleared. Continue anyway?`,
    )
  ) {
    return;
  }

  const {
    organizationDb,
    setTrusteeConfiguration,
    recordEvidence,
    newOrganizationId,
    isStaleOrganizationRecordError,
  } = await import('../lib/firebase/organization');
  const db = organizationDb();
  const actor = { uid: runtime.uid };

  if (evidenceKind && evidenceLocator && evidenceObserved) {
    const pending =
      el<HTMLInputElement>('org-settings-pending-evidence-id').value || newOrganizationId('ev');
    el<HTMLInputElement>('org-settings-pending-evidence-id').value = pending;
    evidenceId = await recordEvidence(
      db,
      actor,
      {
        groupId: null,
        targetType: 'settings',
        targetId: 'lodge',
        kind: evidenceKind,
        locator: evidenceLocator,
        observedDate: evidenceObserved,
        reviewBy,
        supersedesEvidenceId: loaded?.evidenceId ?? null,
      },
      pending,
    );
    el<HTMLInputElement>('org-settings-evidence-id').value = evidenceId;
  }

  const payload = {
    trusteeModel,
    verificationStatus,
    verifiedDate: verificationStatus === 'verified' ? verifiedDate : null,
    reviewBy,
    evidenceId,
  };
  const moreProblems = trusteeConfigurationProblems({ ...payload, verifiedVersion: null });
  if (moreProblems.length) {
    formUi?.showFailure(new Error(moreProblems.join(' ')));
    notify(moreProblems[0] ?? 'Validation failed.', 'error');
    return;
  }

  try {
    await setTrusteeConfiguration(db, actor, payload, loaded ? loaded.version : null);
  } catch (error) {
    if (isStaleOrganizationRecordError(error)) {
      staleEditor.markStale();
      notify(STALE_MESSAGE, 'error');
      setOrganizationStatus(el('organization-admin-status'), STALE_MESSAGE, 'error');
      return;
    }
    throw error;
  }

  el<HTMLInputElement>('org-settings-pending-evidence-id').value = '';
  notify('Trustee settings saved.', 'success');
  setOrganizationStatus(el('organization-admin-status'), 'Trustee settings saved.');
  await loadSettings(runtime);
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
      try {
        await saveSettings();
      } catch (error) {
        formUi?.showFailure(error);
        notify(humanizeError(error), 'error');
        setOrganizationStatus(el('organization-admin-status'), humanizeError(error), 'error');
      }
    });
  });

  el('org-settings-reload').addEventListener('click', () => {
    if (formUi?.isDirty() && !window.confirm('Reload and discard unsaved edits?')) return;
    if (!runtime) return;
    void opLock.run(async () => loadSettings(runtime!));
  });

  subscribeOrganizationPage((state, error) => {
    authGeneration += 1;
    runtime = state;
    const banner = el<HTMLElement>('organization-control-banner');
    if (error) {
      setOrganizationStatus(el('organization-admin-status'), error, 'error');
      banner.hidden = true;
      return;
    }
    if (!state) {
      setOrganizationStatus(el('organization-admin-status'), 'Waiting for administrative access…');
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    banner.textContent = controlBannerText(state);
    void opLock.run(async () => {
      const generation = authGeneration;
      try {
        await loadSettings(state);
        if (generation !== authGeneration) return;
      } catch (loadError) {
        if (generation !== authGeneration) return;
        setOrganizationStatus(el('organization-admin-status'), humanizeError(loadError), 'error');
      }
    });
  });
}
