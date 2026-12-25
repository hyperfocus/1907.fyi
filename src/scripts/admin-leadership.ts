/**
 * /admin/leadership/: administrators edit, preview, publish and unpublish directory entries and their
 * portraits. Access comes from the organization admin subscription, so private drafts hide whenever
 * access is being rechecked and clear when it changes. Writes need the organization release control.
 */
import { renderLeaderCard } from '../lib/leadership/card';
import {
  defaultPortraitAlt,
  isLeaderSlot,
  leaderBioFields,
  leaderPublicationLabels,
  leaderPublicationState,
  newPortraitId,
  validateLeaderText,
  validatePortraitAlt,
  type LeaderBio,
  type LeaderDraftRecord,
  type LeaderSlot,
} from '../lib/leadership/model';
import { leadershipAdminText } from '../lib/leadership/admin-messages';
import { leadershipRosterSource } from '../lib/leadership/config';
import { leadershipErrorMessage } from '../lib/leadership/errors';
import { defaultFraming, drawPortrait, encodePortrait, readPortraitSource, type PortraitFraming, type PortraitSource } from '../lib/leadership/portrait-processing';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import {
  controlBannerText,
  setOrganizationStatus,
  subscribeOrganizationPage,
  writeBlockedReason,
  type OrganizationRuntimeState,
} from './admin-organization-shared';

interface SeatInfo {
  slot: LeaderSlot;
  title: string;
  roleTitle: string;
}

interface SeedLeader extends LeaderBio {
  slot: LeaderSlot;
  displayName: string;
}

type LeadershipModule = typeof import('../lib/firebase/leadership');

const root = document.querySelector<HTMLElement>('[data-admin-leadership]');
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

const status = $('leadership-admin-status');
const banner = $('leadership-control-banner');
const importBox = $('leadership-import');
const importButton = $<HTMLButtonElement>('leadership-import-button');
const workspace = document.querySelector<HTMLElement>('[data-leadership-workspace]');
const seatList = $('leadership-seat-list');
const editor = $('leadership-editor');
const editorTitle = $('leadership-editor-title');
const editorState = $('leadership-editor-state');
const textForm = $<HTMLFormElement>('leadership-text-form');
const nameInput = $<HTMLInputElement>('leadership-name');
const saveButton = $<HTMLButtonElement>('leadership-save');
const replaceOpen = $<HTMLButtonElement>('leadership-replace-open');
const replaceBox = $('leadership-replace');
const replaceName = $<HTMLInputElement>('leadership-replace-name');
const replaceError = $('leadership-replace-error');
const replaceConfirm = $<HTMLButtonElement>('leadership-replace-confirm');
const replaceCancel = $<HTMLButtonElement>('leadership-replace-cancel');
const photoCurrent = $('leadership-photo-current');
const photoFile = $<HTMLInputElement>('leadership-photo-file');
const photoChooseLabel = $('leadership-photo-choose-label');
const photoRemove = $<HTMLButtonElement>('leadership-photo-remove');
const photoEditor = $('leadership-photo-editor');
const photoCanvas = $<HTMLCanvasElement>('leadership-photo-canvas');
const photoX = $<HTMLInputElement>('leadership-photo-x');
const photoY = $<HTMLInputElement>('leadership-photo-y');
const photoZoom = $<HTMLInputElement>('leadership-photo-zoom');
const photoDetails = $('leadership-photo-details');
const photoAlt = $<HTMLInputElement>('leadership-photo-alt');
const photoPermission = $<HTMLInputElement>('leadership-photo-permission');
const photoProgress = $<HTMLProgressElement>('leadership-photo-progress');
const photoConfirm = $<HTMLButtonElement>('leadership-photo-confirm');
const photoSaveAlt = $<HTMLButtonElement>('leadership-photo-save-alt');
const photoCancel = $<HTMLButtonElement>('leadership-photo-cancel');
const photoError = $('leadership-photo-error');
const preview = $('leadership-preview');
const previewRetry = $<HTMLButtonElement>('leadership-preview-retry');
const publishNote = $('leadership-publish-note');
const publishButton = $<HTMLButtonElement>('leadership-publish');
const unpublishButton = $<HTMLButtonElement>('leadership-unpublish');
const confirmBox = $('leadership-confirm');
const confirmText = $('leadership-confirm-text');
const confirmYes = $<HTMLButtonElement>('leadership-confirm-yes');
const confirmNo = $<HTMLButtonElement>('leadership-confirm-no');

