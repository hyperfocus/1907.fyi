import {
  saveAllowedIn,
  transitionSaveState,
  type SaveEvent,
  type SaveState,
  type TargetRevision,
  type TrackedTarget,
} from '../lib/organization/operations/save-lifecycle';
import {
  intentMatchesOperation,
  resolveSaveOperation,
  type SaveIntent,
  type SaveOperation,
} from '../lib/organization/operations/operation-identity';
import type { EvidenceRecoveryResult } from '../lib/firebase/organization-save';
import type { OrganizationEvidenceRecord } from '../lib/organization/operations/types';
import type { CommitOutcome, TrackedSaveResult } from '../lib/organization/operations/save-lifecycle';
import { humanizeError } from '../lib/ui/errors';
import type { OrganizationAccessSnapshot } from './admin-organization-shared';

/**
 * A detached journal settled with the record moved past the base the form still shows (an earlier
 * commit, another editor, or a superseded revision): the live draft is stale and must not stay
 * writable. A null base is a real revision (the target did not exist yet), so a confirmed earlier
 * create leaves a form still showing no record stale too. Only a proven non-commit or a retryable
 * read failure leaves it current.
 */
export function detachedLeftDraftStale(
  outcome: CommitOutcome,
  journal: { baseVersion: number | null },
  loadedVersion: number | null,
): boolean {
  if (outcome.kind === 'not-committed') return false;
  if (outcome.kind === 'unknown' && !outcome.superseded) return false;
  return journal.baseVersion === loadedVersion;
}

/**
 * The status line for a presented save result. A refused invocation whose earlier attempts are
 * unresolved shows its validation message and that the earlier outcome is still being confirmed.
 */
export function saveResultMessage(result: TrackedSaveResult, presented: string | null): string {
  const error = 'error' in result ? result.error : null;
  if (result.kind === 'rejected-unresolved') return `${humanizeError(error)} ${presented ?? ''}`.trim();
  return presented ?? humanizeError(error);
}

/**
 * Operation ownership and save state for the B5a group and Trustee forms.
 *
 * Every asynchronous load, save, restore, reconciliation or supersede runs under a ticket that
 * captures the authorization snapshot (uid, access fingerprint, epoch) and the target. Exactly one
 * ticket is active. A ticket may change drafts, recovery references, status or the save state
 * only while `owns(ticket)` holds, checked synchronously right before each effect and after each
 * await through `stillOwns`. Starting a newer operation, clearing, editing, or losing access
 * retires older tickets, so a late response from an older operation can never touch newer work.
 *
 * - `save` is exclusive: nothing preempts it except access loss, and it cannot start while another
 *   save is active.
 * - `load`, `restore` and `supersede` preempt any non-save operation.
 * - `reconcile` is background work: it starts only when nothing else runs and the save lock is free,
 *   and any member action preempts it.
 */

export type FormOperationKind = 'load' | 'save' | 'restore' | 'reconcile' | 'supersede';

export interface OperationTicket {
  readonly id: number;
  readonly kind: FormOperationKind;
  readonly access: OrganizationAccessSnapshot;
  readonly targetKey: string;
}

export interface FormLifecycleDeps {
  lock: { readonly isBusy: boolean };
  targetKey: () => string;
  runtime: () => { uid: string; accessKey: string } | null;
  accessMatches: (access: OrganizationAccessSnapshot) => boolean;
  waitForSettled: (access: OrganizationAccessSnapshot) => Promise<boolean>;
  /**
   * Every value the member can see or has entered, including incomplete evidence fields, the
   * reserved evidence id and hidden ids. Unlike the persistence intent, unsaveable input counts.
   */
  draftFingerprint?: () => string;
  onChange?: (state: SaveState, operation: FormOperationKind | null, attemptAuditId: string | null) => void;
}

/** The live draft as the system last left it, and the operation (if any) that left it so. */
interface DraftClaim {
  generation: number;
  fingerprint: string;
  auditId: string | null;
}

export class FormLifecycle {
  private serial = 0;
  private active: OperationTicket | null = null;
  private current: SaveState = 'idle';
  private saveOperation: SaveOperation | null = null;
  private draftGeneration = 0;
  private claim: DraftClaim | null = null;

