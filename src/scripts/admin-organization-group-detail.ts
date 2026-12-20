import {
  applyReviewStamps,
  containsContactDetails,
  coordinatorGroupFields,
  evidenceProblems,
  evidenceSupports,
  groupProblems,
  groupPublicationFields,
  groupUpdateProblems,
  groupVerificationFields,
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
  clearGroupPendingRef,
  matchingGroupPendingRef,
  purgeAllPendingEvidenceStorage,
  purgeLegacyPendingEvidenceStorage,
  installOrganizationEvidenceDelayHook,
  readCreatePendingRef,
  readGroupPendingRef,
  waitForOrganizationEvidenceDelay,
  waitForOrganizationTargetResponseDelay,
  waitForOrganizationTargetWriteDelay,
  writeGroupPendingRef,
  type OpaquePendingEvidenceRef,
} from './admin-organization-evidence-recovery';
import {
  accessSnapshotMatches,
  actorCan,
  clearDerivedOrganizationText,
  clearFormControls,
  controlBannerText,
  createLatestRefreshQueue,
  deliberateReviewIntent,
  readStandingLabels,
  setOrganizationStatus,
  snapshotAccess,
  subscribeOrganizationPage,
  waitForSettledOrganizationAccess,
  writeBlockedReason,
  type OrganizationAccessSnapshot,
  type OrganizationRuntimeState,
} from './admin-organization-shared';
import { classifyTargetSaveOutcome, evidencePredecessorId } from '../lib/organization/operations/save-lifecycle';

type GroupDoc = OrganizationGroupRecord & { id: string };

const STALE_MESSAGE =
  'This group changed since you opened it. Your edits are preserved, but saving stays blocked until you reload it.';

const opLock = new OperationLock();
const staleEditor = new StaleEditorGuard();
const refreshQueue = createLatestRefreshQueue();
let runtime: OrganizationRuntimeState | null = null;
let loaded: GroupDoc | null = null;
let mode: 'standing-create' | 'standing-edit' | 'local-create' | 'local-edit' = 'local-create';
let formUi: FormController | null = null;
let pageGeneration = 0;
/** Invalidates in-flight restore/save/supersede work when Clear, replace, or target change happens. */
let evidenceOpGeneration = 0;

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
    reverify: el<HTMLInputElement>('org-group-reverify').checked,
    reapprove: el<HTMLInputElement>('org-group-reapprove').checked,
    evidenceKind: el<HTMLSelectElement>('org-evidence-kind').value,
    evidenceObserved: el<HTMLInputElement>('org-evidence-observed').value,
    evidenceLocator: el<HTMLInputElement>('org-evidence-locator').value,
  });
}

function clearEvidenceDraftFields(): void {
  el<HTMLSelectElement>('org-evidence-kind').value = '';
  el<HTMLInputElement>('org-evidence-observed').value = '';
  el<HTMLInputElement>('org-evidence-locator').value = '';
  el<HTMLInputElement>('org-group-pending-evidence-id').value = '';
}

function invalidateEvidenceOperations(): void {
  evidenceOpGeneration += 1;
}

function currentGroupTargetId(): string {
  return (el<HTMLInputElement>('org-group-id').value || el<HTMLInputElement>('org-group-id-input').value).trim();
}

function currentGroupEvidenceAttempt(): string {
  return el<HTMLInputElement>('org-group-pending-evidence-id').value || loaded?.evidenceId || '';
}

function clearPrivateGroupDom(): void {
  loaded = null;
  pageGeneration += 1;
  invalidateEvidenceOperations();
  clearFormControls(el<HTMLFormElement>('organization-group-form'));
  clearDerivedOrganizationText();
  el<HTMLElement>('organization-group-denied').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
  formUi?.clearErrors();
  formUi?.markClean();
  staleEditor.clear();
}

/** Clear private DOM. Purge opaque recovery only when a settled session is actually lost. */
function clearPrivateGroupState(options: { purgeRecovery?: boolean } = {}): void {
  const purgeRecovery = options.purgeRecovery ?? Boolean(runtime);
  clearPrivateGroupDom();
  runtime = null;
  if (purgeRecovery) purgeAllPendingEvidenceStorage();
}

function hidePrivateGroupForm(): void {
  el<HTMLFormElement>('organization-group-form').hidden = true;
  el<HTMLElement>('organization-group-denied').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
}

function syncEvidenceRecoveryUi(): void {
  const pendingId = el<HTMLInputElement>('org-group-pending-evidence-id').value;
  const box = document.getElementById('org-group-evidence-recovery');
  const text = document.querySelector('[data-org-evidence-recovery-text]');
  if (!(box instanceof HTMLElement)) return;
  box.hidden = !pendingId;
  if (text) {
    text.textContent = pendingId
      ? `A reserved evidence attempt ${pendingId} is outstanding. Retry the identical locator, start a new superseding locator, or clear the pending attempt. The current persisted evidence id is left unchanged until the group save succeeds.`
      : '';
  }
}

function canReadGroupEvidence(state: OrganizationRuntimeState, groupId: string | null): boolean {
  if (!groupId) return state.role === 'administrator';
  return actorCan(state, 'read-evidence', groupId);
}