const seed = readSeed();
let runtime: OrganizationRuntimeState | null = null;
let drafts = new Map<LeaderSlot, LeaderDraftRecord>();
let selected: LeaderSlot | null = null;
let pendingPhoto: { source: PortraitSource; framing: PortraitFraming } | null = null;
let previewImage: { path: string; url: string } | null = null;
/** The photo whose preview is downloading, and the last one that could not be shown. */
let previewLoading: string | null = null;
let previewFailure: { path: string; message: string } | null = null;
let pendingConfirm: (() => Promise<void>) | null = null;
let busy = false;
let loadToken = 0;

function readSeed(): { seats: SeatInfo[]; roster: SeedLeader[] } {
  try {
    const parsed = JSON.parse(document.getElementById('leadership-seed')?.textContent ?? '{}');
    const seats = Array.isArray(parsed.seats) ? (parsed.seats as SeatInfo[]).filter((seat) => isLeaderSlot(seat.slot)) : [];
    const roster = Array.isArray(parsed.roster) ? (parsed.roster as SeedLeader[]).filter((entry) => isLeaderSlot(entry.slot)) : [];
    return { seats, roster };
  } catch {
    return { seats: [], roster: [] };
  }
}

const seatInfo = (slot: LeaderSlot) => seed.seats.find((seat) => seat.slot === slot)!;

function setStatus(message: string, tone: 'info' | 'success' | 'error' | 'warning' = 'info'): void {
  setOrganizationStatus(status, message, tone);
}

/** The control group a message belongs beside. */
type FeedbackArea = 'import' | 'text' | 'replace' | 'photo' | 'preview' | 'publish';
type FeedbackTone = 'progress' | 'success' | 'error' | 'warning';

const feedbackTones: Record<FeedbackTone, string> = {
  progress: 'text-navy-800 dark:text-sand',
  success: 'text-green-800 dark:text-green-200',
  error: 'text-red-800 dark:text-red-200',
  warning: 'text-amber-900 dark:text-amber-200',
};

function feedback(area: FeedbackArea, message: string, tone: FeedbackTone = 'progress'): void {
  const node = document.querySelector<HTMLElement>(`[data-leadership-feedback="${area}"]`);
  if (!node) return;
  node.textContent = message;
  node.hidden = !message;
  node.dataset.tone = tone;
  node.classList.remove(...Object.values(feedbackTones).flatMap((value) => value.split(' ')));
  if (message) node.classList.add(...feedbackTones[tone].split(' '));
}

const text = leadershipAdminText(leadershipRosterSource);

const publishStepText = {
  checking: 'Publishing: checking the latest version…',
  'copying-photo': 'Publishing: copying the photo to public storage…',
  publishing: 'Publishing: updating the public directory…',
} as const;

function clearFeedback(): void {
  for (const area of ['import', 'text', 'replace', 'photo', 'preview', 'publish'] as const) feedback(area, '');
}

function canWrite(): boolean {
  return Boolean(runtime && runtime.role === 'administrator' && !writeBlockedReason(runtime));
}

async function modules(): Promise<{
  leadership: LeadershipModule;
  readDb: import('firebase/firestore').Firestore;
  writeDb: () => import('firebase/firestore').Firestore;
  storage: import('firebase/storage').FirebaseStorage | null;
}> {
  const [leadership, organization, storageModule] = await Promise.all([
    import('../lib/firebase/leadership'),
    import('../lib/firebase/organization'),
    import('../lib/firebase/storage'),
  ]);
  return {
    leadership,
    readDb: organization.organizationClientDb(),
    writeDb: () => organization.organizationDb(),
    storage: storageModule.getFirebaseStorage(),
  };
}

// ---------------------------------------------------------------------------------------------
// Access