  constructor(private readonly deps: FormLifecycleDeps) {}

  private fingerprint(): string {
    return this.deps.draftFingerprint?.() ?? '';
  }

  /**
   * A member action changed the draft (typing, selecting, Clear, supersede). It retires every claim,
   * so no background effect may replace or clear the draft until the system claims it again.
   */
  noteDraftEdit(): void {
    this.draftGeneration += 1;
  }

  /**
   * Record that the draft now holds exactly what the system put there: a finished load or restore
   * (`auditId` null) or a save that started from it (`auditId` of that operation).
   */
  claimDraft(auditId: string | null = null): void {
    this.claim = { generation: this.draftGeneration, fingerprint: this.fingerprint(), auditId };
  }

  releaseDraft(): void {
    this.claim = null;
  }

  /**
   * Draft ownership, independent of persistence identity: true only while nothing has edited or
   * replaced the draft since it was claimed (for `auditId`, by that operation). A matching
   * operation identity alone never authorizes replacing or clearing the draft.
   */
  ownsDraft(auditId?: string | null): boolean {
    const claim = this.claim;
    if (!claim || claim.generation !== this.draftGeneration) return false;
    if (auditId !== undefined && claim.auditId !== auditId) return false;
    return claim.fingerprint === this.fingerprint();
  }

  /**
   * May a proven commit of `auditId` replace the draft? Only an untouched draft the system loaded or
   * restored, or a draft owned by exactly that operation. A claim by any other operation (including
   * one refused before it was journalled) never authorizes replacement.
   */
  draftReplaceableBy(auditId: string): boolean {
    return this.ownsDraft(null) || this.ownsDraft(auditId);
  }

  get state(): SaveState {
    return this.current;
  }

  get operation(): FormOperationKind | null {
    return this.active?.kind ?? null;
  }

  /** The latest save operation started from this form, or null. In memory only. */
  get currentSaveOperation(): SaveOperation | null {
    return this.saveOperation;
  }

  /**
   * Resolve the operation for a save ticket's intent. An identical intent keeps its audit id; any
   * difference (including a new evidence id or predecessor) reserves a new one.
   */
  resolveSaveOperation(ticket: OperationTicket, intent: SaveIntent): SaveOperation | null {
    if (ticket.kind !== 'save' || !this.owns(ticket) || intent.accountUid !== ticket.access.uid) return null;
    this.saveOperation = resolveSaveOperation(this.saveOperation, intent, reserveAuditId);
    this.emit();
    return this.saveOperation;
  }

  /** True when `auditId` is the current operation and the draft still describes exactly it. */
  isCurrentOperation(auditId: string, draft: SaveIntent | null): boolean {
    return this.saveOperation?.auditId === auditId && intentMatchesOperation(this.saveOperation, draft);
  }

  /** Forget the operation once its outcome is final or its base is replaced by a reload. */
  forgetSaveOperation(): void {
    if (!this.saveOperation) return;
    this.saveOperation = null;
    this.emit();
  }

  /** Whether the current state permits writing (conflicts and unverified recovery block it). */
  get saveAllowed(): boolean {
    return saveAllowedIn(this.current);
  }

  begin(kind: FormOperationKind, access: OrganizationAccessSnapshot): OperationTicket | null {
    if (this.active?.kind === 'save') return null;
    if (kind === 'reconcile' && (this.active || this.deps.lock.isBusy)) return null;
    const ticket: OperationTicket = { id: ++this.serial, kind, access, targetKey: this.deps.targetKey() };
    this.active = ticket;
    this.emit();
    return ticket;
  }

  end(ticket: OperationTicket): void {
    if (this.active?.id !== ticket.id) return;
    this.active = null;
    this.emit();
  }

  /** Synchronous ownership check, made immediately before every state change. */
  owns(ticket: OperationTicket): boolean {
    const runtime = this.deps.runtime();
    return (
      this.active?.id === ticket.id &&
      runtime !== null &&
      runtime.uid === ticket.access.uid &&
      runtime.accessKey === ticket.access.accessKey &&
      this.deps.accessMatches(ticket.access) &&
      this.deps.targetKey() === ticket.targetKey
    );
  }

