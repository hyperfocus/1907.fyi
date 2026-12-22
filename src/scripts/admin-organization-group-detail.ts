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
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { attendanceAccessCopy, createCoordinatorAccessSection, findVolunteersAccessCopy } from './admin-organization-coordinators';
import {
  clearGroupPendingRef,
  clearPendingCreate,
  clearPendingWriteRef,
  detachCreatePendingRef,
  matchingGroupPendingRef,
  readPendingCreate,
  writePendingCreate,
  organizationSaveFaults,
  purgeAllPendingEvidenceStorage,
  purgeLegacyPendingEvidenceStorage,
  installOrganizationEvidenceDelayHook,
  readCreatePendingRef,
  readGroupPendingRef,
  readPendingWriteRef,
  writeGroupPendingRef,
  writePendingWriteRef,
  type OpaquePendingEvidenceRef,
  type PendingWriteRef,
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
  requestOrganizationRevalidation,
  setOrganizationStatus,
  snapshotAccess,
  subscribeOrganizationPage,
  waitForSettledOrganizationAccess,
  writeBlockedReason,
  type OrganizationAccessSnapshot,
  type OrganizationRuntimeState,
  type OrganizationStatusTone,
} from './admin-organization-shared';
import {
  EvidenceDraftPanel,
  FormLifecycle,
  lifecycleAttributes,
  reserveEvidenceId,
  detachedLeftDraftStale,
  restoreEvidenceAttempt,
  saveResultMessage,
  targetRevisionOf,
  type OperationTicket,
  type RestoreOutcome,
} from './admin-organization-form-lifecycle';
import {
  evidencePredecessorId,
  journalRetainable,
  mergeAttemptAuditIds,
  presentSaveResult,
  safeEvidencePredecessor,
  type CommitOutcome,
  type SaveNouns,
  type TargetRevision,
  type TrackedTarget,
  type WriteAttempt,
} from '../lib/organization/operations/save-lifecycle';
import {
  settleBackgroundOutcome,
  type EvidenceIntent,
  type SaveIntent,
} from '../lib/organization/operations/operation-identity';
import type { ReviewIntent } from '../lib/organization/operations/lifecycle';
import type { AuditReasonCode } from '../lib/organization/operations/types';

type GroupDoc = OrganizationGroupRecord & { id: string };

const STALE_MESSAGE =
  'This group changed since you opened it. Your edits are preserved, but saving stays blocked until you reload it.';

const NOUNS: SaveNouns = { subject: 'group', saved: 'Group saved.', stale: STALE_MESSAGE };

const RECOVERY_BLOCKED =
  'The reserved evidence attempt has not been confirmed. Use “Retry identical evidence attempt” to check it again, or clear the pending attempt.';

const PRIOR_UNRESOLVED =
  'An earlier save from this session could not be confirmed yet, so this save was not sent. Your draft is kept; try again once the connection recovers.';

const opLock = new OperationLock();
const refreshQueue = createLatestRefreshQueue();
let runtime: OrganizationRuntimeState | null = null;
let loaded: GroupDoc | null = null;
let mode: 'standing-create' | 'standing-edit' | 'local-create' | 'local-edit' = 'local-create';
let formUi: FormController | null = null;
/** True once a load finished and the form shows authoritative data for the current access. */
let formReady = false;
let lastStatus: { message: string; tone: OrganizationStatusTone } = { message: '', tone: 'info' };

const panel = new EvidenceDraftPanel(
  {
    pending: 'org-group-pending-evidence-id',
    kind: 'org-evidence-kind',
    observed: 'org-evidence-observed',
    locator: 'org-evidence-locator',
    reviewBy: 'org-group-review-by',
    box: 'org-group-evidence-recovery',
    text: '[data-org-evidence-recovery-text]',
  },
  'evidence',
);

/** The page's target: the URL's group, or the create draft. Fixed for the life of a ticket. */
function pageTargetKey(): string {
  const search = params();
  return search.get('new') === '1' ? 'new' : (search.get('id')?.trim() ?? '');
}