/** The field that had focus when an access recheck suspended the workspace. */
let suspendedFocus: HTMLElement | null = null;

function resumeWorkspace(): void {
  if (!workspace) return;
  workspace.style.visibility = '';
  workspace.inert = false;
  workspace.removeAttribute('aria-busy');
  const focus = suspendedFocus;
  suspendedFocus = null;
  if (focus?.isConnected && !workspace.hidden) focus.focus({ preventScroll: true });
}

/**
 * Hides the workspace during an access recheck without collapsing it. Rechecks run when the tab
 * becomes visible again, such as returning from the phone photo picker, and every few seconds; a
 * collapsed page would clamp the scroll position to the footer.
 */
function suspendPrivate(): void {
  if (importBox) importBox.hidden = true;
  if (!workspace || workspace.hidden) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && workspace.contains(active)) suspendedFocus = active;
  workspace.style.visibility = 'hidden';
  workspace.inert = true;
  workspace.setAttribute('aria-busy', 'true');
}

function hidePrivate(): void {
  suspendedFocus = null;
  resumeWorkspace();
  if (workspace) workspace.hidden = true;
  if (importBox) importBox.hidden = true;
}

/** Brings a section back into view after its layout changed, below the sticky header. */
function keepInView(section: Element | null): void {
  if (!(section instanceof HTMLElement) || section.closest('[hidden]')) return;
  const rect = section.getBoundingClientRect();
  const headerOffset = parseFloat(getComputedStyle(section).scrollMarginTop) || 0;
  if (rect.top >= headerOffset - 1 && rect.top < window.innerHeight * 0.6) return;
  section.scrollIntoView({ block: 'start' });
}

const photoSection = document.querySelector<HTMLElement>('[data-leadership-photo]');

function clearPrivate(): void {
  hidePrivate();
  drafts = new Map();
  selected = null;
  discardPendingPhoto();
  releasePreviewImage();
  previewFailure = null;
  clearFeedback();
  seatList?.replaceChildren();
  preview?.replaceChildren();
  textForm?.reset();
  if (root) delete root.dataset.leadershipLoaded;
}

subscribeOrganizationPage((state, meta) => {
  if (!state) {
    if (meta?.pending) {
      suspendPrivate();
      return;
    }
    runtime = null;
    clearPrivate();
    if (banner) banner.hidden = true;
    setStatus(meta?.error ?? '', meta?.error ? 'error' : 'info');
    return;
  }
  if (meta?.accessChanged) clearPrivate();
  runtime = state;
  if (state.role !== 'administrator') {
    clearPrivate();
    setStatus('The leadership directory is managed by administrators only.', 'error');
    return;
  }
  if (banner) {
    const blocked = writeBlockedReason(state);
    banner.textContent = blocked ? controlBannerText(state) : '';
    banner.hidden = !blocked;
  }
  if (!state.persistenceAvailable) {
    clearPrivate();
    setStatus('Directory entries are not enabled in this build.', 'warning');
    return;
  }
  if (meta?.sameAccess && root?.dataset.leadershipLoaded) {
    showWorkspace();
    return;
  }
  void load();
});

async function load(): Promise<void> {
  const token = ++loadToken;
  setStatus('Loading the leadership directory…');
  try {
    const { leadership, readDb } = await modules();
    const loaded = await leadership.listLeaderDrafts(readDb);
    if (token !== loadToken || !runtime) return;
    drafts = loaded;
    if (!selected) selected = seed.seats[0]?.slot ?? null;
    showWorkspace();
    renderAll();
    setStatus(canWrite() ? '' : 'You can review entries. Saving is blocked until organization operations are enabled.', canWrite() ? 'info' : 'warning');
    if (root) root.dataset.leadershipLoaded = 'true';
  } catch (error) {
    if (token !== loadToken) return;
    hidePrivate();
    setStatus(humanizeError(error), 'error');
  }
}

function showWorkspace(): void {
  if (workspace) workspace.hidden = false;
  resumeWorkspace();
  if (importBox) importBox.hidden = !(canWrite() && drafts.size === 0 && seed.roster.length > 0);
}