async function waitForEvidenceDelay(kind: 'read' | 'write'): Promise<void> {
  installOrganizationEvidenceDelayHook();
  await waitForOrganizationEvidenceDelay(kind);
}

function groupAccessStillCurrent(access: OrganizationAccessSnapshot, generation: number): boolean {
  if (generation !== pageGeneration || !accessSnapshotMatches(access) || !runtime) return false;
  return runtime.uid === access.uid && runtime.accessKey === access.accessKey;
}

async function groupAccessStillCurrentAfterSettle(
  access: OrganizationAccessSnapshot,
  generation: number,
): Promise<boolean> {
  if (!(await waitForSettledOrganizationAccess(access))) return false;
  return groupAccessStillCurrent(access, generation);
}

async function groupAttemptStillAuthorizedAfterSettle(
  access: OrganizationAccessSnapshot,
  generation: number,
  groupId: string,
): Promise<boolean> {
  return (
    (await groupAccessStillCurrentAfterSettle(access, generation)) &&
    Boolean(runtime) &&
    canReadGroupEvidence(runtime!, groupId)
  );
}

function groupAttemptStillAuthorized(
  access: OrganizationAccessSnapshot,
  generation: number,
  groupId: string,
): boolean {
  return groupAccessStillCurrent(access, generation) && Boolean(runtime) && canReadGroupEvidence(runtime!, groupId);
}

function groupSupersedeStillCurrent(
  access: OrganizationAccessSnapshot,
  generation: number,
  groupId: string,
  previousPending: string,
  opGeneration: number,
  expectedUid: string,
): boolean {
  return (
    groupAttemptStillAuthorized(access, generation, groupId) &&
    runtime?.uid === expectedUid &&
    evidenceOpGeneration === opGeneration &&
    currentGroupTargetId() === groupId &&
    currentGroupEvidenceAttempt() === previousPending
  );
}

function groupSaveAttemptStillCurrent(pendingEvidenceId: string | null, groupId: string, creating: boolean): boolean {
  if (!runtime) return false;
  if (!pendingEvidenceId) return currentGroupTargetId() === groupId || creating;
  const currentPending = el<HTMLInputElement>('org-group-pending-evidence-id').value;
  if (currentPending && currentPending !== pendingEvidenceId) return false;
  const stored = matchingGroupPendingRef(runtime.uid, groupId, pendingEvidenceId, creating);
  return currentPending === pendingEvidenceId || Boolean(stored);
}

function groupSaveStillOwnsCompletion(
  access: OrganizationAccessSnapshot,
  generation: number,
  opGeneration: number,
  groupId: string,
  pendingEvidenceId: string | null,
  creating: boolean,
): boolean {
  return (
    groupAccessStillCurrent(access, generation) &&
    evidenceOpGeneration === opGeneration &&
    (currentGroupTargetId() === groupId || creating) &&
    groupSaveAttemptStillCurrent(pendingEvidenceId, groupId, creating)
  );
}

async function groupSaveStillOwnsCompletionAfterSettle(
  access: OrganizationAccessSnapshot,
  generation: number,
  opGeneration: number,
  groupId: string,
  pendingEvidenceId: string | null,
  creating: boolean,
): Promise<boolean> {
  if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return false;
  return groupSaveStillOwnsCompletion(access, generation, opGeneration, groupId, pendingEvidenceId, creating);
}

function saveOperationBusy(): boolean {
  return opLock.isBusy;
}

async function reconcileOutstandingGroupSave(
  state: OrganizationRuntimeState,
  access: OrganizationAccessSnapshot,
  generation: number,
): Promise<void> {
  if (opLock.isBusy) return;
  if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return;
  const groupId = currentGroupTargetId();
  if (!groupId || !state.persistenceAvailable) return;
  const stored = readGroupPendingRef(state.uid, groupId) ?? (mode === 'local-create' ? readCreatePendingRef(state.uid) : null);
  if (!stored || stored.targetId !== groupId) return;
  try {
    const { organizationClientDb, getOrganizationEvidenceFromServer, getOrganizationGroupFromServer } =
      await import('../lib/firebase/organization');
    const target = await getOrganizationGroupFromServer(organizationClientDb(), groupId);
    if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return;
    const evidence = stored.committed
      ? await getOrganizationEvidenceFromServer(organizationClientDb(), stored.pendingId)
      : null;
    if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return;
    const outcome = classifyTargetSaveOutcome({
      previousVersion: loaded?.version ?? null,
      previousEvidenceId: loaded?.evidenceId ?? null,
      pendingEvidenceId: stored.pendingId,
      targetVersion: target?.version ?? null,
      targetEvidenceId: target?.evidenceId ?? null,
    });
    if (outcome === 'committed') {
      el<HTMLInputElement>('org-group-pending-evidence-id').value = '';
      clearGroupPendingRef(state.uid, groupId);
      syncEvidenceRecoveryUi();
      if (runtime) await loadGroup(runtime, access);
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
        'Evidence was recorded, but the group save is incomplete. Retry the identical attempt or reload.',
        'warning',
      );
    }
    syncEvidenceRecoveryUi();
  } catch {
    if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return;
    setOrganizationStatus(
      el('organization-admin-status'),
      'The group save outcome is unknown. Retry the identical attempt or reload after access is confirmed.',
      'warning',
    );
  }
}