const lifecycle = new FormLifecycle({
  lock: opLock,
  targetKey: pageTargetKey,
  runtime: () => runtime,
  accessMatches: accessSnapshotMatches,
  waitForSettled: waitForSettledOrganizationAccess,
  draftFingerprint: () =>
    JSON.stringify([snapshot(), panel.pendingId, el<HTMLInputElement>('org-group-evidence-id').value]),
  onChange: (state, operation, attemptAuditId) => {
    const form = document.getElementById('organization-group-form');
    if (form) lifecycleAttributes(form)(state, operation, attemptAuditId);
  },
});

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function params(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

function setStatus(message: string, tone: OrganizationStatusTone = 'info'): void {
  lastStatus = { message, tone };
  setOrganizationStatus(el('organization-admin-status'), message, tone);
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

/** Visible-field dirty state only. Never an operation identity (see `operation-identity.ts`). */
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

function currentGroupTargetId(): string {
  return (el<HTMLInputElement>('org-group-id').value || el<HTMLInputElement>('org-group-id-input').value).trim();
}

function clearPrivateGroupDom(): void {
  loaded = null;
  formReady = false;
  lifecycle.forgetSaveOperation();
  lifecycle.releaseDraft();
  clearFormControls(el<HTMLFormElement>('organization-group-form'));
  clearDerivedOrganizationText();
  el<HTMLElement>('organization-group-denied').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
  formUi?.clearErrors();
  formUi?.markClean();
}

/** Retire every operation and clear private DOM. Purge recovery only when a settled session is lost. */
function clearPrivateGroupState(options: { purgeRecovery?: boolean } = {}): void {
  const purgeRecovery = options.purgeRecovery ?? Boolean(runtime);
  lifecycle.invalidate();
  clearPrivateGroupDom();
  runtime = null;
  if (purgeRecovery) purgeAllPendingEvidenceStorage();
}

function hidePrivateGroupForm(): void {
  el<HTMLFormElement>('organization-group-form').hidden = true;
  el<HTMLElement>('organization-group-denied').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
}

function canReadGroupEvidence(state: OrganizationRuntimeState, groupId: string | null): boolean {
  if (!groupId) return state.role === 'administrator';
  return actorCan(state, 'read-evidence', groupId);
}

async function readGroupRevision(groupId: string): Promise<TargetRevision | null> {
  const { organizationClientDb, getOrganizationGroupFromServer } = await import('../lib/firebase/organization');
  return targetRevisionOf(await getOrganizationGroupFromServer(organizationClientDb(), groupId));
}

/** Force a fresh authorization lookup; true when this ticket survives it with evidence access. */
async function confirmEvidenceAccess(ticket: OperationTicket, groupId: string): Promise<boolean> {
  requestOrganizationRevalidation();
  if (!(await lifecycle.stillOwns(ticket))) return false;
  return Boolean(runtime) && canReadGroupEvidence(runtime!, groupId);
}

function groupTarget(groupId: string): TrackedTarget {
  return { targetType: 'group', targetId: groupId, groupId };
}

function rememberEvidenceRef(
  uid: string,
  groupId: string,
  pendingId: string,
  supersedesEvidenceId: string | null,
  committed: boolean,
  creating: boolean,
): void {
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
}

function restoreGroupEvidence(
  ticket: OperationTicket,
  stored: OpaquePendingEvidenceRef,
): Promise<RestoreOutcome> {
  const uid = ticket.access.uid;
  return restoreEvidenceAttempt({
    lifecycle,
    ticket,
    panel,
    pendingId: stored.pendingId,
    target: groupTarget(stored.targetId),
    canRead: () => Boolean(runtime) && canReadGroupEvidence(runtime!, stored.groupId ?? stored.targetId),
    clearRef: () => clearGroupPendingRef(uid, stored.targetId, stored.pendingId),
    rememberRestored: (record) =>
      writeGroupPendingRef(
        uid,
        stored.targetId,
        { ...stored, supersedesEvidenceId: record.supersedesEvidenceId ?? null, committed: true },
        { creating: mode === 'local-create' },
      ),
    readTarget: () => readGroupRevision(stored.targetId),
    confirmAccess: () => confirmEvidenceAccess(ticket, stored.targetId),
  });
}

function attemptFromRef(ref: PendingWriteRef): WriteAttempt {
  return {
    target: { targetType: ref.targetType, targetId: ref.targetId, groupId: ref.groupId },
    baseVersion: ref.baseVersion,
    baseAuditId: ref.baseAuditId,
    auditIds: ref.auditIds,
  };
}

async function reconcileGroupWrite(
  ref: PendingWriteRef,
  readTarget: () => Promise<TargetRevision | null>,
  background = false,
): Promise<CommitOutcome> {
  const [{ reconcileWriteAttempt, adminAuditReader }, { organizationClientDb }] = await Promise.all([
    import('../lib/firebase/organization-save'),
    import('../lib/firebase/organization'),
  ]);
  return reconcileWriteAttempt({
    attempt: attemptFromRef(ref),
    actorUid: runtime?.uid ?? '',
    readTarget,
    readAudit: runtime?.role === 'administrator' ? adminAuditReader(organizationClientDb()) : undefined,
    faults: organizationSaveFaults({ background }),
  });
}

function latestAuditId(ref: PendingWriteRef): string {
  return ref.auditIds[ref.auditIds.length - 1] ?? '';
}

/**
 * Settle a journal that no in-memory operation owns (after a reload, or left by an earlier base)
 * against an authoritative read. Retryable proof keeps the journal; anything else clears exactly
 * that journal. Never touches the draft. Returns the outcome, or `abandoned` after losing ownership.
 */
async function settleJournal(
  ticket: OperationTicket,
  ref: PendingWriteRef,
  readTarget: () => Promise<TargetRevision | null>,
  background = false,
): Promise<CommitOutcome | 'abandoned'> {
  const outcome = await reconcileGroupWrite(ref, readTarget, background);
  if (!(await lifecycle.stillOwns(ticket))) return 'abandoned';
  if (!journalRetainable(outcome)) clearPendingWriteRef(ticket.access.uid, 'group', ref.targetId, latestAuditId(ref));
  return outcome;
}

/** Explain a settled journal outcome to the member. */
function journalNote(outcome: CommitOutcome): string {
  switch (outcome.kind) {
    case 'committed':
      return 'Your previous save of this group was confirmed.';
    case 'committed-then-changed':
      return 'Your previous save was applied, and the group has changed since.';
    case 'not-committed':
      return 'Your previous save did not reach the server; re-enter those changes to save them.';
    case 'conflict':
      return 'Your previous save was not applied because another change was saved first.';
    case 'unknown':
      return journalRetainable(outcome)
        ? 'Whether your previous save was applied could not be confirmed yet. It will be checked again; review the record before saving.'
        : 'Whether your previous save was applied cannot be confirmed with your access. Review the record before saving again.';
  }
}

/** Explain a persisted write attempt against the freshly loaded record. Returns a status note. */
async function settleStoredWrite(ticket: OperationTicket, record: GroupDoc | null, groupId: string): Promise<string | null | 'abandoned'> {
  const ref = readPendingWriteRef(ticket.access.uid, 'group', groupId);
  if (!ref) return null;
  const outcome = await settleJournal(ticket, ref, async () => targetRevisionOf(record));
  return outcome === 'abandoned' ? outcome : journalNote(outcome);
}

/**
 * Before a save journals a new base, settle any journal left from another base (or another create
 * target). A newer save must never silently overwrite an unresolved earlier operation: while its
 * proof is still retryable the save is refused.
 */
async function disposePriorJournals(
  ticket: OperationTicket,
  groupId: string,
  baseVersion: number | null,
  creatingFromNew: boolean,
): Promise<'ready' | 'blocked' | 'abandoned'> {
  const uid = ticket.access.uid;
  const targets = new Set<string>([groupId]);
  const pendingCreate = creatingFromNew ? readPendingCreate(uid) : null;
  if (pendingCreate) targets.add(pendingCreate);
  for (const targetId of targets) {
    const ref = readPendingWriteRef(uid, 'group', targetId);
    if (!ref || (targetId === groupId && ref.baseVersion === baseVersion)) continue;
    const outcome = await settleJournal(ticket, ref, () => readGroupRevision(targetId));
    if (outcome === 'abandoned') return outcome;
    if (journalRetainable(outcome)) return 'blocked';
  }
  if (pendingCreate && pendingCreate !== groupId && !readPendingWriteRef(uid, 'group', pendingCreate)) {
    clearPendingCreate(uid, pendingCreate);
  }
  return 'ready';
}

/**
 * Leave `?new=1` for the authoritative edit URL of a create this account proved it committed. The
 * URL change retires the current ticket's target, so callers run it after their owned effects.
 */
function adoptCreatedGroup(uid: string, groupId: string): void {
  clearPendingCreate(uid, groupId);
  detachCreatePendingRef(uid, groupId);
  if (pageTargetKey() === 'new') {
    window.history.replaceState({}, '', `/admin/organization/group/?id=${encodeURIComponent(groupId)}`);
  }
}

/** The create pointer lives exactly as long as its journal. */
function settleCreatePointer(uid: string, groupId: string): void {
  if (!readPendingWriteRef(uid, 'group', groupId)) clearPendingCreate(uid, groupId);
}

function provesOwnCommit(
  outcome: CommitOutcome,
): outcome is Extract<CommitOutcome, { kind: 'committed' | 'committed-then-changed' }> {
  return outcome.kind === 'committed' || outcome.kind === 'committed-then-changed';
}

type PendingCreateRecovery =
  | { kind: 'none'; note: string | null }
  | { kind: 'keep'; groupId: string; note: string }
  | { kind: 'adopt'; groupId: string; note: string };

/**
 * On `?new=1`, settle this account's pending create before showing an empty draft. Only a commit
 * proven by this account's reserved audit id adopts the group; a group that merely exists (another
 * editor's create) never does. Retryable proof keeps the pointer and its journal.
 */
async function recoverPendingCreate(ticket: OperationTicket): Promise<PendingCreateRecovery | 'abandoned'> {
  const uid = ticket.access.uid;
  const groupId = readPendingCreate(uid);
  if (!groupId) return { kind: 'none', note: null };
  const ref = readPendingWriteRef(uid, 'group', groupId);
  if (!ref) {
    clearPendingCreate(uid, groupId);
    return { kind: 'none', note: null };
  }
  const outcome = await settleJournal(ticket, ref, () => readGroupRevision(groupId));
  if (outcome === 'abandoned') return outcome;
  if (provesOwnCommit(outcome)) return { kind: 'adopt', groupId, note: journalNote(outcome) };
  if (journalRetainable(outcome)) return { kind: 'keep', groupId, note: journalNote(outcome) };
  clearPendingCreate(uid, groupId);
  return { kind: 'none', note: journalNote(outcome) };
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

function fillForm(record: GroupDoc | null, standingId: string | null): void {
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
  panel.pendingId = '';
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
  panel.hideUnverified();
  const evidenceNote = document.querySelector('[data-org-current-evidence]');
  if (evidenceNote) {
    evidenceNote.textContent = record?.evidenceId
      ? `Current evidence id: ${record.evidenceId}`
      : 'No evidence linked yet.';
  }

  loaded = record;
  lifecycle.forgetSaveOperation();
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
  const evidenceFields = panel.read();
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

type BuiltGroup = ReturnType<typeof buildInput>;

interface GroupDraft {
  built: BuiltGroup;
  base: GroupDoc | null;
  accountUid: string;
  creatingLocal: boolean;
  /** Null when no evidence is drafted, or when a drafted locator has no reserved id yet. */
  pendingEvidenceId: string | null;
  existingPending: OpaquePendingEvidenceRef | null;
  evidenceRecord: GroupEvidenceIntent | null;
  intent: ReviewIntent;
  reasonCode: AuditReasonCode;
}

type GroupEvidenceIntent = EvidenceIntent['record'] & {
  groupId: string;
  targetType: 'group';
  kind: EvidenceKind;
};

/**
 * Resolve the normalized persistence intent of the current draft. The save path reserves an evidence
 * id for a new locator; background matching never reserves, so an unreserved locator matches no
 * earlier operation. Both paths use this one composition so they cannot disagree.
 */
function composeGroupDraft(
  built: BuiltGroup,
  access: OrganizationAccessSnapshot,
  base: GroupDoc | null,
  reserve: boolean,
): GroupDraft {
  const creatingLocal = mode === 'local-create';
  const pendingEvidenceId = built.evidenceDraft
    ? panel.pendingId || (reserve ? reserveEvidenceId() : null)
    : null;
  const existingPending = pendingEvidenceId
    ? matchingGroupPendingRef(access.uid, built.groupId, pendingEvidenceId, creatingLocal)
    : null;
  if (pendingEvidenceId) built.input.evidenceId = pendingEvidenceId;
  const evidenceRecord: GroupEvidenceIntent | null =
    built.evidenceDraft && pendingEvidenceId
      ? {
          groupId: built.groupId,
          targetType: 'group',
          targetId: built.groupId,
          kind: built.evidenceDraft.kind,
          locator: built.evidenceDraft.locator,
          observedDate: built.evidenceDraft.observedDate,
          reviewBy: built.input.reviewBy,
          supersedesEvidenceId: safeEvidencePredecessor(
            pendingEvidenceId,
            evidencePredecessorId(existingPending, base?.evidenceId ?? null),
          ),
        }
      : null;
  return {
    built,
    base,
    accountUid: access.uid,
    creatingLocal,
    pendingEvidenceId,
    existingPending,
    evidenceRecord,
    intent: access.role === 'administrator' ? built.intent : {},
    reasonCode: base ? (built.evidenceDraft ? 'correction' : 'routine-review') : 'initial-record',
  };
}

/** The operation identity input; null when a drafted locator has no reserved evidence id. */
function groupSaveIntent(draft: GroupDraft, uid: string): SaveIntent | null {
  if (uid !== draft.accountUid) return null;
  if (draft.built.evidenceDraft && !draft.evidenceRecord) return null;
  return {
    accountUid: draft.accountUid,
    target: groupTarget(draft.built.groupId),
    baseVersion: draft.base?.version ?? null,
    baseAuditId: draft.base?.lastAuditId ?? null,
    payload: { ...draft.built.input },
    reasonCode: draft.reasonCode,
    review: { ...draft.intent },
    evidence:
      draft.evidenceRecord && draft.pendingEvidenceId
        ? { id: draft.pendingEvidenceId, record: { ...draft.evidenceRecord } }
        : null,
  };
}

/** The current draft's intent, without reserving anything. */
function currentGroupIntent(access: OrganizationAccessSnapshot): SaveIntent | null {
  if (!formReady) return null;
  const built = buildInput();
  if (!built.groupId) return null;
  return groupSaveIntent(composeGroupDraft(built, access, loaded, false), access.uid);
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

function showDenied(reason: string): void {
  const denied = el<HTMLElement>('organization-group-denied');
  denied.hidden = false;
  denied.querySelector('[data-organization-group-denied-reason]')!.textContent = reason;
}

function revealForm(message: string, tone: OrganizationStatusTone = 'info'): void {
  el<HTMLFormElement>('organization-group-form').hidden = false;
  formReady = true;
  lifecycle.claimDraft();
  setStatus(message, tone);
}

/** One-shot status carried from an adopted create into the edit load that follows it. */
let carriedLoadNote: string | null = null;

/** Run one load under its own ticket. A newer load, a save or access loss retires it. */
async function runLoad(state: OrganizationRuntimeState, access: OrganizationAccessSnapshot): Promise<void> {
  const ticket = lifecycle.begin('load', access);
  if (!ticket) return;
  formReady = false;
  lifecycle.transition('load-start', ticket);
  let next: 'reload' | void = undefined;
  try {
    next = await loadGroup(state, ticket);
  } catch (loadError) {
    if (lifecycle.owns(ticket)) {
      // A failed read is not access loss: hide private data but keep opaque recovery references.
      clearPrivateGroupDom();
      setStatus(humanizeError(loadError), 'error');
    }
  } finally {
    lifecycle.end(ticket);
  }
  if (next === 'reload' && runtime && accessSnapshotMatches(access)) await runLoad(runtime, access);
}

async function loadGroup(state: OrganizationRuntimeState, ticket: OperationTicket): Promise<'reload' | void> {
  const carried = carriedLoadNote;
  carriedLoadNote = null;
  const search = params();
  const creating = search.get('new') === '1';
  const groupId = search.get('id')?.trim() || '';
  const form = el<HTMLFormElement>('organization-group-form');

  form.hidden = true;
  el<HTMLElement>('organization-group-denied').hidden = true;
  loaded = null;

  if (!(await lifecycle.stillOwns(ticket))) return;
  purgeLegacyPendingEvidenceStorage();

  if (!groupId && !creating) {
    showDenied('Choose a group from the list, or create a local group.');
    return;
  }
  if (creating && state.role !== 'administrator') {
    showDenied('Only administrators may create local groups.');
    return;
  }
  if (groupId && !actorCan(state, 'read-group-config', groupId) && state.role !== 'administrator') {
    showDenied('This account has no grant for that group.');
    return;
  }

  if (creating) {
    const pending: PendingCreateRecovery | 'abandoned' = state.persistenceAvailable
      ? await recoverPendingCreate(ticket)
      : { kind: 'none', note: null };
    if (pending === 'abandoned' || !lifecycle.owns(ticket)) return;
    if (pending.kind === 'adopt') {
      adoptCreatedGroup(state.uid, pending.groupId);
      carriedLoadNote = pending.note;
      return 'reload';
    }
    fillForm(null, null);
    applyCapabilityChrome(state, null);
    lifecycle.transition('loaded', ticket);
    const createRef = readCreatePendingRef(state.uid);
    const restorable =
      createRef?.targetType === 'group' && createRef.targetId && state.persistenceAvailable ? createRef : null;
    const draftId = pending.kind === 'keep' ? pending.groupId : (restorable?.targetId ?? null);
    if (draftId) {
      el<HTMLInputElement>('org-group-id-input').value = draftId;
      el<HTMLInputElement>('org-group-id').value = draftId;
    }
    if (restorable && restorable.targetId === draftId) {
      if ((await restoreGroupEvidence(ticket, restorable)) === 'abandoned') return;
    } else {
      panel.sync(lifecycle.state);
    }
    if (!lifecycle.owns(ticket)) return;
    if (draftId) applyCapabilityChrome(state, draftId);
    revealForm(pending.note ? `New local group draft. ${pending.note}` : 'New local group draft.', pending.note ? 'warning' : 'info');
    return;
  }

  if (!state.persistenceAvailable) {
    if (groupId && isStandingGroupId(groupId)) {
      fillForm(null, groupId);
      applyCapabilityChrome(state, groupId);
      lifecycle.transition('loaded', ticket);
      panel.sync(lifecycle.state);
      revealForm('Standing definition only — organization persistence is off in this build.', 'warning');
      return;
    }
    showDenied('Organization persistence is not enabled in this build.');
    return;
  }

  const { organizationClientDb, getOrganizationGroupFromServer } = await import('../lib/firebase/organization');
  const record = await getOrganizationGroupFromServer(organizationClientDb(), groupId);
  if (!(await lifecycle.stillOwns(ticket))) return;

  if (state.role !== 'administrator' && !record) {
    showDenied('That group is unavailable for this account.');
    return;
  }
  if (!record && !isStandingGroupId(groupId)) {
    showDenied('Group not found.');
    return;
  }
  fillForm(record, isStandingGroupId(groupId) ? groupId : null);
  applyCapabilityChrome(state, groupId);
  lifecycle.transition('loaded', ticket);

  const settled = await settleStoredWrite(ticket, record, groupId);
  if (settled === 'abandoned') return;
  const note = settled ?? carried;
  const stored = readGroupPendingRef(state.uid, groupId);
  if (stored && stored.targetType === 'group' && stored.targetId === groupId) {
    if ((await restoreGroupEvidence(ticket, stored)) === 'abandoned') return;
  } else {
    if (stored) clearGroupPendingRef(state.uid, groupId, stored.pendingId);
    panel.sync(lifecycle.state);
  }
  if (!lifecycle.owns(ticket)) return;
  const heading = record
    ? `Editing ${record.name ?? groupId}.`
    : 'No local configuration — ready to create standing overlay.';
  revealForm(note ? `${heading} ${note}` : heading, note ? 'warning' : 'info');
}

function blockedSaveMessage(): string {
  if (lifecycle.state === 'conflict') return STALE_MESSAGE;
  if (lifecycle.state === 'recovery-unverified') return RECOVERY_BLOCKED;
  return 'Another operation is still running. Wait for it to finish, then save again.';
}

async function saveGroup(ticket: OperationTicket): Promise<void> {
  if (!runtime) return;
  const access = ticket.access;
  const expectedLoaded = loaded;
  const uid = access.uid;
  if (!lifecycle.saveAllowed) {
    const message = blockedSaveMessage();
    notify(message, 'error');
    setStatus(message, 'error');
    return;
  }
  const blocked = writeBlockedReason(runtime);
  if (blocked) {
    notify(blocked, 'error');
    setStatus(blocked, 'error');
    return;
  }

  const evidenceFields = panel.read();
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

  const draft = composeGroupDraft(built, access, expectedLoaded, true);
  const { creatingLocal, pendingEvidenceId, existingPending, evidenceRecord, intent } = draft;

  if (evidenceRecord) {
    const evidenceIssues = evidenceProblems(evidenceRecord as Parameters<typeof evidenceProblems>[0]);
    if (evidenceIssues.length) {
      formUi?.showFailure(new Error(evidenceIssues.join(' ')));
      notify(evidenceIssues[0] ?? 'Evidence validation failed.', 'error');
      return;
    }
    if (
      built.input.verificationStatus === 'verified' &&
      !evidenceSupports(evidenceRecord, {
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
      setStatus(message, 'error');
      return;
    }
  }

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

  const [adapter, saving] = await Promise.all([
    import('../lib/firebase/organization'),
    import('../lib/firebase/organization-save'),
  ]);
  if (!(await lifecycle.stillOwns(ticket)) || loaded !== expectedLoaded) {
    if (runtime) {
      const message = 'Your organization access changed. The save was cancelled; reload and try again.';
      notify(message, 'error');
      setStatus(message, 'error');
    }
    return;
  }

  const creatingFromNew = pageTargetKey() === 'new';
  const prior = await disposePriorJournals(ticket, built.groupId, expectedLoaded?.version ?? null, creatingFromNew);
  if (prior === 'abandoned' || !lifecycle.owns(ticket)) return;
  if (prior === 'blocked') {
    const message = PRIOR_UNRESOLVED;
    notify(message, 'error');
    setStatus(message, 'warning');
    return;
  }

  const saveIntent = groupSaveIntent(draft, uid);
  const operation = saveIntent ? lifecycle.resolveSaveOperation(ticket, saveIntent) : null;
  if (!operation) return;
  const storedJournal = readPendingWriteRef(uid, 'group', built.groupId);
  const attempt: WriteAttempt = {
    target: operation.target,
    baseVersion: operation.baseVersion,
    baseAuditId: expectedLoaded?.lastAuditId ?? null,
    auditIds: mergeAttemptAuditIds(storedJournal, operation.baseVersion, operation.auditId),
  };
  // The journal an authoritative result may clear: this attempt's once written, else the stored one
  // its admission reconciled.
  let journalLatest = storedJournal?.baseVersion === operation.baseVersion ? latestAuditId(storedJournal) : null;
  lifecycle.transition('save-start', ticket);

  // Persist only the opaque reservation before writing; locator text never enters storage.
  if (pendingEvidenceId) {
    panel.pendingId = pendingEvidenceId;
    if (!existingPending || existingPending.pendingId === pendingEvidenceId) {
      rememberEvidenceRef(uid, built.groupId, pendingEvidenceId, evidenceRecord?.supersedesEvidenceId ?? null, false, creatingLocal);
    }
    panel.sync(lifecycle.state);
  }
  lifecycle.claimDraft(operation.auditId);

  const writeDb = adapter.organizationDb();
  const readDb = adapter.organizationClientDb();
  const actor = { uid };
  const result = await saving.executeTrackedSave({
    actor,
    writeDb,
    readDb,
    attempt,
    evidence: evidenceRecord && pendingEvidenceId ? { id: pendingEvidenceId, record: evidenceRecord } : null,
    write: (reservedAuditId) =>
      expectedLoaded
        ? adapter.updateGroup(
            writeDb,
            actor,
            built.groupId,
            expectedLoaded.version,
            built.input,
            draft.reasonCode,
            intent,
            { auditId: reservedAuditId },
          )
        : adapter.createGroup(writeDb, actor, built.input, draft.reasonCode, { auditId: reservedAuditId }),
    readTarget: () => readGroupRevision(built.groupId),
    readAudit: access.role === 'administrator' ? saving.adminAuditReader(readDb) : undefined,
    owns: () => lifecycle.stillOwns(ticket),
    confirmAccess: () => confirmEvidenceAccess(ticket, built.groupId),
    journal: {
      evidenceAppended: () => {
        if (pendingEvidenceId) {
          rememberEvidenceRef(uid, built.groupId, pendingEvidenceId, evidenceRecord?.supersedesEvidenceId ?? null, true, creatingLocal);
        }
      },
      targetWriteStarting: (auditIds) => {
        writePendingWriteRef(uid, {
          version: 1,
          targetType: 'group',
          targetId: built.groupId,
          groupId: built.groupId,
          baseVersion: attempt.baseVersion,
          baseAuditId: attempt.baseAuditId,
          auditIds: [...auditIds],
        });
        journalLatest = operation.auditId;
        if (creatingFromNew) writePendingCreate(uid, built.groupId);
      },
    },
    faults: organizationSaveFaults(),
  });
  if (result.kind === 'abandoned' || !lifecycle.owns(ticket)) return;

  // The save lock keeps the form read-only, but replacing the draft still requires that it is
  // exactly what this operation claimed.
  const draftOwned = lifecycle.ownsDraft(operation.auditId);
  const settledResult: typeof result =
    result.kind === 'committed' && !draftOwned ? { kind: 'committed-draft-changed', auditId: result.auditId } : result;
  const view = presentSaveResult(settledResult, NOUNS);
  lifecycle.transition(view.event, ticket);
  if (view.clearWriteRef && journalLatest) clearPendingWriteRef(uid, 'group', built.groupId, journalLatest);
  if (view.clearEvidenceRef && pendingEvidenceId) {
    clearGroupPendingRef(uid, built.groupId, pendingEvidenceId);
    if (draftOwned && panel.pendingId === pendingEvidenceId) panel.pendingId = '';
  }
  if (creatingFromNew) settleCreatePointer(uid, built.groupId);
  const ownCreate =
    creatingFromNew &&
    (settledResult.kind === 'committed' ||
      settledResult.kind === 'committed-draft-changed' ||
      settledResult.kind === 'committed-then-changed' ||
      settledResult.kind === 'committed-earlier');
  if (result.kind === 'evidence-rejected') {
    // Keep the original attempt: restore its authoritative payload instead of the edited fields.
    const stored = matchingGroupPendingRef(uid, built.groupId, pendingEvidenceId ?? '', creatingLocal);
    if (stored && (await restoreGroupEvidence(ticket, stored)) === 'abandoned') return;
    if (!lifecycle.owns(ticket)) return;
    const message = `${humanizeError(result.error)} Use “Start a new superseding locator” for a changed payload, or “Retry identical evidence attempt” if the locator is unchanged.`;
    formUi?.showFailure(result.error);
    notify(message, 'error');
    setStatus(message, 'error');
    panel.sync(lifecycle.state);
    return;
  }
  const message = saveResultMessage(result, view.message);
  if (result.kind === 'rejected' || result.kind === 'rejected-unresolved') formUi?.showFailure(result.error);
  notify(message, view.tone === 'success' ? 'success' : 'error');
  setStatus(message, view.tone === 'success' ? 'info' : view.tone);
  panel.sync(lifecycle.state);
  if (!view.reload) {
    // This account's create is proven but the draft is kept: point Reload at the created group.
    if (ownCreate) adoptCreatedGroup(uid, built.groupId);
    return;
  }

  el<HTMLInputElement>('org-group-reverify').checked = false;
  el<HTMLInputElement>('org-group-reapprove').checked = false;
  lifecycle.end(ticket);
  if (ownCreate) adoptCreatedGroup(uid, built.groupId);
  else if (!params().get('id')) {
    window.history.replaceState({}, '', `/admin/organization/group/?id=${encodeURIComponent(built.groupId)}`);
  }
  if (runtime && accessSnapshotMatches(access)) await runLoad(runtime, access);
}

/** Same-access refresh: settle an unknown outcome or an unverified recovery without touching newer work. */
async function reconcileInBackground(state: OrganizationRuntimeState): Promise<void> {
  if (!formReady || !state.persistenceAvailable) return;
  const groupId = currentGroupTargetId();
  if (!groupId) return;
  const unverified = lifecycle.state === 'recovery-unverified';
  const ref = unverified ? null : readPendingWriteRef(state.uid, 'group', groupId);
  if (!unverified && !ref) return;
  const ticket = lifecycle.begin('reconcile', snapshotAccess(state));
  if (!ticket) return;
  try {
    if (unverified) {
      const stored = panel.pendingId
        ? matchingGroupPendingRef(state.uid, groupId, panel.pendingId, mode === 'local-create')
        : null;
      if (stored) await restoreGroupEvidence(ticket, stored);
      return;
    }
    const operation = lifecycle.currentSaveOperation;
    if (operation && ref!.auditIds.includes(operation.auditId)) {
      const outcome = await reconcileGroupWrite(ref!, () => readGroupRevision(groupId), true);
      if (!(await lifecycle.stillOwns(ticket))) return;
      await applyBackgroundOutcome(ticket, outcome, ref!, groupId);
      return;
    }
    await settleDetachedJournal(ticket, ref!, groupId);
  } finally {
    lifecycle.end(ticket);
  }
}

/**
 * A journal no in-memory operation owns (left by a reload, an earlier base, or a newer operation that
 * admission refused). It never confirms the current draft: this account's proven create leaves
 * `?new=1` and reloads only while the draft is untouched since the system loaded it or belongs to
 * exactly the committed operation; otherwise the draft is kept and marked stale.
 */
async function settleDetachedJournal(ticket: OperationTicket, ref: PendingWriteRef, groupId: string): Promise<void> {
  const outcome = await settleJournal(ticket, ref, () => readGroupRevision(groupId), true);
  if (outcome === 'abandoned') return;
  if (outcome.kind === 'unknown' && !outcome.superseded) return;
  const uid = ticket.access.uid;
  const creating = pageTargetKey() === 'new';
  if (creating && provesOwnCommit(outcome)) {
    const owned = lifecycle.draftReplaceableBy(outcome.auditId);
    setStatus(journalNote(outcome), 'warning');
    if (!owned) {
      lifecycle.transition('conflict', ticket);
      setStatus(
        'Your earlier group save was applied, but newer edits in this form were not. They are kept here; reload to review the saved version before saving them.',
        'warning',
      );
      panel.sync(lifecycle.state);
    }
    lifecycle.end(ticket);
    carriedLoadNote = owned ? journalNote(outcome) : null;
    adoptCreatedGroup(uid, groupId);
    if (owned && runtime) await runLoad(runtime, ticket.access);
    return;
  }
  if (creating) settleCreatePointer(uid, groupId);
  setStatus(journalNote(outcome), 'warning');
  // `?new=1` keeps its own adoption rules above; a standing overlay create (`?id=`) is covered here.
  if (!creating && detachedLeftDraftStale(outcome, ref, loaded?.version ?? null)) {
    lifecycle.transition('conflict', ticket);
    setStatus(`${journalNote(outcome)} Your current edits were not saved and are kept here; reload to review the saved version before saving them.`, 'warning');
    panel.sync(lifecycle.state);
  }
}

/**
 * Settle the reconciled journal against the exact operation the current draft describes. Only that
 * operation's journal and evidence reference are cleared; an earlier operation's commit is reported
 * as earlier, never as this draft's success, and newer drafts keep their references. Replacing the
 * draft additionally requires that the live draft is still owned by that operation.
 */
async function applyBackgroundOutcome(
  ticket: OperationTicket,
  outcome: CommitOutcome,
  ref: PendingWriteRef,
  groupId: string,
): Promise<void> {
  const uid = ticket.access.uid;
  const operation = lifecycle.currentSaveOperation;
  const decision = settleBackgroundOutcome(outcome, {
    operation,
    draftMatches: (auditId) => lifecycle.isCurrentOperation(auditId, currentGroupIntent(ticket.access)),
    draftOwned: lifecycle.ownsDraft(operation?.auditId ?? null),
  });
  if (decision.kind === 'retry') return;
  if (decision.kind !== 'report' || decision.clearJournal) clearPendingWriteRef(uid, 'group', groupId, latestAuditId(ref));
  const creating = pageTargetKey() === 'new';
  const ownCreate = creating && provesOwnCommit(outcome);
  if (creating && !ownCreate) settleCreatePointer(uid, groupId);
  if (decision.kind === 'current-committed') {
    const view = presentSaveResult({ kind: 'committed', auditId: decision.auditId }, NOUNS);
    lifecycle.transition(view.event, ticket);
    if (decision.evidenceId) {
      clearGroupPendingRef(uid, groupId, decision.evidenceId);
      if (panel.pendingId === decision.evidenceId) panel.pendingId = '';
    }
    notify(NOUNS.saved, 'success');
    setStatus(NOUNS.saved);
    lifecycle.end(ticket);
    if (ownCreate) adoptCreatedGroup(uid, groupId);
    if (runtime) await runLoad(runtime, ticket.access);
    return;
  }
  if (decision.kind === 'not-committed') {
    if (lifecycle.state !== 'outcome-unknown') return;
    lifecycle.transition('recovered', ticket);
    setStatus('The earlier save did not reach the server. Your draft is kept; save again to retry.', 'warning');
    return;
  }
  const view = presentSaveResult(decision.result, NOUNS);
  lifecycle.transition(view.event, ticket);
  // Only the committed operation's own reference is cleared; the panel (a newer draft) is left alone.
  if (view.clearEvidenceRef && decision.evidenceId) clearGroupPendingRef(uid, groupId, decision.evidenceId);
  setStatus(view.message ?? STALE_MESSAGE, view.tone === 'success' ? 'info' : view.tone);
  panel.sync(lifecycle.state);
  if (ownCreate) {
    lifecycle.end(ticket);
    adoptCreatedGroup(uid, groupId);
  }
}

async function retryEvidenceRecovery(): Promise<void> {
  if (!runtime || opLock.isBusy) return;
  const groupId = currentGroupTargetId();
  const stored = panel.pendingId
    ? matchingGroupPendingRef(runtime.uid, groupId, panel.pendingId, mode === 'local-create')
    : null;
  if (!stored) return;
  const ticket = lifecycle.begin('restore', snapshotAccess(runtime));
  if (!ticket) return;
  try {
    setStatus('Checking the reserved evidence attempt…');
    const outcome = await restoreGroupEvidence(ticket, stored);
    if (outcome === 'abandoned' || !lifecycle.owns(ticket)) return;
    setStatus(
      outcome === 'unverified'
        ? 'The reserved evidence attempt still could not be confirmed. Nothing was discarded; try again shortly.'
        : 'The reserved evidence attempt was checked against the server.',
      outcome === 'unverified' ? 'warning' : 'info',
    );
  } finally {
    lifecycle.end(ticket);
  }
}

async function startSupersede(): Promise<void> {
  if (opLock.isBusy || !runtime) return;
  const groupId = currentGroupTargetId();
  const previousPending = panel.pendingId || loaded?.evidenceId || null;
  if (!previousPending) {
    notify('There is no confirmed evidence attempt to supersede.', 'error');
    return;
  }
  if (!canReadGroupEvidence(runtime, groupId)) {
    notify('Current access cannot read evidence, so a superseding locator cannot start.', 'error');
    return;
  }
  const ticket = lifecycle.begin('supersede', snapshotAccess(runtime));
  if (!ticket) return;
  try {
    const [{ readEvidenceAttemptConfirmed }, { organizationClientDb }] = await Promise.all([
      import('../lib/firebase/organization-save'),
      import('../lib/firebase/organization'),
    ]);
    const read = await readEvidenceAttemptConfirmed(
      organizationClientDb(),
      previousPending,
      groupTarget(groupId),
      { owns: () => lifecycle.stillOwns(ticket), confirmAccess: () => confirmEvidenceAccess(ticket, groupId) },
      organizationSaveFaults(),
    );
    if (read.kind === 'abandoned' || !lifecycle.owns(ticket)) return;
    if (read.kind !== 'found') {
      notify(
        read.kind === 'retryable'
          ? 'The previous evidence could not be read. Nothing changed; try again once the connection recovers.'
          : 'Only a confirmed existing evidence locator can be superseded.',
        'error',
      );
      return;
    }
    const pending = reserveEvidenceId();
    lifecycle.noteDraftEdit();
    panel.clearDraft();
    panel.pendingId = pending;
    writeGroupPendingRef(
      ticket.access.uid,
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
    lifecycle.transition('cleared', ticket);
    panel.sync(lifecycle.state);
    setStatus('Enter a new locator that supersedes the previous attempt, then save.');
  } finally {
    lifecycle.end(ticket);
  }
}

export function initOrganizationGroupDetailPage(): void {
  if (!document.querySelector('[data-organization-surface="group-detail"]')) return;
  installOrganizationEvidenceDelayHook();
  const form = el<HTMLFormElement>('organization-group-form');
  lifecycleAttributes(form)(lifecycle.state, lifecycle.operation, lifecycle.currentSaveOperation?.auditId ?? null);

  formUi = new FormController({
    form,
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
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (opLock.isBusy) return;
    void saveAction.run(async () => {
      if (!runtime) return;
      const ticket = lifecycle.begin('save', snapshotAccess(runtime));
      if (!ticket) return;
      try {
        await saveGroup(ticket);
      } catch (error) {
        if (!lifecycle.owns(ticket)) return;
        // An unexpected failure after the save started may have reached the server.
        if (lifecycle.state === 'saving') lifecycle.transition('unknown', ticket);
        formUi?.showFailure(error);
        notify(humanizeError(error), 'error');
        setStatus(humanizeError(error), 'error');
        panel.sync(lifecycle.state);
      } finally {
        lifecycle.end(ticket);
      }
    });
  });
  // Any edit retires background reconciliation or a pending supersede read (never a save) and the
  // draft claim, so no background outcome may replace or clear the member's newer work.
  form.addEventListener('input', () => {
    lifecycle.noteDraftEdit();
    lifecycle.preempt();
  });
  form.addEventListener('change', () => lifecycle.noteDraftEdit());

  el('org-group-evidence-retry').addEventListener('click', () => {
    if (opLock.isBusy) return;
    if (lifecycle.state === 'recovery-unverified') {
      void retryEvidenceRecovery();
      return;
    }
    form.requestSubmit();
  });
  el('org-group-evidence-supersede').addEventListener('click', () => {
    void startSupersede();
  });
  el('org-group-evidence-clear-pending').addEventListener('click', () => {
    if (opLock.isBusy || !lifecycle.preempt()) return;
    const groupId = currentGroupTargetId();
    const pendingId = panel.pendingId;
    lifecycle.noteDraftEdit();
    panel.clearDraft();
    el<HTMLInputElement>('org-group-evidence-id').value = loaded?.evidenceId ?? '';
    if (runtime && groupId && pendingId) clearGroupPendingRef(runtime.uid, groupId, pendingId);
    lifecycle.transition('cleared');
    panel.sync(lifecycle.state);
    setStatus('Cleared the pending evidence attempt. Save without a new locator, or enter a fresh complete draft.');
  });

  el('org-group-reload').addEventListener('click', () => {
    if (opLock.isBusy) return;
    if (formUi?.isDirty() && !window.confirm('Reload and discard unsaved edits?')) return;
    if (!runtime || !lifecycle.preempt()) return;
    const access = snapshotAccess(runtime);
    refreshQueue.schedule(async () => {
      if (!runtime || runtime.accessKey !== access.accessKey || !accessSnapshotMatches(access)) return;
      await runLoad(runtime, access);
    });
  });

  const coordinators = createCoordinatorAccessSection();
  const finders = createCoordinatorAccessSection(findVolunteersAccessCopy);
  const attendanceRecorders = createCoordinatorAccessSection(attendanceAccessCopy);
  subscribeOrganizationPage((state, meta) => {
    coordinators.handle(state, meta);
    finders.handle(state, meta);
    attendanceRecorders.handle(state, meta);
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
      setStatus(meta?.error || 'Waiting for administrative access…', meta?.error ? 'error' : 'info');
      banner.hidden = true;
      return;
    }

    const sameAccess =
      Boolean(meta?.sameAccess) && runtime !== null && runtime.uid === state.uid && runtime.accessKey === state.accessKey;
    if (sameAccess && (formReady || lifecycle.operation !== null)) {
      // A routine refresh keeps drafts, reservations and any running operation.
      runtime = state;
      banner.hidden = false;
      banner.textContent = controlBannerText(state);
      form.hidden = !formReady;
      if (formReady) applyCapabilityChrome(state, currentGroupTargetId() || null);
      if (opLock.isBusy) {
        applySaveLockChrome(true);
        return;
      }
      if (formReady) {
        setOrganizationStatus(el('organization-admin-status'), lastStatus.message, lastStatus.tone);
        void reconcileInBackground(state);
      }
      return;
    }

    const accessChanged = runtime !== null && (runtime.uid !== state.uid || runtime.accessKey !== state.accessKey);
    lifecycle.invalidate();
    if (accessChanged) {
      purgeAllPendingEvidenceStorage();
      clearPrivateGroupDom();
    }
    runtime = state;
    formReady = false;
    banner.hidden = false;
    banner.textContent = controlBannerText(state);
    form.hidden = true;
    const access = snapshotAccess(state);
    refreshQueue.schedule(async () => {
      if (!runtime || runtime.accessKey !== access.accessKey || !accessSnapshotMatches(access)) return;
      await runLoad(runtime, access);
    });
  });
}