// ---------------------------------------------------------------------------------------------
// Rendering

function renderAll(): void {
  renderSeats();
  renderEditor();
}

function stateLabel(draft: LeaderDraftRecord | undefined): string {
  return draft ? leaderPublicationLabels[leaderPublicationState(draft)] : 'No entry';
}

function renderSeats(): void {
  if (!seatList) return;
  seatList.replaceChildren(
    ...seed.seats.map((seat) => {
      const draft = drafts.get(seat.slot);
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className =
        'w-full rounded-xl border border-line px-3 py-2 text-left dark:border-line-dark aria-[current=true]:border-navy-800 aria-[current=true]:bg-cream dark:aria-[current=true]:bg-night-2';
      button.dataset.leadershipSeat = seat.slot;
      if (seat.slot === selected) button.setAttribute('aria-current', 'true');
      const title = document.createElement('span');
      title.className = 'block font-bold';
      title.textContent = seat.title;
      const name = document.createElement('span');
      name.className = 'block';
      name.textContent = draft?.displayName ?? '';
      const state = document.createElement('span');
      state.className = 'block text-sm text-muted dark:text-mist';
      state.dataset.leadershipSeatState = '';
      state.textContent = stateLabel(draft);
      button.append(title, ...(draft ? [name] : []), state);
      button.addEventListener('click', () => {
        if (busy || selected === seat.slot) return;
        selected = seat.slot;
        discardPendingPhoto();
        previewFailure = null;
        clearFeedback();
        renderAll();
        editorTitle?.focus();
      });
      item.append(button);
      return item;
    }),
  );
}

function fieldValue(field: string): HTMLTextAreaElement | null {
  return document.getElementById(`leadership-bio-${field}`) as HTMLTextAreaElement | null;
}

function clearFieldErrors(): void {
  document.querySelectorAll<HTMLElement>('[data-field-error]').forEach((node) => {
    node.textContent = '';
    node.hidden = true;
  });
}

function showFieldErrors(errors: Record<string, string>): void {
  for (const [field, message] of Object.entries(errors)) {
    const node = document.querySelector<HTMLElement>(`[data-field-error="${field}"]`);
    if (node) {
      node.textContent = message;
      node.hidden = false;
    }
  }
}

function renderEditor(): void {
  if (!editor || !selected) {
    if (editor) editor.hidden = true;
    return;
  }
  const seat = seatInfo(selected);
  const draft = drafts.get(selected);
  editor.hidden = false;
  editor.dataset.leadershipEditing = selected;
  if (editorTitle) {
    editorTitle.textContent = seat.title;
    editorTitle.tabIndex = -1;
  }
  if (editorState) editorState.textContent = stateLabel(draft);
  clearFieldErrors();
  if (nameInput) nameInput.value = draft?.displayName ?? '';
  for (const field of leaderBioFields) {
    const input = fieldValue(field);
    if (input) input.value = draft?.[field] ?? '';
  }
  const writable = canWrite();
  if (saveButton) {
    saveButton.textContent = draft ? 'Save changes' : 'Create entry';
    saveButton.disabled = !writable;
  }
  if (replaceOpen) {
    replaceOpen.hidden = !draft;
    replaceOpen.disabled = !writable;
  }
  if (replaceBox) replaceBox.hidden = true;
  renderPhoto();
  renderPreview();
  renderPublishing();
}