function disableGroupFormControls(): void {
  el<HTMLFormElement>('organization-group-form')
    .querySelectorAll('input, select, textarea, button')
    .forEach((node) => setFieldEnabled(node, false));
}

function applySaveLockChrome(busy: boolean): void {
  const form = el<HTMLFormElement>('organization-group-form');
  form.setAttribute('aria-busy', busy ? 'true' : 'false');
  if (busy) {
    disableGroupFormControls();
    setOrganizationStatus(el('organization-admin-status'), 'Saving group configuration…');
    return;
  }
  if (!runtime || form.hidden) return;
  const groupId = currentGroupTargetId() || null;
  applyCapabilityChrome(runtime, groupId);
}

async function restorePendingAttempt(
  state: OrganizationRuntimeState,
  groupId: string,
  options: {
    creating?: boolean;
    access?: OrganizationAccessSnapshot;
    generation?: number;
    opGeneration?: number;
  } = {},
): Promise<boolean> {
  const access = options.access ?? snapshotAccess(state);
  const generation = options.generation ?? pageGeneration;
  const opGeneration = options.opGeneration ?? evidenceOpGeneration;
  if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return false;
  if (evidenceOpGeneration !== opGeneration) return true;

  purgeLegacyPendingEvidenceStorage();
  const stored =
    (options.creating ? readCreatePendingRef(state.uid) : null) ?? readGroupPendingRef(state.uid, groupId);
  if (!stored || stored.targetType !== 'group') {
    if (groupAccessStillCurrent(access, generation)) syncEvidenceRecoveryUi();
    return groupAccessStillCurrent(access, generation);
  }
  if (stored.targetId !== groupId) {
    if (groupAccessStillCurrent(access, generation) && !options.creating) {
      clearGroupPendingRef(state.uid, groupId);
      syncEvidenceRecoveryUi();
    }
    return groupAccessStillCurrent(access, generation);
  }
  if (!canReadGroupEvidence(state, stored.groupId ?? stored.targetId)) {
    if (groupAccessStillCurrent(access, generation)) {
      clearGroupPendingRef(state.uid, stored.targetId);
      clearEvidenceDraftFields();
      syncEvidenceRecoveryUi();
    }
    return groupAccessStillCurrent(access, generation);
  }

  if (!groupAttemptStillAuthorized(access, generation, stored.targetId)) return false;
  el<HTMLInputElement>('org-group-pending-evidence-id').value = stored.pendingId;
  if (options.creating) {
    el<HTMLInputElement>('org-group-id-input').value = stored.targetId;
    el<HTMLInputElement>('org-group-id').value = stored.targetId;
  }

  if (!stored.committed || !state.persistenceAvailable) {
    if (groupAccessStillCurrent(access, generation)) syncEvidenceRecoveryUi();
    return groupAccessStillCurrent(access, generation);
  }

  try {
    const { organizationClientDb, getOrganizationEvidenceFromServer, getOrganizationGroupFromServer } =
      await import('../lib/firebase/organization');
    await waitForEvidenceDelay('read');
    const evidence = await getOrganizationEvidenceFromServer(organizationClientDb(), stored.pendingId);
    if (!(await groupAttemptStillAuthorizedAfterSettle(access, generation, stored.targetId))) return false;
    if (evidenceOpGeneration !== opGeneration) return groupAccessStillCurrent(access, generation);
    const current = matchingGroupPendingRef(state.uid, stored.targetId, stored.pendingId, Boolean(options.creating));
    if (!current || current.pendingId !== stored.pendingId) {
      syncEvidenceRecoveryUi();
      return true;
    }
    if (!evidence || evidence.targetType !== 'group' || evidence.targetId !== stored.targetId) {
      syncEvidenceRecoveryUi();
      return true;
    }
    const target = await getOrganizationGroupFromServer(organizationClientDb(), stored.targetId);
    if (!(await groupAttemptStillAuthorizedAfterSettle(access, generation, stored.targetId))) return false;
    if (evidenceOpGeneration !== opGeneration) return groupAccessStillCurrent(access, generation);
    if (target?.evidenceId === stored.pendingId) {
      el<HTMLInputElement>('org-group-pending-evidence-id').value = '';
      clearGroupPendingRef(state.uid, stored.targetId);
      syncEvidenceRecoveryUi();
      return true;
    }
    el<HTMLSelectElement>('org-evidence-kind').value = evidence.kind;
    el<HTMLInputElement>('org-evidence-observed').value = evidence.observedDate;
    el<HTMLInputElement>('org-evidence-locator').value = evidence.locator;
    if (evidence.reviewBy) el<HTMLInputElement>('org-group-review-by').value = evidence.reviewBy;
  } catch {
    if (!(await groupAttemptStillAuthorizedAfterSettle(access, generation, stored.targetId))) return false;
    if (evidenceOpGeneration !== opGeneration) return groupAccessStillCurrent(access, generation);
    const current = matchingGroupPendingRef(state.uid, stored.targetId, stored.pendingId, Boolean(options.creating));
    if (!current) {
      syncEvidenceRecoveryUi();
      return true;
    }
    clearGroupPendingRef(state.uid, stored.targetId);
    clearEvidenceDraftFields();
  }
  if (!groupAccessStillCurrent(access, generation)) return false;
  if (evidenceOpGeneration !== opGeneration) return true;
  syncEvidenceRecoveryUi();
  return true;
}