  /** After an await: wait out any in-flight permission refresh, then check ownership. */
  async stillOwns(ticket: OperationTicket): Promise<boolean> {
    if (!(await this.deps.waitForSettled(ticket.access))) return false;
    return this.owns(ticket);
  }

  /** A member action (edit, Clear) retires preemptible work. It never retires a save. */
  preempt(): boolean {
    if (this.active?.kind === 'save') return false;
    if (this.active) {
      this.active = null;
      this.emit();
    }
    return true;
  }

  /** Access loss, sign-out or a private-state clear: retire every operation and fail closed. */
  invalidate(): void {
    this.active = null;
    this.saveOperation = null;
    this.claim = null;
    this.current = transitionSaveState(this.current, 'access-lost') ?? 'access-lost';
    this.emit();
  }

  /** Apply a legal transition for the owning ticket. Illegal or unowned transitions change nothing. */
  transition(event: SaveEvent, ticket: OperationTicket | null = null): boolean {
    if (ticket && !this.owns(ticket)) return false;
    const next = transitionSaveState(this.current, event);
    if (next === null) return false;
    this.current = next;
    this.emit();
    return true;
  }

  private emit(): void {
    this.deps.onChange?.(this.current, this.active?.kind ?? null, this.saveOperation?.auditId ?? null);
  }
}

/** Mirror the lifecycle onto the form so tests can observe it. The attempt id is an opaque audit id. */
export function lifecycleAttributes(
  form: HTMLElement,
): (state: SaveState, operation: FormOperationKind | null, attemptAuditId: string | null) => void {
  return (state, operation, attemptAuditId) => {
    form.dataset.orgSaveState = state;
    form.dataset.orgOperation = operation ?? 'idle';
    form.dataset.orgAttempt = attemptAuditId ?? '';
  };
}