function renderPhoto(): void {
  const draft = selected ? drafts.get(selected) : undefined;
  const writable = canWrite();
  if (photoError) photoError.hidden = true;
  if (photoCurrent) {
    photoCurrent.textContent = !draft
      ? 'Create the entry before adding a photo.'
      : draft.portraitId
        ? text.photoAttached
        : 'No photo. The entry shows the name and role without one.';
  }
  if (photoFile) photoFile.disabled = !draft || !writable || busy;
  if (photoChooseLabel) photoChooseLabel.textContent = draft?.portraitId ? 'Replace photo' : 'Choose or take a photo';
  if (photoRemove) {
    photoRemove.hidden = !draft?.portraitId || Boolean(pendingPhoto);
    photoRemove.disabled = !writable || busy;
  }
  const choosing = Boolean(pendingPhoto);
  if (photoEditor) photoEditor.hidden = !choosing;
  if (photoDetails) photoDetails.hidden = !choosing && !draft?.portraitId;
  if (photoPermission) photoPermission.closest('label')!.hidden = !choosing;
  if (photoConfirm) {
    photoConfirm.hidden = !choosing;
    photoConfirm.disabled = !writable || busy;
  }
  if (photoCancel) photoCancel.hidden = !choosing;
  if (photoSaveAlt) {
    photoSaveAlt.hidden = choosing || !draft?.portraitId;
    photoSaveAlt.disabled = !writable || busy;
  }
  if (!choosing && photoAlt) photoAlt.value = draft?.portraitAlt ?? '';
  if (photoProgress && !busy) photoProgress.hidden = true;
}

function draftPreviewData(): Parameters<typeof renderLeaderCard>[1] | null {
  if (!selected) return null;
  const draft = drafts.get(selected);
  if (!draft) return null;
  return {
    slot: selected,
    displayName: draft.displayName,
    service: draft.service,
    recognition: draft.recognition,
    professional: draft.professional,
    community: draft.community,
    civic: draft.civic,
    portraitUrl: null,
    portraitAlt: draft.portraitAlt,
  };
}

function releasePreviewImage(): void {
  if (previewImage) URL.revokeObjectURL(previewImage.url);
  previewImage = null;
}

function renderPreview(): void {
  if (!preview) return;
  const data = draftPreviewData();
  if (!data) {
    preview.replaceChildren();
    return;
  }
  const draft = drafts.get(selected!)!;
  const path = draft.portraitId ? `${draft.personRef}/${draft.portraitId}` : null;
  const url = path && previewImage?.path === path ? previewImage.url : null;
  preview.replaceChildren(renderLeaderCard(document, { ...data, portraitUrl: url }));
  const failed = Boolean(path && !url && previewFailure?.path === path);
  if (previewRetry) previewRetry.hidden = !failed;
  if (!path || url) {
    feedback('preview', '');
  } else if (failed) {
    feedback('preview', previewFailure!.message, 'error');
  } else if (previewLoading !== path) {
    void loadPreviewImage(draft, path);
  }
}

previewRetry?.addEventListener('click', () => {
  previewFailure = null;
  renderPreview();
});
function previewIsCurrent(draft: LeaderDraftRecord): boolean {
  return Boolean(selected) && drafts.get(selected!)?.portraitId === draft.portraitId;
}

async function loadPreviewImage(draft: LeaderDraftRecord, path: string): Promise<void> {
  previewLoading = path;
  feedback('preview', 'Loading the saved photo…');
  try {
    const { leadership, storage } = await modules();
    if (!storage) throw new Error('Photo storage is not configured in this build, so the photo cannot be previewed.');
    const blob = await leadership.fetchStagingPortrait(storage, draft);
    if (!previewIsCurrent(draft)) return;
    if (!blob) throw new Error('The saved photo could not be found. Choose the photo again.');
    releasePreviewImage();
    previewImage = { path, url: URL.createObjectURL(blob) };
  } catch (error) {
    previewFailure = { path, message: `${leadershipErrorMessage(error)} The card below is shown without the photo; choose Try again to reload it.` };
  } finally {
    if (previewLoading === path) previewLoading = null;
  }
  if (previewIsCurrent(draft)) renderPreview();
}

function renderPublishing(): void {
  const draft = selected ? drafts.get(selected) : undefined;
  const writable = canWrite();
  const state = draft ? leaderPublicationState(draft) : null;
  if (publishNote) {
    publishNote.textContent = !draft
      ? 'Create the entry first.'
      : state === 'published'
        ? text.notePublished
        : state === 'changes-pending'
          ? text.notePending
          : text.noteUnpublished;
  }
  if (publishButton) publishButton.disabled = !draft || !writable || busy || state === 'published';
  if (unpublishButton) unpublishButton.disabled = !draft || !writable || busy || state === 'unpublished';
  if (confirmBox) confirmBox.hidden = true;
  pendingConfirm = null;
}