function rememberOpaquePending(
  uid: string,
  groupId: string,
  pendingId: string,
  supersedesEvidenceId: string | null,
  committed: boolean,
  creating: boolean,
): OpaquePendingEvidenceRef | null {
  if (!runtime || runtime.uid !== uid) return null;
  const existing = matchingGroupPendingRef(uid, groupId, pendingId, creating);
  const ref: OpaquePendingEvidenceRef = {
    version: 2,
    pendingId,
    targetType: 'group',
    targetId: groupId,
    groupId,
    supersedesEvidenceId: existing ? existing.supersedesEvidenceId : supersedesEvidenceId,
    committed: committed || existing?.committed === true,
  };
  writeGroupPendingRef(uid, groupId, ref, { creating });
  return ref;
}

function readEvidenceDraftFields(): {
  kind: string;
  locator: string;
  observedDate: string;
  partial: boolean;
  complete: boolean;
} {
  const kind = el<HTMLSelectElement>('org-evidence-kind').value;
  const locator = el<HTMLInputElement>('org-evidence-locator').value.trim();
  const observedDate = el<HTMLInputElement>('org-evidence-observed').value;
  const any = Boolean(kind || locator || observedDate);
  const complete = Boolean(kind && locator && observedDate);
  return { kind, locator, observedDate, partial: any && !complete, complete };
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
  if (opLock.isBusy) disableGroupFormControls();
}

function fillForm(record: GroupDoc | null, standingId: string | null, creatingLocal: boolean): void {
  invalidateEvidenceOperations();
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
  el<HTMLInputElement>('org-group-reverify').checked = false;
  el<HTMLInputElement>('org-group-reapprove').checked = false;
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
  const evidenceFields = readEvidenceDraftFields();
  const evidenceDraft =
    evidenceFields.complete
      ? {
          kind: evidenceFields.kind as EvidenceKind,
          locator: evidenceFields.locator,
          observedDate: evidenceFields.observedDate,
        }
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
    intent: deliberateReviewIntent({
      nextVerification: verificationStatus,
      nextPublication: publication,
      beforeVerification: loaded?.verificationStatus ?? null,
      beforePublication: loaded?.publication ?? null,
      reverify: el<HTMLInputElement>('org-group-reverify').checked,
      reapprove: el<HTMLInputElement>('org-group-reapprove').checked,
    }),
    evidenceDraft,
  };
}

function warnOrdinaryReview(before: GroupDoc | null, after: GroupInput, intent: { verify?: boolean; approve?: boolean }): boolean {
  if (!before) return true;
  const material =
    before.name !== after.name ||
    before.localSummary !== after.localSummary ||
    before.recognition !== after.recognition ||
    before.operatingStatus !== after.operatingStatus ||
    JSON.stringify(before.recruitment) !== JSON.stringify(after.recruitment) ||
    before.evidenceId !== after.evidenceId;
  if (!material) return true;
  if (before.verificationStatus === 'verified' && after.verificationStatus === 'verified' && !intent.verify) {
    return window.confirm(
      'These material changes keep Verification set to verified without “Re-verify this revision”. Saving will lower verification to needs-review (and withdraw publication approval if still approved without re-approval). Continue?',
    );
  }
  if (before.publication === 'approved' && after.publication === 'approved' && !intent.approve) {
    return window.confirm(
      'These material changes keep Publication set to approved without “Re-approve publication”. Saving will withdraw publication approval. Continue?',
    );
  }
  return true;
}

