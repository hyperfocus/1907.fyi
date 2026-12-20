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
  AuditReasonCode,
  EvidenceKind,
  LodgeSettingsRecord,
  TrusteeConfiguration,
  VerificationStatus,
} from '../lib/organization/operations/types';
import { FormController } from '../lib/ui/form-controller';
import { createAsyncAction } from '../lib/ui/async-action';
import { OperationLock } from '../lib/ui/operation-lock';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import {
  clearPendingWriteRef,
  clearSettingsPendingRef,
  matchingSettingsPendingRef,
  organizationSaveFaults,
  purgeAllPendingEvidenceStorage,
  purgeLegacyPendingEvidenceStorage,
  installOrganizationEvidenceDelayHook,
  readPendingWriteRef,
  readSettingsPendingRef,
  writePendingWriteRef,
  writeSettingsPendingRef,
  type OpaquePendingEvidenceRef,
  type PendingWriteRef,
} from './admin-organization-evidence-recovery';
import {
  accessSnapshotMatches,
  clearDerivedOrganizationText,
  clearFormControls,
  controlBannerText,
  createLatestRefreshQueue,
  deliberateReviewIntent,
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

type SettingsDoc = LodgeSettingsRecord & { id: string };

const STALE_MESSAGE =
  'Trustee settings changed since you opened them. Your edits are preserved, but saving stays blocked until you reload.';

const NOUNS: SaveNouns = { subject: 'Trustee settings', saved: 'Trustee settings saved.', stale: STALE_MESSAGE };

const RECOVERY_BLOCKED =
  'The reserved settings evidence attempt has not been confirmed. Use “Retry identical evidence attempt” to check it again, or clear the pending attempt.';

const PRIOR_UNRESOLVED =
  'An earlier save from this session could not be confirmed yet, so this save was not sent. Your draft is kept; try again once the connection recovers.';

const TARGET: TrackedTarget = { targetType: 'settings', targetId: 'lodge', groupId: null };

const opLock = new OperationLock();
const refreshQueue = createLatestRefreshQueue();
let runtime: OrganizationRuntimeState | null = null;
let loaded: SettingsDoc | null = null;
let formUi: FormController | null = null;
let formReady = false;
let lastStatus: { message: string; tone: OrganizationStatusTone } = { message: '', tone: 'info' };

const panel = new EvidenceDraftPanel(
  {
    pending: 'org-settings-pending-evidence-id',
    kind: 'org-settings-evidence-kind',
    observed: 'org-settings-evidence-observed',
    locator: 'org-settings-evidence-locator',
    reviewBy: 'org-settings-review-by',
    box: 'org-settings-evidence-recovery',
    text: '[data-org-settings-evidence-recovery-text]',
  },
  'settings evidence',
);

const lifecycle = new FormLifecycle({
  lock: opLock,
  targetKey: () => 'lodge',
  runtime: () => runtime,
  accessMatches: accessSnapshotMatches,
  waitForSettled: waitForSettledOrganizationAccess,
  draftFingerprint: () =>
    JSON.stringify([snapshot(), panel.pendingId, el<HTMLInputElement>('org-settings-evidence-id').value]),
  onChange: (state, operation, attemptAuditId) => {
    const form = document.getElementById('organization-settings-form');
    if (form) lifecycleAttributes(form)(state, operation, attemptAuditId);
  },
});

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function setStatus(message: string, tone: OrganizationStatusTone = 'info'): void {
  lastStatus = { message, tone };
  setOrganizationStatus(el('organization-admin-status'), message, tone);
}

/** Visible-field dirty state only. Never an operation identity (see `operation-identity.ts`). */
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

function clearPrivateSettingsDom(): void {
  loaded = null;
  formReady = false;
  lifecycle.forgetSaveOperation();
  lifecycle.releaseDraft();
  clearFormControls(el<HTMLFormElement>('organization-settings-form'));
  clearDerivedOrganizationText();
  el<HTMLElement>('organization-settings-denied').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
  formUi?.clearErrors();
  formUi?.markClean();
}

/** Retire every operation and clear private DOM. Purge recovery only when a settled session is lost. */
function clearPrivateSettingsState(options: { purgeRecovery?: boolean } = {}): void {
  const purgeRecovery = options.purgeRecovery ?? Boolean(runtime);
  lifecycle.invalidate();
  clearPrivateSettingsDom();
  runtime = null;
  if (purgeRecovery) purgeAllPendingEvidenceStorage();
}

function hidePrivateSettingsForm(): void {
  el<HTMLFormElement>('organization-settings-form').hidden = true;
  el<HTMLElement>('organization-settings-denied').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
}

function canReadSettingsEvidence(state: OrganizationRuntimeState): boolean {
  return state.role === 'administrator';
}

async function readSettingsRevision(): Promise<TargetRevision | null> {
  const { organizationClientDb, getLodgeSettingsFromServer } = await import('../lib/firebase/organization');
  return targetRevisionOf(await getLodgeSettingsFromServer(organizationClientDb()));
}

async function confirmEvidenceAccess(ticket: OperationTicket): Promise<boolean> {
  requestOrganizationRevalidation();
  if (!(await lifecycle.stillOwns(ticket))) return false;
  return Boolean(runtime) && canReadSettingsEvidence(runtime!);
}

function rememberEvidenceRef(uid: string, pendingId: string, supersedesEvidenceId: string | null, committed: boolean): void {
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
}

function restoreSettingsEvidence(ticket: OperationTicket, stored: OpaquePendingEvidenceRef): Promise<RestoreOutcome> {
  const uid = ticket.access.uid;
  return restoreEvidenceAttempt({
    lifecycle,
    ticket,
    panel,
    pendingId: stored.pendingId,
    target: TARGET,
    canRead: () => Boolean(runtime) && canReadSettingsEvidence(runtime!),
    clearRef: () => clearSettingsPendingRef(uid, stored.pendingId),
    rememberRestored: (record) =>
      writeSettingsPendingRef(uid, { ...stored, supersedesEvidenceId: record.supersedesEvidenceId ?? null, committed: true }),
    readTarget: readSettingsRevision,
    confirmAccess: () => confirmEvidenceAccess(ticket),
  });
}

async function reconcileSettingsWrite(
  ref: PendingWriteRef,
  readTarget: () => Promise<TargetRevision | null>,
  background = false,
): Promise<CommitOutcome> {
  const [{ reconcileWriteAttempt, adminAuditReader }, { organizationClientDb }] = await Promise.all([
    import('../lib/firebase/organization-save'),
    import('../lib/firebase/organization'),
  ]);
  return reconcileWriteAttempt({
    attempt: {
      target: TARGET,
      baseVersion: ref.baseVersion,
      baseAuditId: ref.baseAuditId,
      auditIds: ref.auditIds,
    },
    actorUid: runtime?.uid ?? '',
    readTarget,
    readAudit: adminAuditReader(organizationClientDb()),
    faults: organizationSaveFaults({ background }),
  });
}

function latestAuditId(ref: PendingWriteRef): string {
  return ref.auditIds[ref.auditIds.length - 1] ?? '';
}

/** Same journal settlement as the group form: retryable proof keeps the journal, nothing touches the draft. */
async function settleJournal(
  ticket: OperationTicket,
  ref: PendingWriteRef,
  readTarget: () => Promise<TargetRevision | null>,
  background = false,
): Promise<CommitOutcome | 'abandoned'> {
  const outcome = await reconcileSettingsWrite(ref, readTarget, background);
  if (!(await lifecycle.stillOwns(ticket))) return 'abandoned';
  if (!journalRetainable(outcome)) clearPendingWriteRef(ticket.access.uid, 'settings', 'lodge', latestAuditId(ref));
  return outcome;
}

async function settleStoredWrite(ticket: OperationTicket, record: SettingsDoc | null): Promise<string | null | 'abandoned'> {
  const ref = readPendingWriteRef(ticket.access.uid, 'settings', 'lodge');
  if (!ref) return null;
  const outcome = await settleJournal(ticket, ref, async () => targetRevisionOf(record));
  if (outcome === 'abandoned') return outcome;
  return journalNote(outcome);
}

/** A newer save never silently overwrites an unresolved journal from another base. */
async function disposePriorJournal(ticket: OperationTicket, baseVersion: number | null): Promise<'ready' | 'blocked' | 'abandoned'> {
  const ref = readPendingWriteRef(ticket.access.uid, 'settings', 'lodge');
  if (!ref || ref.baseVersion === baseVersion) return 'ready';
  const outcome = await settleJournal(ticket, ref, readSettingsRevision);
  if (outcome === 'abandoned') return outcome;
  return journalRetainable(outcome) ? 'blocked' : 'ready';
}

function journalNote(outcome: CommitOutcome): string {
  switch (outcome.kind) {
    case 'committed':
      return 'Your previous save of these settings was confirmed.';
    case 'committed-then-changed':
      return 'Your previous save was applied, and the settings have changed since.';
    case 'not-committed':
      return 'Your previous save did not reach the server; re-enter those changes to save them.';
    case 'conflict':
      return 'Your previous save was not applied because another change was saved first.';
    case 'unknown':
      return journalRetainable(outcome)
        ? 'Whether your previous save was applied could not be confirmed yet. It will be checked again; review the settings before saving.'
        : 'Whether your previous save was applied cannot be confirmed with your access. Review the settings before saving again.';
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

function fillForm(record: SettingsDoc | null): void {
  loaded = record;
  el<HTMLInputElement>('org-settings-version').value = record ? String(record.version) : '';
  el<HTMLInputElement>('org-settings-evidence-id').value = record?.evidenceId ?? '';
  panel.pendingId = '';
  el<HTMLSelectElement>('org-settings-model').value = record?.trusteeModel ?? 'unknown';
  el<HTMLSelectElement>('org-settings-verification').value = record?.verificationStatus ?? 'unverified';
  el<HTMLInputElement>('org-settings-verified-date').value = record?.verifiedDate ?? '';
  el<HTMLInputElement>('org-settings-review-by').value = record?.reviewBy ?? '';
  el<HTMLInputElement>('org-settings-reverify').checked = false;
  panel.hideUnverified();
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
  lifecycle.forgetSaveOperation();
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

function revealForm(message: string, tone: OrganizationStatusTone = 'info'): void {
  el<HTMLFormElement>('organization-settings-form').hidden = false;
  formReady = true;
  lifecycle.claimDraft();
  setStatus(message, tone);
}

async function runLoad(state: OrganizationRuntimeState, access: OrganizationAccessSnapshot): Promise<void> {
  const ticket = lifecycle.begin('load', access);
  if (!ticket) return;
  formReady = false;
  lifecycle.transition('load-start', ticket);
  try {
    await loadSettings(state, ticket);
  } catch (loadError) {
    if (lifecycle.owns(ticket)) {
      // A failed read is not access loss: hide private data but keep opaque recovery references.
      clearPrivateSettingsDom();
      setStatus(humanizeError(loadError), 'error');
    }
  } finally {
    lifecycle.end(ticket);
  }
}

async function loadSettings(state: OrganizationRuntimeState, ticket: OperationTicket): Promise<void> {
  const form = el<HTMLFormElement>('organization-settings-form');
  form.hidden = true;
  el<HTMLElement>('organization-settings-denied').hidden = true;
  loaded = null;
  if (!(await lifecycle.stillOwns(ticket))) return;
  purgeLegacyPendingEvidenceStorage();

  if (state.role !== 'administrator') {
    el<HTMLElement>('organization-settings-denied').hidden = false;
    setStatus('Trustee settings are administrator-only.', 'error');
    return;
  }

  if (!state.persistenceAvailable) {
    fillForm(null);
    lifecycle.transition('loaded', ticket);
    panel.sync(lifecycle.state);
    setWritable(false);
    revealForm('Organization persistence is off in this build. Trustee settings remain unknown.', 'warning');
    return;
  }

  const { organizationClientDb, getLodgeSettingsFromServer } = await import('../lib/firebase/organization');
  const record = await getLodgeSettingsFromServer(organizationClientDb());
  if (!(await lifecycle.stillOwns(ticket))) return;
  fillForm(record);
  lifecycle.transition('loaded', ticket);

  const note = await settleStoredWrite(ticket, record);
  if (note === 'abandoned') return;
  const stored = readSettingsPendingRef(state.uid);
  if (stored && stored.targetType === 'settings') {
    if ((await restoreSettingsEvidence(ticket, stored)) === 'abandoned') return;
  } else {
    panel.sync(lifecycle.state);
  }
  if (!lifecycle.owns(ticket)) return;
  setWritable(!writeBlockedReason(state));
  const heading = record ? `Trustee model: ${record.trusteeModel}.` : 'Trustee model unknown — no lodge settings document.';
  revealForm(note ? `${heading} ${note}` : heading, note ? 'warning' : 'info');
}

type SettingsEvidenceIntent = EvidenceIntent['record'] & {
  groupId: null;
  targetType: 'settings';
  kind: EvidenceKind;
};

interface SettingsDraft {
  base: SettingsDoc | null;
  accountUid: string;
  trusteeModel: TrusteeConfiguration;
  verificationStatus: VerificationStatus;
  verifiedDate: string | null;
  reviewBy: string | null;
  evidenceDrafted: boolean;
  /** Null when no evidence is drafted, or when a drafted locator has no reserved id yet. */
  pendingEvidenceId: string | null;
  payload: {
    trusteeModel: TrusteeConfiguration;
    verificationStatus: VerificationStatus;
    verifiedDate: string | null;
    reviewBy: string | null;
    evidenceId: string | null;
  };
  intent: ReviewIntent;
  evidenceRecord: SettingsEvidenceIntent | null;
  reasonCode: AuditReasonCode;
}

/**
 * Resolve the normalized persistence intent of the current draft. The save path reserves an evidence
 * id for a new locator; background matching never reserves. Both paths share this composition.
 */
function composeSettingsDraft(access: OrganizationAccessSnapshot, base: SettingsDoc | null, reserve: boolean): SettingsDraft {
  const evidenceFields = panel.read();
  const trusteeModel = el<HTMLSelectElement>('org-settings-model').value as TrusteeConfiguration;
  const verificationStatus = el<HTMLSelectElement>('org-settings-verification').value as VerificationStatus;
  const verifiedDate = el<HTMLInputElement>('org-settings-verified-date').value || null;
  const reviewBy = el<HTMLInputElement>('org-settings-review-by').value || null;
  const pendingEvidenceId = evidenceFields.complete
    ? panel.pendingId || (reserve ? reserveEvidenceId() : null)
    : null;
  const existingPending = pendingEvidenceId ? matchingSettingsPendingRef(access.uid, pendingEvidenceId) : null;
  const evidenceId = pendingEvidenceId ?? (el<HTMLInputElement>('org-settings-evidence-id').value || null);
  const evidenceRecord: SettingsEvidenceIntent | null = pendingEvidenceId
    ? {
        groupId: null,
        targetType: 'settings',
        targetId: 'lodge',
        kind: evidenceFields.kind as EvidenceKind,
        locator: evidenceFields.locator,
        observedDate: evidenceFields.observedDate,
        reviewBy,
        supersedesEvidenceId: safeEvidencePredecessor(
          pendingEvidenceId,
          evidencePredecessorId(existingPending, base?.evidenceId ?? null),
        ),
      }
    : null;
  return {
    base,
    accountUid: access.uid,
    trusteeModel,
    verificationStatus,
    verifiedDate,
    reviewBy,
    evidenceDrafted: evidenceFields.complete,
    pendingEvidenceId,
    payload: {
      trusteeModel,
      verificationStatus,
      verifiedDate: verificationStatus === 'verified' ? verifiedDate : null,
      reviewBy,
      evidenceId,
    },
    intent: deliberateReviewIntent({
      nextVerification: verificationStatus,
      beforeVerification: base?.verificationStatus ?? null,
      reverify: el<HTMLInputElement>('org-settings-reverify').checked,
    }),
    evidenceRecord,
    reasonCode: 'trustee-configuration',
  };
}

/** The operation identity input; null when a drafted locator has no reserved evidence id. */
function settingsSaveIntent(draft: SettingsDraft, uid: string): SaveIntent | null {
  if (uid !== draft.accountUid) return null;
  if (draft.evidenceDrafted && !draft.evidenceRecord) return null;
  return {
    accountUid: draft.accountUid,
    target: TARGET,
    baseVersion: draft.base?.version ?? null,
    baseAuditId: draft.base?.lastAuditId ?? null,
    payload: { ...draft.payload },
    reasonCode: draft.reasonCode,
    review: { ...draft.intent },
    evidence:
      draft.evidenceRecord && draft.pendingEvidenceId
        ? { id: draft.pendingEvidenceId, record: { ...draft.evidenceRecord } }
        : null,
  };
}

/** The current draft's intent, without reserving anything. */
function currentSettingsIntent(access: OrganizationAccessSnapshot): SaveIntent | null {
  if (!formReady) return null;
  return settingsSaveIntent(composeSettingsDraft(access, loaded, false), access.uid);
}

function blockedSaveMessage(): string {
  if (lifecycle.state === 'conflict') return STALE_MESSAGE;
  if (lifecycle.state === 'recovery-unverified') return RECOVERY_BLOCKED;
  return 'Another operation is still running. Wait for it to finish, then save again.';
}

async function saveSettings(ticket: OperationTicket): Promise<void> {
  if (!runtime || runtime.role !== 'administrator') return;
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
        message: 'Finish the settings evidence locator (kind, observed date, and locator) or clear those fields.',
      },
    ]);
    return;
  }

  if (evidenceFields.locator && containsContactDetails(evidenceFields.locator)) {
    formUi?.showFieldErrors([{ field: 'evidenceLocator', message: 'Do not put contact details in an evidence locator.' }]);
    return;
  }

  const draft = composeSettingsDraft(access, expectedLoaded, true);
  const { trusteeModel, verificationStatus, verifiedDate, pendingEvidenceId, payload, intent, evidenceRecord } = draft;
  const evidenceId = payload.evidenceId;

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

  if (evidenceRecord) {
    const evidenceIssues = evidenceProblems(evidenceRecord as Parameters<typeof evidenceProblems>[0]);
    if (evidenceIssues.length) {
      formUi?.showFailure(new Error(evidenceIssues.join(' ')));
      notify(evidenceIssues[0] ?? 'Evidence validation failed.', 'error');
      return;
    }
    if (
      verificationStatus === 'verified' &&
      !evidenceSupports(evidenceRecord, {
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

  const [adapter, saving] = await Promise.all([
    import('../lib/firebase/organization'),
    import('../lib/firebase/organization-save'),
  ]);
  if (!(await lifecycle.stillOwns(ticket)) || loaded !== expectedLoaded) {
    if (runtime) notify('Your organization access changed. The save was cancelled; reload and try again.', 'error');
    return;
  }

  const prior = await disposePriorJournal(ticket, expectedLoaded?.version ?? null);
  if (prior === 'abandoned' || !lifecycle.owns(ticket)) return;
  if (prior === 'blocked') {
    notify(PRIOR_UNRESOLVED, 'error');
    setStatus(PRIOR_UNRESOLVED, 'warning');
    return;
  }

  const saveIntent = settingsSaveIntent(draft, uid);
  const operation = saveIntent ? lifecycle.resolveSaveOperation(ticket, saveIntent) : null;
  if (!operation) return;
  const storedJournal = readPendingWriteRef(uid, 'settings', 'lodge');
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

  if (pendingEvidenceId) {
    panel.pendingId = pendingEvidenceId;
    rememberEvidenceRef(uid, pendingEvidenceId, evidenceRecord?.supersedesEvidenceId ?? null, false);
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
      adapter.setTrusteeConfiguration(
        writeDb,
        actor,
        payload,
        expectedLoaded ? expectedLoaded.version : null,
        draft.reasonCode,
        intent,
        { auditId: reservedAuditId },
      ),
    readTarget: readSettingsRevision,
    readAudit: saving.adminAuditReader(readDb),
    owns: () => lifecycle.stillOwns(ticket),
    confirmAccess: () => confirmEvidenceAccess(ticket),
    journal: {
      evidenceAppended: () => {
        if (pendingEvidenceId) rememberEvidenceRef(uid, pendingEvidenceId, evidenceRecord?.supersedesEvidenceId ?? null, true);
      },
      targetWriteStarting: (auditIds) => {
        writePendingWriteRef(uid, {
          version: 1,
          targetType: 'settings',
          targetId: 'lodge',
          groupId: null,
          baseVersion: attempt.baseVersion,
          baseAuditId: attempt.baseAuditId,
          auditIds: [...auditIds],
        });
        journalLatest = operation.auditId;
      },
    },
    faults: organizationSaveFaults(),
  });
  if (result.kind === 'abandoned' || !lifecycle.owns(ticket)) return;

  const draftOwned = lifecycle.ownsDraft(operation.auditId);
  const settledResult: typeof result =
    result.kind === 'committed' && !draftOwned ? { kind: 'committed-draft-changed', auditId: result.auditId } : result;
  const view = presentSaveResult(settledResult, NOUNS);
  lifecycle.transition(view.event, ticket);
  if (view.clearWriteRef && journalLatest) clearPendingWriteRef(uid, 'settings', 'lodge', journalLatest);
  if (view.clearEvidenceRef && pendingEvidenceId) {
    clearSettingsPendingRef(uid, pendingEvidenceId);
    if (draftOwned && panel.pendingId === pendingEvidenceId) panel.pendingId = '';
  }
  if (result.kind === 'evidence-rejected') {
    const stored = matchingSettingsPendingRef(uid, pendingEvidenceId ?? '');
    if (stored && (await restoreSettingsEvidence(ticket, stored)) === 'abandoned') return;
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
  if (!view.reload) return;

  el<HTMLInputElement>('org-settings-reverify').checked = false;
  lifecycle.end(ticket);
  if (runtime && accessSnapshotMatches(access)) await runLoad(runtime, access);
}

async function reconcileInBackground(state: OrganizationRuntimeState): Promise<void> {
  if (!formReady || !state.persistenceAvailable || state.role !== 'administrator') return;
  const unverified = lifecycle.state === 'recovery-unverified';
  const ref = unverified ? null : readPendingWriteRef(state.uid, 'settings', 'lodge');
  if (!unverified && !ref) return;
  const ticket = lifecycle.begin('reconcile', snapshotAccess(state));
  if (!ticket) return;
  try {
    if (unverified) {
      const stored = panel.pendingId ? matchingSettingsPendingRef(state.uid, panel.pendingId) : null;
      if (stored) await restoreSettingsEvidence(ticket, stored);
      return;
    }
    const operation = lifecycle.currentSaveOperation;
    if (operation && ref!.auditIds.includes(operation.auditId)) {
      const outcome = await reconcileSettingsWrite(ref!, readSettingsRevision, true);
      if (!(await lifecycle.stillOwns(ticket))) return;
      await applyBackgroundOutcome(ticket, outcome, ref!);
      return;
    }
    // A journal no in-memory operation owns (including one a refused newer operation left) never
    // confirms or replaces the current draft; a record that moved past its base makes it stale.
    const outcome = await settleJournal(ticket, ref!, readSettingsRevision, true);
    if (outcome === 'abandoned' || (outcome.kind === 'unknown' && !outcome.superseded)) return;
    setStatus(journalNote(outcome), 'warning');
    if (detachedLeftDraftStale(outcome, ref!, loaded?.version ?? null)) {
      lifecycle.transition('conflict', ticket);
      setStatus(`${journalNote(outcome)} Your current edits were not saved and are kept here; reload to review the saved version before saving them.`, 'warning');
      panel.sync(lifecycle.state);
    }
  } finally {
    lifecycle.end(ticket);
  }
}

/** Same exact-operation and draft-ownership settlement as the group form (see `settleBackgroundOutcome`). */
async function applyBackgroundOutcome(ticket: OperationTicket, outcome: CommitOutcome, ref: PendingWriteRef): Promise<void> {
  const uid = ticket.access.uid;
  const operation = lifecycle.currentSaveOperation;
  const decision = settleBackgroundOutcome(outcome, {
    operation,
    draftMatches: (auditId) => lifecycle.isCurrentOperation(auditId, currentSettingsIntent(ticket.access)),
    draftOwned: lifecycle.ownsDraft(operation?.auditId ?? null),
  });
  if (decision.kind === 'retry') return;
  if (decision.kind !== 'report' || decision.clearJournal) clearPendingWriteRef(uid, 'settings', 'lodge', latestAuditId(ref));
  if (decision.kind === 'current-committed') {
    lifecycle.transition('committed', ticket);
    if (decision.evidenceId) {
      clearSettingsPendingRef(uid, decision.evidenceId);
      if (panel.pendingId === decision.evidenceId) panel.pendingId = '';
    }
    notify(NOUNS.saved, 'success');
    setStatus(NOUNS.saved);
    lifecycle.end(ticket);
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
  if (view.clearEvidenceRef && decision.evidenceId) clearSettingsPendingRef(uid, decision.evidenceId);
  setStatus(view.message ?? STALE_MESSAGE, view.tone === 'success' ? 'info' : view.tone);
  panel.sync(lifecycle.state);
}

async function retryEvidenceRecovery(): Promise<void> {
  if (!runtime || opLock.isBusy) return;
  const stored = panel.pendingId ? matchingSettingsPendingRef(runtime.uid, panel.pendingId) : null;
  if (!stored) return;
  const ticket = lifecycle.begin('restore', snapshotAccess(runtime));
  if (!ticket) return;
  try {
    setStatus('Checking the reserved settings evidence attempt…');
    const outcome = await restoreSettingsEvidence(ticket, stored);
    if (outcome === 'abandoned' || !lifecycle.owns(ticket)) return;
    setStatus(
      outcome === 'unverified'
        ? 'The reserved settings evidence attempt still could not be confirmed. Nothing was discarded; try again shortly.'
        : 'The reserved settings evidence attempt was checked against the server.',
      outcome === 'unverified' ? 'warning' : 'info',
    );
  } finally {
    lifecycle.end(ticket);
  }
}

async function startSupersede(): Promise<void> {
  if (opLock.isBusy) return;
  if (!runtime || !canReadSettingsEvidence(runtime)) {
    notify('Current access cannot read Trustee evidence, so a superseding locator cannot start.', 'error');
    return;
  }
  const previousPending = panel.pendingId || loaded?.evidenceId || null;
  if (!previousPending) {
    notify('There is no confirmed evidence attempt to supersede.', 'error');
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
      TARGET,
      { owns: () => lifecycle.stillOwns(ticket), confirmAccess: () => confirmEvidenceAccess(ticket) },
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
    writeSettingsPendingRef(ticket.access.uid, {
      version: 2,
      pendingId: pending,
      targetType: 'settings',
      targetId: 'lodge',
      groupId: null,
      supersedesEvidenceId: previousPending,
      committed: false,
    });
    lifecycle.transition('cleared', ticket);
    panel.sync(lifecycle.state);
    setStatus('Enter a new locator that supersedes the previous attempt, then save.');
  } finally {
    lifecycle.end(ticket);
  }
}

export function initOrganizationSettingsPage(): void {
  if (!document.querySelector('[data-organization-surface="settings"]')) return;
  installOrganizationEvidenceDelayHook();
  const form = el<HTMLFormElement>('organization-settings-form');
  lifecycleAttributes(form)(lifecycle.state, lifecycle.operation, lifecycle.currentSaveOperation?.auditId ?? null);

  formUi = new FormController({
    form,
    summary: el('organization-settings-form-summary'),
    fieldMap: { evidenceLocator: 'org-settings-evidence-locator' },
    snapshot,
  });
  formUi.guardUnload(true);

  const saveAction = createAsyncAction(el<HTMLButtonElement>('org-settings-save'), { busy: 'Saving…' }, opLock);
  opLock.subscribe((busy) => applySaveLockChrome(busy));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (opLock.isBusy) return;
    void saveAction.run(async () => {
      if (!runtime) return;
      const ticket = lifecycle.begin('save', snapshotAccess(runtime));
      if (!ticket) return;
      try {
        await saveSettings(ticket);
      } catch (error) {
        if (!lifecycle.owns(ticket)) return;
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
  // Any edit retires background work (never a save) and the draft claim (see the group form).
  form.addEventListener('input', () => {
    lifecycle.noteDraftEdit();
    lifecycle.preempt();
  });
  form.addEventListener('change', () => lifecycle.noteDraftEdit());

  el('org-settings-evidence-retry').addEventListener('click', () => {
    if (opLock.isBusy) return;
    if (lifecycle.state === 'recovery-unverified') {
      void retryEvidenceRecovery();
      return;
    }
    form.requestSubmit();
  });
  el('org-settings-evidence-supersede').addEventListener('click', () => {
    void startSupersede();
  });
  el('org-settings-evidence-clear-pending').addEventListener('click', () => {
    if (opLock.isBusy || !lifecycle.preempt()) return;
    const pendingId = panel.pendingId;
    lifecycle.noteDraftEdit();
    panel.clearDraft();
    el<HTMLInputElement>('org-settings-evidence-id').value = loaded?.evidenceId ?? '';
    if (runtime && pendingId) clearSettingsPendingRef(runtime.uid, pendingId);
    lifecycle.transition('cleared');
    panel.sync(lifecycle.state);
    setStatus('Cleared the pending evidence attempt. Save without a new locator, or enter a fresh complete draft.');
  });

  el('org-settings-reload').addEventListener('click', () => {
    if (opLock.isBusy) return;
    if (formUi?.isDirty() && !window.confirm('Reload and discard unsaved edits?')) return;
    if (!runtime || !lifecycle.preempt()) return;
    const access = snapshotAccess(runtime);
    refreshQueue.schedule(async () => {
      if (!runtime || runtime.accessKey !== access.accessKey || !accessSnapshotMatches(access)) return;
      await runLoad(runtime, access);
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
      setStatus(meta?.error || 'Waiting for administrative access…', meta?.error ? 'error' : 'info');
      banner.hidden = true;
      return;
    }

    const sameAccess =
      Boolean(meta?.sameAccess) && runtime !== null && runtime.uid === state.uid && runtime.accessKey === state.accessKey;
    if (sameAccess && (formReady || lifecycle.operation !== null)) {
      runtime = state;
      banner.hidden = false;
      banner.textContent = controlBannerText(state);
      form.hidden = !formReady;
      if (formReady) setWritable(!writeBlockedReason(state));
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
      clearPrivateSettingsDom();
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