// ---------------------------------------------------------------------------------------------
// Writes

/**
 * Runs one write. Progress, the result and any error appear beside the control that started it, as
 * well as in the page status, so nothing fails silently.
 */
async function run(area: FeedbackArea, pending: string, work: () => Promise<string>): Promise<void> {
  if (busy) {
    feedback(area, 'Another change is still being saved. Wait for it to finish, then try again.', 'warning');
    return;
  }
  if (!runtime || !canWrite()) {
    feedback(area, runtime ? controlBannerText(runtime) || 'Saving is not available right now.' : 'Sign in as an administrator to save.', 'warning');
    return;
  }
  busy = true;
  renderPhoto();
  renderPublishing();
  feedback(area, pending);
  try {
    const message = await work();
    busy = false;
    showWorkspace();
    renderAll();
    feedback(area, message, 'success');
    if (area === 'photo') keepInView(photoSection);
    setStatus(message, 'success');
    notify(message, 'success');
  } catch (error) {
    busy = false;
    const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined;
    if (code === 'organization-stale') {
      await load();
      const stale = 'This entry changed since you opened it. The latest version is now shown; review it and try again.';
      feedback(area, stale, 'warning');
      setStatus(stale, 'warning');
      return;
    }
    // Keep what the administrator typed; only refresh the controls.
    renderSeats();
    renderPhoto();
    renderPublishing();
    const message = leadershipErrorMessage(error);
    feedback(area, message, 'error');
    if (area === 'photo') keepInView(photoSection);
    setStatus(message, 'error');
  }
}

function store(draft: LeaderDraftRecord): void {
  drafts.set(draft.slot, draft);
}

async function cleanup(paths: string[]): Promise<void> {
  if (!paths.length) return;
  const { leadership, storage } = await modules();
  await leadership.removeOrphanedPortraits(storage, paths);
}

function readText(): { displayName: string; bio: Partial<LeaderBio> } {
  const bio: Partial<LeaderBio> = {};
  for (const field of leaderBioFields) bio[field] = fieldValue(field)?.value ?? '';
  return { displayName: nameInput?.value ?? '', bio };
}

textForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!selected) return;
  const slot = selected;
  const input = readText();
  clearFieldErrors();
  const checked = validateLeaderText(input);
  if (!checked.value) {
    showFieldErrors(checked.errors);
    feedback('text', 'Nothing was saved. Check the highlighted fields.', 'error');
    setStatus('Check the highlighted fields.', 'error');
    return;
  }
  void run('text', drafts.get(slot) ? 'Saving changes…' : 'Creating the entry…', async () => {
    const { leadership, writeDb } = await modules();
    const actor = { uid: runtime!.uid };
    const current = drafts.get(slot);
    store(
      current
        ? await leadership.saveLeaderText(writeDb(), actor, slot, current.version, input)
        : await leadership.createLeader(writeDb(), actor, slot, input),
    );
    return current ? text.saved : text.created;
  });
});

replaceOpen?.addEventListener('click', () => {
  if (!replaceBox) return;
  replaceBox.hidden = false;
  if (replaceName) {
    replaceName.value = '';
    replaceName.focus();
  }
  if (replaceError) replaceError.hidden = true;
});

replaceCancel?.addEventListener('click', () => {
  if (replaceBox) replaceBox.hidden = true;
  replaceOpen?.focus();
});

replaceConfirm?.addEventListener('click', () => {
  if (!selected) return;
  const slot = selected;
  const current = drafts.get(slot);
  if (!current) return;
  const input = { displayName: replaceName?.value ?? '', bio: {} };
  const checked = validateLeaderText(input);
  if (!checked.value) {
    if (replaceError) {
      replaceError.textContent = checked.errors.displayName ?? 'Check the name.';
      replaceError.hidden = false;
    }
    return;
  }
  void run('replace', 'Replacing the person…', async () => {
    const { leadership, writeDb } = await modules();
    const result = await leadership.replaceLeaderPerson(writeDb(), { uid: runtime!.uid }, slot, current.version, input);
    store(result.draft);
    releasePreviewImage();
    await cleanup(result.orphanedPaths);
    return text.replaced;
  });
});