async function loadGroup(state: OrganizationRuntimeState, access: OrganizationAccessSnapshot): Promise<void> {
  const search = params();
  const creating = search.get('new') === '1';
  const groupId = search.get('id')?.trim() || '';
  const form = el<HTMLFormElement>('organization-group-form');
  const denied = el<HTMLElement>('organization-group-denied');

  form.hidden = true;
  denied.hidden = true;
  loaded = null;
  const generation = pageGeneration;

  if (!(await waitForSettledOrganizationAccess(access))) return;

  if (!groupId && !creating) {
    denied.hidden = false;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent =
      'Choose a group from the list, or create a local group.';
    return;
  }

  if (creating && state.role !== 'administrator') {
    denied.hidden = false;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent =
      'Only administrators may create local groups.';
    return;
  }

  if (groupId && !actorCan(state, 'read-group-config', groupId) && state.role !== 'administrator') {
    denied.hidden = false;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent =
      'This account has no grant for that group.';
    return;
  }

  if (creating) {
    if (!accessSnapshotMatches(access) || generation !== pageGeneration) return;
    fillForm(null, null, true);
    applyCapabilityChrome(state, null);
    const createRef = readCreatePendingRef(state.uid);
    if (createRef?.targetType === 'group' && createRef.targetId) {
      const restored = await restorePendingAttempt(state, createRef.targetId, {
        creating: true,
        access,
        generation,
      });
      if (!restored || !accessSnapshotMatches(access) || generation !== pageGeneration) return;
      applyCapabilityChrome(state, createRef.targetId);
    } else {
      syncEvidenceRecoveryUi();
    }
    if (!accessSnapshotMatches(access) || generation !== pageGeneration) return;
    form.hidden = false;
    setOrganizationStatus(el('organization-admin-status'), 'New local group draft.');
    return;
  }

  if (!state.persistenceAvailable) {
    if (groupId && isStandingGroupId(groupId)) {
      if (!accessSnapshotMatches(access)) return;
      fillForm(null, groupId, false);
      applyCapabilityChrome(state, groupId);
      form.hidden = false;
      setOrganizationStatus(
        el('organization-admin-status'),
        'Standing definition only — organization persistence is off in this build.',
        'warning',
      );
      return;
    }
    denied.hidden = false;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent =
      'Organization persistence is not enabled in this build.';
    return;
  }

  const { organizationClientDb, getOrganizationGroupFromServer } = await import('../lib/firebase/organization');
  const record = await getOrganizationGroupFromServer(organizationClientDb(), groupId);
  if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return;

  if (state.role !== 'administrator' && !record) {
    denied.hidden = false;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent =
      'That group is unavailable for this account.';
    return;
  }
  if (!record && isStandingGroupId(groupId)) {
    fillForm(null, groupId, false);
    applyCapabilityChrome(state, groupId);
    const restored = await restorePendingAttempt(state, groupId, { access, generation });
    if (!restored || !accessSnapshotMatches(access) || generation !== pageGeneration) return;
    form.hidden = false;
    setOrganizationStatus(el('organization-admin-status'), 'No local configuration — ready to create standing overlay.');
    return;
  }
  if (!record) {
    denied.hidden = false;
    denied.querySelector('[data-organization-group-denied-reason]')!.textContent = 'Group not found.';
    return;
  }
  fillForm(record, isStandingGroupId(groupId) ? groupId : null, false);
  applyCapabilityChrome(state, groupId);
  const restored = await restorePendingAttempt(state, groupId, { access, generation });
  if (!restored || !accessSnapshotMatches(access) || generation !== pageGeneration) return;
  form.hidden = false;
  setOrganizationStatus(el('organization-admin-status'), `Editing ${record.name ?? groupId}.`);
}

