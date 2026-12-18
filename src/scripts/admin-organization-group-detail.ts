import {
  containsContactDetails,
  coordinatorGroupFields,
  groupProblems,
  groupUpdateProblems,
} from '../lib/organization/operations/lifecycle';
import {
  isStandingGroupId,
  recruitmentModes,
  type EvidenceKind,
  type GroupClassification,
  type OperatingStatus,
  type OrganizationGroupRecord,
  type PublicationStatus,
  type RecognitionState,
  type RecruitmentMode,
  type RecruitmentStatus,
  type VerificationStatus,
} from '../lib/organization/operations/types';
import type { GroupInput } from '../lib/firebase/organization';
import { FormController } from '../lib/ui/form-controller';
import { createAsyncAction } from '../lib/ui/async-action';
import { OperationLock } from '../lib/ui/operation-lock';
import { StaleEditorGuard } from '../lib/ui/stale-editor';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import {
  actorCan,
  controlBannerText,
  readStandingLabels,
  setOrganizationStatus,
  subscribeOrganizationPage,
  writeBlockedReason,
  type OrganizationRuntimeState,
} from './admin-organization-shared';

type GroupDoc = OrganizationGroupRecord & { id: string };

const STALE_MESSAGE =
  'This group changed since you opened it. Your edits are preserved, but saving stays blocked until you reload it.';