// ---------------------------------------------------------------------------------------------
// Photos

function showPhotoError(message: string): void {
  if (!photoError) return;
  photoError.textContent = message;
  photoError.hidden = false;
}

function discardPendingPhoto(): void {
  pendingPhoto?.source.bitmap.close();
  pendingPhoto = null;
  if (photoFile) photoFile.value = '';
}

function framingFromSliders(): PortraitFraming {
  return {
    focusX: Number(photoX?.value ?? 50) / 100,
    focusY: Number(photoY?.value ?? 40) / 100,
    zoom: Number(photoZoom?.value ?? 100) / 100,
  };
}

function redraw(): void {
  if (!pendingPhoto || !photoCanvas) return;
  pendingPhoto.framing = framingFromSliders();
  drawPortrait(photoCanvas, pendingPhoto.source, pendingPhoto.framing);
}

photoFile?.addEventListener('change', () => {
  const file = photoFile.files?.[0];
  if (!file || !selected) return;
  const draft = drafts.get(selected);
  if (!draft) return;
  if (photoError) photoError.hidden = true;
  discardPendingPhoto();
  void readPortraitSource(file)
    .then((source) => {
      if (!selected || drafts.get(selected)?.personRef !== draft.personRef) {
        source.bitmap.close();
        return;
      }
      pendingPhoto = { source, framing: { ...defaultFraming } };
      if (photoX) photoX.value = String(defaultFraming.focusX * 100);
      if (photoY) photoY.value = String(defaultFraming.focusY * 100);
      if (photoZoom) photoZoom.value = String(defaultFraming.zoom * 100);
      if (photoAlt) photoAlt.value = draft.portraitAlt ?? defaultPortraitAlt(draft.displayName, seatInfo(draft.slot).roleTitle);
      if (photoPermission) photoPermission.checked = false;
      renderPhoto();
      redraw();
      keepInView(photoSection);
    })
    .catch((error: unknown) => {
      if (photoFile) photoFile.value = '';
      showPhotoError(leadershipErrorMessage(error));
    });
});

for (const slider of [photoX, photoY, photoZoom]) slider?.addEventListener('input', redraw);

photoCancel?.addEventListener('click', () => {
  discardPendingPhoto();
  renderPhoto();
});

photoConfirm?.addEventListener('click', () => {
  if (!selected || !pendingPhoto || !photoCanvas) return;
  const slot = selected;
  const draft = drafts.get(slot);
  if (!draft) return;
  const alt = validatePortraitAlt(photoAlt?.value);
  if (alt.error) {
    showPhotoError(alt.error);
    photoAlt?.focus();
    return;
  }
  if (!photoPermission?.checked) {
    showPhotoError('Confirm that this person agreed to have the photo shown publicly.');
    photoPermission?.focus();
    return;
  }
  const canvas = photoCanvas;
  void run('photo', 'Preparing the photo…', async () => {
    const { leadership, writeDb, storage } = await modules();
    if (!storage) throw new Error('Photo storage is not configured in this build.');
    const { blob, format } = await encodePortrait(canvas);
    const portraitId = newPortraitId();
    if (photoProgress) {
      photoProgress.value = 0;
      photoProgress.hidden = false;
    }
    feedback('photo', 'Uploading the photo… 0%');
    const upload = leadership.uploadStagingPortrait(storage, slot, draft.personRef, portraitId, format, blob, (fraction) => {
      const percent = Math.round(fraction * 100);
      if (photoProgress) photoProgress.value = percent;
      feedback('photo', `Uploading the photo… ${percent}%`);
    });
    await upload.done;
    feedback('photo', 'Saving the photo to this entry…');
    try {
      const result = await leadership.setLeaderPortrait(writeDb(), { uid: runtime!.uid }, slot, draft.version, {
        personRef: draft.personRef,
        portraitId,
        format,
        alt: alt.value!,
        permission: true,
      });
      store(result.draft);
      releasePreviewImage();
      discardPendingPhoto();
      await cleanup(result.orphanedPaths);
    } catch (error) {
      await cleanup([`leadershipPortraits/staging/${slot}/${draft.personRef}/${portraitId}.${format === 'webp' ? 'webp' : 'jpg'}`]);
      throw error;
    }
    return text.photoSaved;
  });
});