async function saveGroup(): Promise<void> {
  if (!runtime) return;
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
        message: 'Finish the evidence locator (kind, observed date, and locator) or clear those fields.',
      },
    ]);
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

  // Reserve a stable evidence id in memory before validation — do not mutate the live form yet.
  let pendingEvidenceId: string | null = null;
  if (built.evidenceDraft) {
    pendingEvidenceId =
      el<HTMLInputElement>('org-group-pending-evidence-id').value ||
      `ev_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    built.input.evidenceId = pendingEvidenceId;
  }

  const pendingHint =
    el<HTMLInputElement>('org-group-pending-evidence-id').value || pendingEvidenceId || '';
  const existingPending = pendingHint
    ? matchingGroupPendingRef(expectedUid, built.groupId, pendingHint, mode === 'local-create')
    : mode === 'local-create'
      ? (() => {
          const createRef = readCreatePendingRef(expectedUid);
          return createRef?.targetType === 'group' && createRef.targetId === built.groupId ? createRef : null;
        })()
      : (() => {
          const groupRef = readGroupPendingRef(expectedUid, built.groupId);
          return groupRef?.targetType === 'group' && groupRef.targetId === built.groupId ? groupRef : null;
        })();
  const evidencePayload = built.evidenceDraft
    ? {
        groupId: built.groupId,
        targetType: 'group' as const,
        targetId: built.groupId,
        kind: built.evidenceDraft.kind,
        locator: built.evidenceDraft.locator,
        observedDate: built.evidenceDraft.observedDate,
        reviewBy: built.input.reviewBy,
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
      built.input.verificationStatus === 'verified' &&
      !evidenceSupports(evidencePayload, {
        targetType: 'group',
        targetId: built.groupId,
        groupId: built.groupId,
        verifiedDate: built.input.verifiedDate,
      })
    ) {
      const message =
        'Evidence observed date must be on or before the verified date, and must target this group.';
      formUi?.showFailure(new Error(message));
      notify('Evidence does not support this verification date.', 'error');
      setOrganizationStatus(el('organization-admin-status'), message, 'error');
      return;
    }
  }

  const intent = access.role === 'administrator' ? built.intent : {};
  const stamped = applyReviewStamps(
    expectedLoaded,
    {
      ...built.input,
      verifiedVersion: expectedLoaded?.verifiedVersion ?? null,
      approvedVersion: expectedLoaded?.approvedVersion ?? null,
    },
    { verification: groupVerificationFields, publication: groupPublicationFields },
    intent,
  );
  const stampedRecord = {
    ...stamped,
    version: (expectedLoaded?.version ?? 0) + 1,
    lastAuditId: expectedLoaded?.lastAuditId ?? '',
    createdAt: expectedLoaded?.createdAt ?? null,
    updatedAt: expectedLoaded?.updatedAt ?? null,
  } as OrganizationGroupRecord;

  const problems =
    expectedLoaded != null
      ? groupUpdateProblems(expectedLoaded, stampedRecord)
      : groupProblems(stampedRecord, built.groupId);
  if (problems.length) {
    formUi?.showFailure(new Error(problems.join(' ')));
    notify(problems[0] ?? 'Validation failed.', 'error');
    return;
  }

  if (runtime.role !== 'administrator' && expectedLoaded) {
    const allowed = new Set<string>(coordinatorGroupFields);
    for (const key of Object.keys(built.input) as (keyof GroupInput)[]) {
      if (allowed.has(key)) continue;
      if (JSON.stringify(expectedLoaded[key]) !== JSON.stringify(built.input[key])) {
        formUi?.showFailure(new Error('Your grant can change only summary, recruitment, review date, and evidence.'));
        return;
      }
    }
  }

  if (!warnOrdinaryReview(expectedLoaded, built.input, built.intent)) return;
  if (
    built.input.operatingStatus === 'archived' &&
    expectedLoaded?.operatingStatus !== 'archived' &&
    !window.confirm('Archive this group? History is kept; the group cannot leave archived status later.')
  ) {
    return;
  }

  if (!(await groupAccessStillCurrentAfterSettle(access, generation)) || loaded !== expectedLoaded) {
    const message = 'Your organization access changed. The save was cancelled; reload and try again.';
    notify(message, 'error');
    setOrganizationStatus(el('organization-admin-status'), message, 'error');
    return;
  }

  const {
    organizationDb,
    createGroup,
    updateGroup,
    recordEvidence,
    isStaleOrganizationRecordError,
    OrganizationValidationError,
    organizationClientDb,
    getOrganizationEvidenceFromServer,
    getOrganizationGroupFromServer,
  } = await import('../lib/firebase/organization');

  if (!(await groupAccessStillCurrentAfterSettle(access, generation)) || loaded !== expectedLoaded) {
    const message = 'Your organization access changed. The save was cancelled; reload and try again.';
    notify(message, 'error');
    setOrganizationStatus(el('organization-admin-status'), message, 'error');
    return;
  }

  // Keep the reserved id in the DOM after validation, but only persist an opaque reference. Never
  // overwrite a committed attempt with an edited payload before recordEvidence reconciles it.
  if (pendingEvidenceId) {
    el<HTMLInputElement>('org-group-pending-evidence-id').value = pendingEvidenceId;
    if (!existingPending || existingPending.pendingId === pendingEvidenceId) {
      rememberOpaquePending(
        expectedUid,
        built.groupId,
        pendingEvidenceId,
        evidencePayload?.supersedesEvidenceId ?? null,
        existingPending?.committed === true,
        mode === 'local-create',
      );
    }
    syncEvidenceRecoveryUi();
  }

  const db = organizationDb();
  const actor = { uid: expectedUid };
  const creatingLocal = mode === 'local-create';

  if (evidencePayload && pendingEvidenceId) {
    try {
      const evidenceId = await recordEvidence(db, actor, evidencePayload, pendingEvidenceId);
      await waitForEvidenceDelay('write');
      if (
        !(await groupAttemptStillAuthorizedAfterSettle(access, generation, built.groupId)) ||
        loaded !== expectedLoaded
      ) {
        // Evidence may already exist, but a lost session must not recreate purged recovery refs.
        if (groupAccessStillCurrent(access, generation)) {
          notify(
            'Evidence may have been recorded, but access changed before the group save. Use the evidence recovery actions after access is restored.',
            'error',
          );
        }
        return;
      }
      if (!groupSaveAttemptStillCurrent(pendingEvidenceId, built.groupId, creatingLocal)) {
        return;
      }
      built.input.evidenceId = evidenceId;
      rememberOpaquePending(
        expectedUid,
        built.groupId,
        evidenceId,
        evidencePayload.supersedesEvidenceId,
        true,
        creatingLocal,
      );
    } catch (error) {
      if (!(await groupAttemptStillAuthorizedAfterSettle(access, generation, built.groupId))) return;
      if (!groupSaveAttemptStillCurrent(pendingEvidenceId, built.groupId, creatingLocal)) return;
      if (error instanceof OrganizationValidationError) {
        const message = `${humanizeError(error)} Use “Start a new superseding locator” for a changed payload, or “Retry identical evidence attempt” if the locator is unchanged.`;
        formUi?.showFailure(error);
        notify(message, 'error');
        setOrganizationStatus(el('organization-admin-status'), message, 'error');
        // Preserve the original opaque attempt; restore locator fields from authorized B4 reads.
        if (runtime) {
          await restorePendingAttempt(runtime, built.groupId, {
            creating: creatingLocal,
            access,
            generation,
          });
        }
        return;
      }
      throw error;
    }
  }

  await waitForOrganizationTargetWriteDelay();
  if (
    !(await groupSaveStillOwnsCompletionAfterSettle(
      access,
      generation,
      opGeneration,
      built.groupId,
      pendingEvidenceId,
      creatingLocal,
    ))
  ) {
    if (groupAccessStillCurrent(access, generation)) {
      notify(
        'The group save finished after this draft changed. Reload to reconcile the saved version with the current form.',
        'error',
      );
    }
    return;
  }

  try {
    if (expectedLoaded) {
      await updateGroup(
        db,
        actor,
        built.groupId,
        expectedLoaded.version,
        built.input,
        built.evidenceDraft ? 'correction' : 'routine-review',
        intent,
      );
    } else {
      await createGroup(db, actor, built.input, 'initial-record');
    }
    await waitForOrganizationTargetResponseDelay();
  } catch (error) {
    if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return;
    if (
      !(await groupSaveStillOwnsCompletionAfterSettle(
        access,
        generation,
        opGeneration,
        built.groupId,
        pendingEvidenceId,
        creatingLocal,
      ))
    ) {
      notify(
        'The group save did not finish on the current draft. Reload to reconcile the saved version if needed.',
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
      const target = await getOrganizationGroupFromServer(organizationClientDb(), built.groupId);
      if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return;
      const evidence = pendingEvidenceId
        ? await getOrganizationEvidenceFromServer(organizationClientDb(), pendingEvidenceId)
        : null;
      if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return;
      const outcome = classifyTargetSaveOutcome({
        previousVersion: expectedLoaded?.version ?? null,
        previousEvidenceId: expectedLoaded?.evidenceId ?? null,
        pendingEvidenceId,
        targetVersion: target?.version ?? null,
        targetEvidenceId: target?.evidenceId ?? null,
      });
      if (outcome === 'committed') {
        el<HTMLInputElement>('org-group-pending-evidence-id').value = '';
        clearGroupPendingRef(expectedUid, built.groupId);
        syncEvidenceRecoveryUi();
        notify('Group saved.', 'success');
        setOrganizationStatus(el('organization-admin-status'), 'Group saved.');
        if (runtime) await loadGroup(runtime, access);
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
        ? 'Evidence was recorded, but the group save is incomplete. Retry the identical attempt.'
        : 'The group save outcome is unknown. Retry the identical attempt or reload.';
      notify(message, 'error');
      setOrganizationStatus(el('organization-admin-status'), message, 'error');
      syncEvidenceRecoveryUi();
      return;
    } catch {
      if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return;
      syncEvidenceRecoveryUi();
      throw error;
    }
  }

  if (!(await groupAccessStillCurrentAfterSettle(access, generation))) {
    // Do not clear a newer authorized page owned by a later generation.
    return;
  }
  if (
    !(await groupSaveStillOwnsCompletionAfterSettle(
      access,
      generation,
      opGeneration,
      built.groupId,
      pendingEvidenceId,
      creatingLocal,
    ))
  ) {
    notify(
      'The group was saved, but this form now has a newer draft. Reload to reconcile the saved version.',
      'error',
    );
    return;
  }

  const confirmed = await getOrganizationGroupFromServer(organizationClientDb(), built.groupId);
  if (!(await groupAccessStillCurrentAfterSettle(access, generation))) return;
  if (pendingEvidenceId && confirmed?.evidenceId !== pendingEvidenceId) {
    const message = 'Evidence was recorded, but the group save is incomplete. Retry the identical attempt.';
    notify(message, 'error');
    setOrganizationStatus(el('organization-admin-status'), message, 'warning');
    syncEvidenceRecoveryUi();
    return;
  }

  el<HTMLInputElement>('org-group-pending-evidence-id').value = '';
  clearGroupPendingRef(expectedUid, built.groupId);
  syncEvidenceRecoveryUi();
  el<HTMLInputElement>('org-group-reverify').checked = false;
  el<HTMLInputElement>('org-group-reapprove').checked = false;
  notify('Group saved.', 'success');
  setOrganizationStatus(el('organization-admin-status'), 'Group saved.');
  if (!params().get('id')) {
    window.history.replaceState({}, '', `/admin/organization/group/?id=${encodeURIComponent(built.groupId)}`);
  }
  if (!runtime || !(await groupAccessStillCurrentAfterSettle(access, generation))) return;
  await loadGroup(runtime, access);
}

export function initOrganizationGroupDetailPage(): void {
  if (!document.querySelector('[data-organization-surface="group-detail"]')) return;
  installOrganizationEvidenceDelayHook();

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
  opLock.subscribe((busy) => applySaveLockChrome(busy));
  el<HTMLFormElement>('organization-group-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (saveOperationBusy()) return;
    void saveAction.run(async () => {
      invalidateEvidenceOperations();
      const accessAtStart = runtime ? snapshotAccess(runtime) : null;
      const generationAtStart = pageGeneration;
      try {
        await saveGroup();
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

  el('org-group-evidence-retry').addEventListener('click', () => {
    if (saveOperationBusy()) return;
    el<HTMLFormElement>('organization-group-form').requestSubmit();
  });
  el('org-group-evidence-supersede').addEventListener('click', () => {
    void (async () => {
      if (saveOperationBusy() || !runtime) return;
      const groupId = el<HTMLInputElement>('org-group-id').value || el<HTMLInputElement>('org-group-id-input').value;
      const previousPending =
        el<HTMLInputElement>('org-group-pending-evidence-id').value || loaded?.evidenceId || null;
      if (!previousPending) {
        notify('There is no confirmed evidence attempt to supersede.', 'error');
        return;
      }
      if (!canReadGroupEvidence(runtime, groupId)) {
        notify('Current access cannot read evidence, so a superseding locator cannot start.', 'error');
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
        if (!groupSupersedeStillCurrent(access, generation, groupId, previousPending, opGeneration, expectedUid)) {
          return;
        }
        if (!existing || existing.targetType !== 'group' || existing.targetId !== groupId) {
          notify('Only a confirmed existing evidence locator can be superseded.', 'error');
          return;
        }
        const pending = `ev_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
        clearEvidenceDraftFields();
        el<HTMLInputElement>('org-group-pending-evidence-id').value = pending;
        writeGroupPendingRef(
          expectedUid,
          groupId,
          {
            version: 2,
            pendingId: pending,
            targetType: 'group',
            targetId: groupId,
            groupId,
            supersedesEvidenceId: previousPending,
            committed: false,
          },
          { creating: mode === 'local-create' },
        );
        syncEvidenceRecoveryUi();
        setOrganizationStatus(
          el('organization-admin-status'),
          'Enter a new locator that supersedes the previous attempt, then save.',
        );
      } catch (error) {
        if (!(await waitForSettledOrganizationAccess(access))) return;
        if (!groupSupersedeStillCurrent(access, generation, groupId, previousPending, opGeneration, expectedUid)) {
          return;
        }
        notify(humanizeError(error), 'error');
      }
    })();
  });
  el('org-group-evidence-clear-pending').addEventListener('click', () => {
    if (saveOperationBusy()) return;
    invalidateEvidenceOperations();
    const groupId = el<HTMLInputElement>('org-group-id').value || el<HTMLInputElement>('org-group-id-input').value;
    clearEvidenceDraftFields();
    el<HTMLInputElement>('org-group-evidence-id').value = loaded?.evidenceId ?? '';
    if (runtime && groupId) clearGroupPendingRef(runtime.uid, groupId);
    syncEvidenceRecoveryUi();
    setOrganizationStatus(
      el('organization-admin-status'),
      'Cleared the pending evidence attempt. Save without a new locator, or enter a fresh complete draft.',
    );
  });

  el('org-group-id-input').addEventListener('input', () => {
    if (saveOperationBusy()) return;
    if (mode === 'local-create') invalidateEvidenceOperations();
  });
  el('org-group-reload').addEventListener('click', () => {
    if (saveOperationBusy()) return;
    if (formUi?.isDirty() && !window.confirm('Reload and discard unsaved edits?')) return;
    invalidateEvidenceOperations();
    if (!runtime) return;
    const access = snapshotAccess(runtime);
    refreshQueue.schedule(async () => {
      if (!accessSnapshotMatches(access) || !runtime) return;
      await loadGroup(runtime, access);
    });
  });

  subscribeOrganizationPage((state, meta) => {
    const banner = el<HTMLElement>('organization-control-banner');

    if (meta?.pending) {
      hidePrivateGroupForm();
      setOrganizationStatus(el('organization-admin-status'), 'Checking organization access…');
      return;
    }

    if (meta?.error || !state) {
      // Auth initializing on reload emits null without pending; keep opaque refs for B4 restore.
      // Purge only after a settled runtime is lost (sign-out / account change) or on hard error.
      clearPrivateGroupState({ purgeRecovery: Boolean(runtime) || Boolean(meta?.error) });
      setOrganizationStatus(
        el('organization-admin-status'),
        meta?.error || 'Waiting for administrative access…',
        meta?.error ? 'error' : 'info',
      );
      banner.hidden = true;
      return;
    }

    // Same access revalidated: keep dirty drafts and reserved evidence retry ids.
    if (meta?.sameAccess && formUi?.isDirty()) {
      runtime = state;
      banner.hidden = false;
      banner.textContent = controlBannerText(state);
      el<HTMLFormElement>('organization-group-form').hidden = false;
      applyCapabilityChrome(state, currentGroupTargetId() || null);
      if (opLock.isBusy) {
        applySaveLockChrome(true);
      } else {
        setOrganizationStatus(el('organization-admin-status'), 'Access revalidated. Unsaved edits were kept.');
        void reconcileOutstandingGroupSave(state, snapshotAccess(state), pageGeneration);
      }
      return;
    }
    if (meta?.sameAccess && !formUi?.isDirty() && loaded) {
      runtime = state;
      banner.hidden = false;
      banner.textContent = controlBannerText(state);
      el<HTMLFormElement>('organization-group-form').hidden = false;
      applyCapabilityChrome(state, loaded.groupId);
      if (opLock.isBusy) {
        applySaveLockChrome(true);
      } else {
        // Restore a readable status after the pending “Checking…” flash on same-access polls.
        setOrganizationStatus(el('organization-admin-status'), `Editing ${loaded.name ?? loaded.groupId}.`);
        void reconcileOutstandingGroupSave(state, snapshotAccess(state), pageGeneration);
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
    el<HTMLFormElement>('organization-group-form').hidden = true;
    // Purge opaque recovery only when access actually changes on an already-settled page.
    // First settle after reload keeps sessionStorage so authorized B4 restore can run.
    if (
      meta?.accessChanged &&
      previousRuntime &&
      previousRuntime.accessKey !== state.accessKey
    ) {
      loaded = null;
      purgeAllPendingEvidenceStorage();
      clearFormControls(el<HTMLFormElement>('organization-group-form'));
      clearDerivedOrganizationText();
    }
    refreshQueue.schedule(async () => {
      if (generation !== pageGeneration || !accessSnapshotMatches(access)) return;
      try {
        await loadGroup(state, access);
      } catch (loadError) {
        if (generation !== pageGeneration || !accessSnapshotMatches(access)) return;
        clearPrivateGroupState();
        setOrganizationStatus(el('organization-admin-status'), humanizeError(loadError), 'error');
      }
    });
  });
}