export function reserveEvidenceId(): string {
  return `ev_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

export function reserveAuditId(): string {
  return `oa_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function targetRevisionOf(
  record: { version: number; lastAuditId: string; evidenceId: string | null } | null,
): TargetRevision | null {
  return record ? { version: record.version, lastAuditId: record.lastAuditId, evidenceId: record.evidenceId } : null;
}

export interface EvidencePanelIds {
  pending: string;
  kind: string;
  observed: string;
  locator: string;
  reviewBy: string;
  box: string;
  text: string;
}

/** The evidence draft fields and recovery notice of one form. */
export class EvidenceDraftPanel {
  constructor(
    private readonly ids: EvidencePanelIds,
    private readonly noun: string,
  ) {}

  private input(id: string): HTMLInputElement | HTMLSelectElement {
    const node = document.getElementById(id);
    if (!(node instanceof HTMLInputElement || node instanceof HTMLSelectElement)) throw new Error(`Missing #${id}`);
    return node;
  }

  get pendingId(): string {
    return this.input(this.ids.pending).value;
  }

  set pendingId(value: string) {
    this.input(this.ids.pending).value = value;
  }

  read(): { kind: string; locator: string; observedDate: string; partial: boolean; complete: boolean } {
    const kind = this.input(this.ids.kind).value;
    const locator = this.input(this.ids.locator).value.trim();
    const observedDate = this.input(this.ids.observed).value;
    const any = Boolean(kind || locator || observedDate);
    const complete = Boolean(kind && locator && observedDate);
    return { kind, locator, observedDate, partial: any && !complete, complete };
  }

  /** Hide locator contents that have not been read back from the server. Keeps the reserved id. */
  hideUnverified(): void {
    this.input(this.ids.kind).value = '';
    this.input(this.ids.observed).value = '';
    this.input(this.ids.locator).value = '';
  }

  clearDraft(): void {
    this.hideUnverified();
    this.pendingId = '';
  }

  /**
   * Restore the authoritative immutable evidence fields exactly, including a null review date (the
   * shared review-by field is cleared so an identical retry sends the same null).
   */
  fill(record: Pick<OrganizationEvidenceRecord, 'kind' | 'observedDate' | 'locator' | 'reviewBy'>): void {
    this.input(this.ids.kind).value = record.kind;
    this.input(this.ids.observed).value = record.observedDate;
    this.input(this.ids.locator).value = record.locator;
    this.input(this.ids.reviewBy).value = record.reviewBy ?? '';
  }

  sync(state: SaveState): void {
    const pendingId = this.pendingId;
    const box = document.getElementById(this.ids.box);
    const text = document.querySelector(this.ids.text);
    if (box instanceof HTMLElement) box.hidden = !pendingId;
    if (!text) return;
    if (!pendingId) {
      text.textContent = '';
      return;
    }
    text.textContent =
      state === 'recovery-unverified'
        ? `The reserved ${this.noun} attempt ${pendingId} could not be confirmed because the server could not be reached. Its contents stay hidden until they are read back. Use “Retry identical evidence attempt” to check again, or clear the pending attempt.`
        : `A reserved ${this.noun} attempt ${pendingId} is outstanding. Retry the identical locator, start a new superseding locator, or clear the pending attempt. The current persisted evidence id is left unchanged until the save succeeds.`;
  }
}

export type RestoreOutcome =
  | Exclude<EvidenceRecoveryResult['kind'], 'abandoned'>
  | 'abandoned'
  | 'not-readable'
  /** Background restore found a draft the member changed since it was claimed; nothing was touched. */
  | 'deferred';

/**
 * Restore one reserved evidence attempt into a form under the caller's ticket. Shared by both forms
 * so the same invariants hold: a reference is dropped only when authorization says it cannot be
 * read, when the target already links it, or when it names another record. A transient failure
 * keeps the reference and hides the fields. Background (`reconcile`) restores never replace a draft
 * the member has changed since it was claimed; an explicit retry or a load may.
 */
export async function restoreEvidenceAttempt(ctx: {
  lifecycle: FormLifecycle;
  ticket: OperationTicket;
  panel: EvidenceDraftPanel;
  pendingId: string;
  target: TrackedTarget;
  canRead: () => boolean;
  clearRef: () => void;
  /** Persist the authoritative predecessor and committed hint of a restored record (opaque ids only). */
  rememberRestored: (record: OrganizationEvidenceRecord & { id: string }) => void;
  readTarget: () => Promise<TargetRevision | null>;
  confirmAccess: () => Promise<boolean>;
}): Promise<RestoreOutcome> {
  const { lifecycle, ticket, panel } = ctx;
  if (!lifecycle.owns(ticket)) return 'abandoned';
  const background = ticket.kind === 'reconcile';
  if (background && !lifecycle.ownsDraft()) return 'deferred';
  if (!ctx.canRead()) {
    ctx.clearRef();
    panel.clearDraft();
    panel.sync(lifecycle.state);
    lifecycle.claimDraft();
    return 'not-readable';
  }
  panel.pendingId = ctx.pendingId;
  panel.sync(lifecycle.state);
  const [{ recoverEvidenceAttempt }, { organizationClientDb }, { organizationSaveFaults }] = await Promise.all([
    import('../lib/firebase/organization-save'),
    import('../lib/firebase/organization'),
    import('./admin-organization-evidence-recovery'),
  ]);
  if (!(await lifecycle.stillOwns(ticket))) return 'abandoned';
  const result = await recoverEvidenceAttempt({
    readDb: organizationClientDb(),
    evidenceId: ctx.pendingId,
    target: ctx.target,
    readTarget: ctx.readTarget,
    owns: () => lifecycle.stillOwns(ticket),
    confirmAccess: ctx.confirmAccess,
    faults: organizationSaveFaults(),
  });
  if (result.kind === 'abandoned' || !lifecycle.owns(ticket)) return 'abandoned';
  if (background && !lifecycle.ownsDraft()) return 'deferred';
  switch (result.kind) {
    case 'restored':
      panel.fill(result.record);
      ctx.rememberRestored(result.record);
      lifecycle.transition('recovered', ticket);
      break;
    case 'linked':
    case 'foreign':
      ctx.clearRef();
      panel.clearDraft();
      lifecycle.transition('recovered', ticket);
      break;
    case 'absent':
      lifecycle.transition('recovered', ticket);
      break;
    case 'unverified':
      panel.hideUnverified();
      lifecycle.transition('recovery-retryable', ticket);
      break;
  }
  panel.sync(lifecycle.state);
  lifecycle.claimDraft();
  return result.kind;
}