photoSaveAlt?.addEventListener('click', () => {
  if (!selected) return;
  const slot = selected;
  const draft = drafts.get(slot);
  if (!draft?.portraitId) return;
  const alt = validatePortraitAlt(photoAlt?.value);
  if (alt.error) {
    showPhotoError(alt.error);
    return;
  }
  void run('photo', 'Saving the description…', async () => {
    const { leadership, writeDb } = await modules();
    store(await leadership.saveLeaderPortraitAlt(writeDb(), { uid: runtime!.uid }, slot, draft.version, alt.value!));
    return text.altSaved;
  });
});

photoRemove?.addEventListener('click', () => {
  if (!selected) return;
  const slot = selected;
  const draft = drafts.get(slot);
  if (!draft?.portraitId) return;
  void run('photo', 'Removing the photo…', async () => {
    const { leadership, writeDb } = await modules();
    const result = await leadership.removeLeaderPortrait(writeDb(), { uid: runtime!.uid }, slot, draft.version);
    store(result.draft);
    releasePreviewImage();
    await cleanup(result.orphanedPaths);
    return leaderPublicationState(result.draft) === 'unpublished'
      ? 'Photo removed.'
      : text.photoRemovedPublished;
  });
});

// ---------------------------------------------------------------------------------------------
// Publishing

function askToConfirm(message: string, action: () => Promise<void>): void {
  if (!confirmBox || !confirmText) return;
  confirmText.textContent = message;
  confirmBox.hidden = false;
  pendingConfirm = action;
  confirmYes?.focus();
}

publishButton?.addEventListener('click', () => {
  if (!selected) return;
  const slot = selected;
  const draft = drafts.get(slot);
  if (!draft) return;
  askToConfirm(text.confirmPublish(draft.displayName, seatInfo(slot).roleTitle), () =>
    run('publish', 'Publishing…', async () => {
      const { leadership, writeDb, storage } = await modules();
      const result = await leadership.publishLeader(writeDb(), storage, { uid: runtime!.uid }, slot, draft.version, (step) =>
        feedback('publish', publishStepText[step]),
      );
      store(result.draft);
      await cleanup(result.orphanedPaths);
      return text.published(Boolean(result.draft.portraitId));
    }),
  );
});

unpublishButton?.addEventListener('click', () => {
  if (!selected) return;
  const slot = selected;
  const draft = drafts.get(slot);
  if (!draft) return;
  askToConfirm(text.confirmUnpublish(draft.displayName), () =>
    run('publish', 'Unpublishing…', async () => {
      const { leadership, writeDb } = await modules();
      const result = await leadership.unpublishLeader(writeDb(), { uid: runtime!.uid }, slot, draft.version);
      store(result.draft);
      await cleanup(result.orphanedPaths);
      return text.unpublished;
    }),
  );
});

confirmYes?.addEventListener('click', () => {
  const action = pendingConfirm;
  pendingConfirm = null;
  if (confirmBox) confirmBox.hidden = true;
  if (action) void action();
});

confirmNo?.addEventListener('click', () => {
  pendingConfirm = null;
  if (confirmBox) confirmBox.hidden = true;
});

// ---------------------------------------------------------------------------------------------
// Import

importButton?.addEventListener('click', () => {
  if (!seed.roster.length) return;
  void run('import', 'Importing the reviewed roster…', async () => {
    const { leadership, writeDb } = await modules();
    const created = await leadership.importLeaderRoster(
      writeDb(),
      { uid: runtime!.uid },
      seed.roster.map((entry) => ({
        slot: entry.slot,
        displayName: entry.displayName,
        bio: Object.fromEntries(leaderBioFields.map((field) => [field, entry[field]])),
      })),
    );
    drafts = await leadership.listLeaderDrafts(writeDb());
    return `Imported ${created.length} ${created.length === 1 ? 'entry' : 'entries'}. Nothing is published yet.`;
  });
});