const opLock = new OperationLock();
const staleEditor = new StaleEditorGuard();
let runtime: OrganizationRuntimeState | null = null;
let loaded: GroupDoc | null = null;
let mode: 'standing-create' | 'standing-edit' | 'local-create' | 'local-edit' = 'local-create';
let formUi: FormController | null = null;
let authGeneration = 0;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function params(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

function emptyRecruitment() {
  return { status: 'not-configured' as const, modes: [] as RecruitmentMode[], opensOn: null, closesOn: null };
}

function readModes(): RecruitmentMode[] {
  return recruitmentModes.filter((modeValue) => {
    const input = document.querySelector<HTMLInputElement>(`[data-recruitment-mode="${modeValue}"]`);
    return Boolean(input?.checked);
  });
}

function snapshot(): string {
  return JSON.stringify({
    groupId: el<HTMLInputElement>('org-group-id').value,
    groupIdInput: el<HTMLInputElement>('org-group-id-input').value,
    classification: el<HTMLSelectElement>('org-group-classification').value,
    name: el<HTMLInputElement>('org-group-name').value,
    localSummary: el<HTMLTextAreaElement>('org-group-summary').value,
    recognition: el<HTMLSelectElement>('org-group-recognition').value,
    operatingStatus: el<HTMLSelectElement>('org-group-operating').value,
    recruitmentStatus: el<HTMLSelectElement>('org-group-recruitment-status').value,
    modes: readModes(),
    opensOn: el<HTMLInputElement>('org-group-recruitment-opens').value,
    closesOn: el<HTMLInputElement>('org-group-recruitment-closes').value,
    reviewBy: el<HTMLInputElement>('org-group-review-by').value,
    verificationStatus: el<HTMLSelectElement>('org-group-verification').value,
    verifiedDate: el<HTMLInputElement>('org-group-verified-date').value,
    publication: el<HTMLSelectElement>('org-group-publication').value,
    evidenceKind: el<HTMLSelectElement>('org-evidence-kind').value,
    evidenceObserved: el<HTMLInputElement>('org-evidence-observed').value,
    evidenceLocator: el<HTMLInputElement>('org-evidence-locator').value,
  });
}

function setFieldEnabled(node: Element | null, enabled: boolean): void {
  if (!(node instanceof HTMLInputElement || node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement || node instanceof HTMLButtonElement)) {
    return;
  }
  node.disabled = !enabled;
}

function applyCapabilityChrome(state: OrganizationRuntimeState, groupId: string | null): void {
  const isAdmin = state.role === 'administrator';
  const canConfigure = groupId ? actorCan(state, 'configure-group', groupId) : isAdmin;
  const canRecordEvidence = groupId ? actorCan(state, 'record-evidence', groupId) : isAdmin;
  const canVerify = groupId ? actorCan(state, 'verify-record', groupId) : isAdmin;
  const canRecognize = groupId ? actorCan(state, 'change-recognition', groupId) : isAdmin;
  const canPublish = groupId ? actorCan(state, 'approve-publication', groupId) : isAdmin;
  const blocked = writeBlockedReason(state);

  document.querySelectorAll('[data-org-admin-only]').forEach((node) => {
    if (node instanceof HTMLElement) node.hidden = !isAdmin;
  });
  document.querySelectorAll('[data-org-admin-field]').forEach((node) => {
    node.querySelectorAll('input, select, textarea').forEach((field) => setFieldEnabled(field, isAdmin && !blocked));
  });

  const form = el<HTMLFormElement>('organization-group-form');
  form.querySelectorAll('input, select, textarea, button').forEach((field) => {
    if (field instanceof HTMLElement && field.closest('[data-org-admin-field]')) return;
    if (field.id === 'org-group-reload') {
      setFieldEnabled(field, true);
      return;
    }
    if (field.id.startsWith('org-evidence-')) {
      setFieldEnabled(field, canRecordEvidence && !blocked);
      return;
    }
    setFieldEnabled(field, canConfigure && !blocked);
  });

  if (!canVerify) {
    setFieldEnabled(el('org-group-verification'), false);
    setFieldEnabled(el('org-group-verified-date'), false);
  }
  if (!canRecognize) setFieldEnabled(el('org-group-recognition'), false);
  if (!canPublish) setFieldEnabled(el('org-group-publication'), false);
  if (!canConfigure) setFieldEnabled(el('org-group-save'), false);
  if (blocked) setFieldEnabled(el('org-group-save'), false);
}

function fillForm(record: GroupDoc | null, standingId: string | null, creatingLocal: boolean): void {
  const standing = standingId && isStandingGroupId(standingId);
  mode = standing
    ? record
      ? 'standing-edit'
      : 'standing-create'
    : record
      ? 'local-edit'
      : 'local-create';

  document.querySelectorAll('[data-org-standing-only]').forEach((node) => {
    if (node instanceof HTMLElement) node.hidden = !standing;
  });
  document.querySelectorAll('[data-org-local-only]').forEach((node) => {
    if (node instanceof HTMLElement) node.hidden = Boolean(standing);
  });

  const label = readStandingLabels().find((item) => item.id === standingId);
  const standingName = document.querySelector('[data-org-standing-name]');
  if (standingName) standingName.textContent = label?.name ?? standingId ?? '';

  const source = document.querySelector('[data-organization-group-source]');
  if (source) {
    source.textContent = standing
      ? record
        ? 'Standing committee overlay on file. Educational name and recognition stay fixed by the General Laws profile.'
        : 'No local configuration yet. Saving creates a standing overlay; the educational profile remains the name source.'
      : record
        ? 'Local group record. Classification cannot change after create.'
        : 'New local group. Classification is fixed after the first save.';
  }

  el<HTMLInputElement>('org-group-id').value = record?.groupId ?? standingId ?? '';
  el<HTMLInputElement>('org-group-version').value = record ? String(record.version) : '';
  el<HTMLInputElement>('org-group-evidence-id').value = record?.evidenceId ?? '';
  el<HTMLInputElement>('org-group-pending-evidence-id').value = '';
  el<HTMLInputElement>('org-group-id-input').value = record?.groupId ?? '';
  el<HTMLInputElement>('org-group-id-input').disabled = Boolean(record) || Boolean(standing);
  el<HTMLSelectElement>('org-group-classification').value =
    record?.classification && record.classification !== 'standing-committee'
      ? record.classification
      : 'local-committee';
  el<HTMLSelectElement>('org-group-classification').disabled = Boolean(record);
  el<HTMLInputElement>('org-group-name').value = record?.name ?? '';
  el<HTMLTextAreaElement>('org-group-summary').value = record?.localSummary ?? '';
  el<HTMLSelectElement>('org-group-recognition').value =
    record?.recognition ?? (standing ? 'established-by-general-laws' : 'proposed');
  el<HTMLSelectElement>('org-group-operating').value = record?.operatingStatus ?? (standing ? 'active' : 'inactive');
  const recruitment = record?.recruitment ?? emptyRecruitment();
  el<HTMLSelectElement>('org-group-recruitment-status').value = recruitment.status;
  for (const modeValue of recruitmentModes) {
    const input = document.querySelector<HTMLInputElement>(`[data-recruitment-mode="${modeValue}"]`);
    if (input) input.checked = recruitment.modes.includes(modeValue);
  }
  el<HTMLInputElement>('org-group-recruitment-opens').value = recruitment.opensOn ?? '';
  el<HTMLInputElement>('org-group-recruitment-closes').value = recruitment.closesOn ?? '';
  el<HTMLInputElement>('org-group-review-by').value = record?.reviewBy ?? '';
  el<HTMLSelectElement>('org-group-verification').value = record?.verificationStatus ?? 'unverified';
  el<HTMLInputElement>('org-group-verified-date').value = record?.verifiedDate ?? '';
  el<HTMLSelectElement>('org-group-publication').value = record?.publication ?? 'private';
  el<HTMLSelectElement>('org-evidence-kind').value = '';
  el<HTMLInputElement>('org-evidence-observed').value = '';
  el<HTMLInputElement>('org-evidence-locator').value = '';
  const evidenceNote = document.querySelector('[data-org-current-evidence]');
  if (evidenceNote) {
    evidenceNote.textContent = record?.evidenceId
      ? `Current evidence id: ${record.evidenceId}`
      : 'No evidence linked yet.';
  }

  void creatingLocal;
  loaded = record;
  staleEditor.clear();
  formUi?.clearErrors();
  formUi?.markClean();
}

function buildInput(): { groupId: string; input: GroupInput; intent: { verify?: boolean; approve?: boolean }; evidenceDraft: {
  kind: EvidenceKind;
  locator: string;
  observedDate: string;
} | null } {
  const standing = mode.startsWith('standing');
  const groupId = standing
    ? el<HTMLInputElement>('org-group-id').value.trim()
    : (loaded?.groupId ?? el<HTMLInputElement>('org-group-id-input').value.trim());
  const classification = (standing
    ? 'standing-committee'
    : el<HTMLSelectElement>('org-group-classification').value) as GroupClassification;
  const localSummaryRaw = el<HTMLTextAreaElement>('org-group-summary').value.trim();
  const recruitmentStatus = el<HTMLSelectElement>('org-group-recruitment-status').value as RecruitmentStatus;
  const verificationStatus = el<HTMLSelectElement>('org-group-verification').value as VerificationStatus;
  const publication = el<HTMLSelectElement>('org-group-publication').value as PublicationStatus;
  const verifiedDate = el<HTMLInputElement>('org-group-verified-date').value || null;
  const evidenceKind = el<HTMLSelectElement>('org-evidence-kind').value as EvidenceKind | '';
  const evidenceLocator = el<HTMLInputElement>('org-evidence-locator').value.trim();
  const evidenceObserved = el<HTMLInputElement>('org-evidence-observed').value;
  const evidenceDraft =
    evidenceKind && evidenceLocator && evidenceObserved
      ? { kind: evidenceKind, locator: evidenceLocator, observedDate: evidenceObserved }
      : null;

  const input: GroupInput = {
    groupId,
    classification,
    name: standing ? null : el<HTMLInputElement>('org-group-name').value.trim(),
    localSummary: localSummaryRaw || null,
    recognition: el<HTMLSelectElement>('org-group-recognition').value as RecognitionState,
    operatingStatus: el<HTMLSelectElement>('org-group-operating').value as OperatingStatus,
    recruitment: {
      status: recruitmentStatus,
      modes: readModes(),
      opensOn: el<HTMLInputElement>('org-group-recruitment-opens').value || null,
      closesOn: el<HTMLInputElement>('org-group-recruitment-closes').value || null,
    },
    verificationStatus,
    verifiedDate: verificationStatus === 'verified' ? verifiedDate : null,
    evidenceId: el<HTMLInputElement>('org-group-evidence-id').value || null,
    reviewBy: el<HTMLInputElement>('org-group-review-by').value || null,
    publication,
  };

  return {
    groupId,
    input,
    intent: {
      verify: verificationStatus === 'verified',
      approve: publication === 'approved',
    },
    evidenceDraft,
  };
}

function warnMaterialLoss(before: GroupDoc | null, after: GroupInput): boolean {
  if (!before) return true;
  if (before.verificationStatus !== 'verified' && before.publication !== 'approved') return true;
  const material =
    before.name !== after.name ||
    before.localSummary !== after.localSummary ||
    before.recognition !== after.recognition ||
    before.operatingStatus !== after.operatingStatus ||
    JSON.stringify(before.recruitment) !== JSON.stringify(after.recruitment) ||
    before.evidenceId !== after.evidenceId;
  if (!material) return true;
  return window.confirm(
    'These changes touch material fields on a verified or approved record. Saving without a fresh administrator review will lower verification to needs-review and withdraw publication approval. Continue?',
  );
}

async function loadGroup(state: OrganizationRuntimeState): Promise<void> {
  const search = params();
  const creating = search.get('new') === '1';
  const groupId = search.get('id')?.trim() || '';
  const form = el<HTMLFormElement>('organization-group-form');
  const denied = el<HTMLElement>('organization-group-denied');

  if (!groupId && !creating) {
    denied.hidden = false;
    form.hidden = true;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent =
      'Choose a group from the list, or create a local group.';
    return;
  }

  if (creating && state.role !== 'administrator') {
    denied.hidden = false;
    form.hidden = true;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent =
      'Only administrators may create local groups.';
    return;
  }

  if (groupId && !actorCan(state, 'read-group-config', groupId) && state.role !== 'administrator') {
    denied.hidden = false;
    form.hidden = true;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent =
      'This account has no grant for that group.';
    return;
  }

  denied.hidden = true;
  form.hidden = false;

  if (creating) {
    fillForm(null, null, true);
    applyCapabilityChrome(state, null);
    setOrganizationStatus(el('organization-admin-status'), 'New local group draft.');
    return;
  }

  if (!state.persistenceAvailable) {
    if (groupId && isStandingGroupId(groupId)) {
      fillForm(null, groupId, false);
      applyCapabilityChrome(state, groupId);
      setOrganizationStatus(
        el('organization-admin-status'),
        'Standing definition only — organization persistence is off in this build.',
        'warning',
      );
      return;
    }
    denied.hidden = false;
    form.hidden = true;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent =
      'Organization persistence is not enabled in this build.';
    return;
  }

  const { organizationClientDb, getOrganizationGroup } = await import('../lib/firebase/organization');
  const record = await getOrganizationGroup(organizationClientDb(), groupId);
  if (state.role !== 'administrator' && !record) {
    denied.hidden = false;
    form.hidden = true;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent =
      'That group is unavailable for this account.';
    return;
  }
  if (!record && isStandingGroupId(groupId)) {
    fillForm(null, groupId, false);
    applyCapabilityChrome(state, groupId);
    setOrganizationStatus(el('organization-admin-status'), 'No local configuration — ready to create standing overlay.');
    return;
  }
  if (!record) {
    denied.hidden = false;
    form.hidden = true;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent = 'Group not found.';
    return;
  }
  fillForm(record, isStandingGroupId(groupId) ? groupId : null, false);
  applyCapabilityChrome(state, groupId);
  setOrganizationStatus(el('organization-admin-status'), `Editing ${record.name ?? groupId}.`);
}

async function saveGroup(): Promise<void> {
  if (!runtime) return;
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

  const built = buildInput();
  if (!built.groupId) {
    formUi?.showFieldErrors([{ field: 'groupIdInput', message: 'Enter a local group id.' }]);
    return;
  }
  if (built.input.localSummary && containsContactDetails(built.input.localSummary)) {
    formUi?.showFieldErrors([{ field: 'localSummary', message: 'Do not put contact details in a local summary.' }]);
    return;
  }
  if (built.evidenceDraft && containsContactDetails(built.evidenceDraft.locator)) {
    formUi?.showFieldErrors([{ field: 'evidenceLocator', message: 'Do not put contact details in an evidence locator.' }]);
    return;
  }

  const problems =
    loaded != null
      ? groupUpdateProblems(loaded, {
          ...built.input,
          verifiedVersion: loaded.verifiedVersion,
          approvedVersion: loaded.approvedVersion,
          version: loaded.version,
          lastAuditId: loaded.lastAuditId,
          createdAt: loaded.createdAt,
          updatedAt: loaded.updatedAt,
        } as OrganizationGroupRecord)
      : groupProblems(
          {
            ...built.input,
            verifiedVersion: null,
            approvedVersion: null,
            version: 1,
            lastAuditId: '',
            createdAt: null,
            updatedAt: null,
          } as OrganizationGroupRecord,
          built.groupId,
        );
  if (problems.length) {
    formUi?.showFailure(new Error(problems.join(' ')));
    notify(problems[0] ?? 'Validation failed.', 'error');
    return;
  }

  if (runtime.role !== 'administrator' && loaded) {
    const allowed = new Set<string>(coordinatorGroupFields);
    for (const key of Object.keys(built.input) as (keyof GroupInput)[]) {
      if (allowed.has(key)) continue;
      if (JSON.stringify(loaded[key]) !== JSON.stringify(built.input[key])) {
        formUi?.showFailure(new Error('Your grant can change only summary, recruitment, review date, and evidence.'));
        return;
      }
    }
  }

  if (!warnMaterialLoss(loaded, built.input)) return;
  if (
    built.input.operatingStatus === 'archived' &&
    loaded?.operatingStatus !== 'archived' &&
    !window.confirm('Archive this group? History is kept; the group cannot leave archived status later.')
  ) {
    return;
  }

  const {
    organizationDb,
    createGroup,
    updateGroup,
    recordEvidence,
    newOrganizationId,
    isStaleOrganizationRecordError,
  } = await import('../lib/firebase/organization');
  const db = organizationDb();
  const actor = { uid: runtime.uid };

  if (built.evidenceDraft) {
    const pending =
      el<HTMLInputElement>('org-group-pending-evidence-id').value || newOrganizationId('ev');
    el<HTMLInputElement>('org-group-pending-evidence-id').value = pending;
    const evidenceId = await recordEvidence(
      db,
      actor,
      {
        groupId: built.groupId,
        targetType: 'group',
        targetId: built.groupId,
        kind: built.evidenceDraft.kind,
        locator: built.evidenceDraft.locator,
        observedDate: built.evidenceDraft.observedDate,
        reviewBy: built.input.reviewBy,
        supersedesEvidenceId: loaded?.evidenceId ?? null,
      },
      pending,
    );
    built.input.evidenceId = evidenceId;
    el<HTMLInputElement>('org-group-evidence-id').value = evidenceId;
  }

  try {
    if (loaded) {
      await updateGroup(
        db,
        actor,
        built.groupId,
        loaded.version,
        built.input,
        built.evidenceDraft ? 'correction' : 'routine-review',
        runtime.role === 'administrator' ? built.intent : {},
      );
    } else {
      await createGroup(db, actor, built.input, 'initial-record');
    }
  } catch (error) {
    if (isStaleOrganizationRecordError(error)) {
      staleEditor.markStale();
      notify(STALE_MESSAGE, 'error');
      setOrganizationStatus(el('organization-admin-status'), STALE_MESSAGE, 'error');
      return;
    }
    throw error;
  }

  el<HTMLInputElement>('org-group-pending-evidence-id').value = '';
  notify('Group saved.', 'success');
  setOrganizationStatus(el('organization-admin-status'), 'Group saved.');
  if (!params().get('id')) {
    window.history.replaceState({}, '', `/admin/organization/group/?id=${encodeURIComponent(built.groupId)}`);
  }
  await loadGroup(runtime);
}

export function initOrganizationGroupDetailPage(): void {
  if (!document.querySelector('[data-organization-surface="group-detail"]')) return;

  formUi = new FormController({
    form: el('organization-group-form'),
    summary: el('organization-group-form-summary'),
    fieldMap: {
      groupIdInput: 'org-group-id-input',
      name: 'org-group-name',
      localSummary: 'org-group-summary',
      evidenceLocator: 'org-evidence-locator',
    },
    snapshot,
  });
  formUi.guardUnload(true);

  const saveAction = createAsyncAction(el<HTMLButtonElement>('org-group-save'), { busy: 'Saving…' }, opLock);
  el<HTMLFormElement>('organization-group-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void saveAction.run(async () => {
      try {
        await saveGroup();
      } catch (error) {
        formUi?.showFailure(error);
        notify(humanizeError(error), 'error');
        setOrganizationStatus(el('organization-admin-status'), humanizeError(error), 'error');
      }
    });
  });

  el('org-group-reload').addEventListener('click', () => {
    if (formUi?.isDirty() && !window.confirm('Reload and discard unsaved edits?')) return;
    if (!runtime) return;
    void opLock.run(async () => {
      await loadGroup(runtime!);
    });
  });

  subscribeOrganizationPage((state, error) => {
    authGeneration += 1;
    runtime = state;
    const banner = el<HTMLElement>('organization-control-banner');
    if (error) {
      setOrganizationStatus(el('organization-admin-status'), error, 'error');
      banner.hidden = true;
      el<HTMLFormElement>('organization-group-form').hidden = true;
      return;
    }
    if (!state) {
      setOrganizationStatus(el('organization-admin-status'), 'Waiting for administrative access…');
      banner.hidden = true;
      el<HTMLFormElement>('organization-group-form').hidden = true;
      return;
    }
    banner.hidden = false;
    banner.textContent = controlBannerText(state);
    void opLock.run(async () => {
      const generation = authGeneration;
      try {
        await loadGroup(state);
        if (generation !== authGeneration) return;
      } catch (loadError) {
        if (generation !== authGeneration) return;
        setOrganizationStatus(el('organization-admin-status'), humanizeError(loadError), 'error');
        el<HTMLFormElement>('organization-group-form').hidden = true;
      }
    });
  });

}
