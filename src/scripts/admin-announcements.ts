import { ZodError } from 'astro/zod';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { canManageAnnouncements, type SiteRole } from '../lib/access';
import { mergeById } from '../lib/volunteers/paging';
import type {
  AnnouncementAuditRecord,
  AnnouncementDoc,
  AnnouncementPublicationStatus,
} from '../lib/announcements/types';
import {
  announcementInputSchema,
  electionContentMatches,
  resolveExpiresAtInput,
  resolvePublishAtInput,
  scheduleWindowError,
} from '../lib/announcements/validate';
import {
  announcementVisibility,
  announcementVisibilityLabels,
  formatAnnouncementInstant,
  isNeverExpires,
  originLabel,
  parseDateTimeLocal,
  timestampMillis,
  toDateTimeLocal,
} from '../lib/announcements/visibility';
import {
  createAnnouncement,
  getAnnouncement,
  isStaleAnnouncementError,
  listAnnouncementAuditsPage,
  listManagedAnnouncementsPage,
  setAnnouncementStatus,
  updateAnnouncement,
  type AnnouncementCommitResult,
  type AnnouncementPage,
} from '../lib/firebase/announcements';
import { FIREBASE_USE_EMULATORS } from '../lib/firebase/config';
import { subscribeToAuthSession } from '../lib/firebase/session';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { electionEditorialPolicy } from '../lib/site';
import { createAsyncAction } from '../lib/ui/async-action';
import { fieldErrorsFromZod, humanizeError, type FieldError } from '../lib/ui/errors';
import { FormController } from '../lib/ui/form-controller';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';
import { StaleEditorGuard } from '../lib/ui/stale-editor';
import { categoryLabel, h, renderAnnouncementBody } from './announcement-ui';
import { loadLocalGroupOptions, paintGroupOptions } from './group-options';

const fieldMap: Record<string, string> = {
  title: 'an-title',
  summary: 'an-summary',
  body: 'an-body',
  category: 'an-category',
  origin: 'an-origin',
  pinned: 'an-pinned',
  publishAt: 'an-publishAt',
  expiresAt: 'an-expiresAt',
  sourceUrl: 'an-sourceUrl',
  sourceType: 'an-sourceType',
  verificationStatus: 'an-verification',
  verifiedDate: 'an-verifiedDate',
  groupId: 'an-groupId',
};

const STALE_MESSAGE =
  'This announcement changed since you opened it. Your edits are preserved, but saving stays blocked until you reload it from the list.';

const statusLabels: Record<AnnouncementPublicationStatus, string> = {
  draft: 'Draft',
  published: 'Published',
  archived: 'Archived',
};

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

interface EditorState {
  selectedId: string | null;
  loadedUpdatedAt: number;
  loadedStatus: AnnouncementPublicationStatus | null;
}

function setStatus(message: string, isError = false) {
  const node = el<HTMLElement>('announcement-admin-status');
  node.textContent = message;
  node.classList.toggle('text-red-800', isError);
  node.classList.toggle('dark:text-red-200', isError);
}

/** Emulator-only read hooks so browser tests can force post-commit refresh failures. */
function readAnnouncement(id: string): Promise<AnnouncementDoc | null> {
  if (FIREBASE_USE_EMULATORS) {
    const hook = window.__1907TestAuth?.getAnnouncement;
    if (hook) return hook(id);
  }
  return getAnnouncement(id);
}

function readManagedPage(
  cursor: QueryDocumentSnapshot<DocumentData> | null,
): Promise<AnnouncementPage<AnnouncementDoc>> {
  if (FIREBASE_USE_EMULATORS) {
    const hook = window.__1907TestAuth?.listManagedAnnouncementsPage;
    if (hook) return hook(undefined, cursor);
  }
  return listManagedAnnouncementsPage(undefined, cursor);
}

/** Raw control values, used for dirty tracking. */
function readRaw() {
  return {
    title: el<HTMLInputElement>('an-title').value,
    summary: el<HTMLTextAreaElement>('an-summary').value,
    body: el<HTMLTextAreaElement>('an-body').value,
    category: el<HTMLSelectElement>('an-category').value,
    origin: el<HTMLSelectElement>('an-origin').value,
    pinned: el<HTMLInputElement>('an-pinned').checked,
    publishAt: el<HTMLInputElement>('an-publishAt').value,
    expiresAt: el<HTMLInputElement>('an-expiresAt').value,
    sourceUrl: el<HTMLInputElement>('an-sourceUrl').value,
    sourceType: el<HTMLSelectElement>('an-sourceType').value,
    verificationStatus: el<HTMLSelectElement>('an-verification').value,
    verifiedDate: el<HTMLInputElement>('an-verifiedDate').value,
    groupId: el<HTMLSelectElement>('an-groupId').value,
  };
}

/** datetime-local (America/New_York) → ISO instant; unparseable input passes through so validation flags it. */
function instantFromLocal(value: string): string | null {
  const parsed = parseDateTimeLocal(value);
  if (!parsed) return null;
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function readForm(status: AnnouncementPublicationStatus) {
  const raw = readRaw();
  return {
    title: raw.title,
    summary: raw.summary,
    body: raw.body,
    category: raw.category,
    origin: raw.origin,
    status,
    pinned: raw.pinned,
    publishAt: instantFromLocal(raw.publishAt),
    expiresAt: instantFromLocal(raw.expiresAt),
    sourceUrl: raw.sourceUrl.trim() || null,
    sourceType: raw.sourceType || null,
    verificationStatus: raw.verificationStatus,
    verifiedDate: raw.verifiedDate || null,
    groupId: raw.groupId || null,
  };
}

function validateForm(payload: ReturnType<typeof readForm>) {
  const result = announcementInputSchema.safeParse(payload);
  if (!result.success) return { ok: false as const, errors: fieldErrorsFromZod(result.error) };
  const problem = scheduleWindowError(
    resolvePublishAtInput(result.data.publishAt),
    resolveExpiresAtInput(result.data.expiresAt),
  );
  if (problem) return { ok: false as const, errors: [{ field: 'expiresAt', message: problem }] as FieldError[] };
  return { ok: true as const, data: result.data };
}

function fillForm(item: AnnouncementDoc | null) {
  el<HTMLInputElement>('an-id').value = item?.id ?? '';
  el<HTMLInputElement>('an-title').value = item?.title ?? '';
  el<HTMLTextAreaElement>('an-summary').value = item?.summary ?? '';
  el<HTMLTextAreaElement>('an-body').value = item?.body ?? '';
  el<HTMLSelectElement>('an-category').value = item?.category ?? 'announcement';
  el<HTMLSelectElement>('an-origin').value = item?.origin ?? 'independent';
  el<HTMLInputElement>('an-pinned').checked = item?.pinned ?? false;
  // A past publishAt on a draft/archived record was the save time, not a chosen schedule:
  // leave it blank so publishing goes live (and sorts) as of the publish.
  const scheduled = item && (item.status === 'published' || timestampMillis(item.publishAt) > Date.now());
  el<HTMLInputElement>('an-publishAt').value = scheduled ? toDateTimeLocal(item.publishAt) : '';
  el<HTMLInputElement>('an-expiresAt').value = item && !isNeverExpires(item.expiresAt) ? toDateTimeLocal(item.expiresAt) : '';
  el<HTMLInputElement>('an-sourceUrl').value = item?.sourceUrl ?? '';
  el<HTMLSelectElement>('an-sourceType').value = item?.sourceType ?? '';
  el<HTMLSelectElement>('an-verification').value = item?.verificationStatus ?? 'unverified';
  el<HTMLInputElement>('an-verifiedDate').value = item?.verifiedDate ?? '';
  paintGroupOptions(el<HTMLSelectElement>('an-groupId'), item?.groupId ?? '');
  el<HTMLElement>('an-current-status').textContent = item
    ? `${statusLabels[item.status]} · ${announcementVisibilityLabels[announcementVisibility(item)]}`
    : 'New draft';
  syncAll(item?.status ?? null);
}

function setRequired(controlId: string, labelId: string, required: boolean) {
  const label = document.getElementById(labelId);
  if (label) {
    label.classList.toggle('field-required', required);
    label.classList.toggle('field-optional', !required);
  }
  const control = document.getElementById(controlId);
  if (control) {
    if (required) control.setAttribute('aria-required', 'true');
    else control.removeAttribute('aria-required');
  }
}

function syncElectionWarning(): string[] {
  const raw = readRaw();
  const matches = electionContentMatches(raw.title, raw.summary, raw.body);
  const warning = el<HTMLElement>('an-election-warning');
  warning.hidden = matches.length === 0;
  warning.textContent = matches.length
    ? `Possible election content (${matches.join(', ')}). Announcements must not include candidate information, campaign materials, nominations, election schedules, open positions, or results. ${electionEditorialPolicy}`
    : '';
  return matches;
}

function syncAll(loadedStatus: AnnouncementPublicationStatus | null) {
  const verification = el<HTMLSelectElement>('an-verification').value;
  const origin = el<HTMLSelectElement>('an-origin').value;
  setRequired('an-verifiedDate', 'an-verifiedDate-label', verification === 'verified' || loadedStatus === 'published');
  setRequired('an-sourceUrl', 'an-sourceUrl-label', origin === 'lodge-official');
  const save = el<HTMLButtonElement>('an-save');
  const isDraft = !loadedStatus || loadedStatus === 'draft';
  save.textContent = isDraft ? 'Save draft' : 'Save changes';
  save.setAttribute('data-save-mode', isDraft ? 'draft' : 'changes');
  syncElectionWarning();
}

function renderList(
  items: AnnouncementDoc[],
  selectedId: string | null,
  filters: { search: string; visibility: string; category: string },
  hasMore: boolean,
) {
  const list = el<HTMLElement>('announcement-list');
  const note = el<HTMLElement>('an-list-note');
  list.replaceChildren();
  const needle = filters.search.trim().toLowerCase();
  const now = Date.now();
  const visible = items.filter(
    (item) =>
      (!filters.visibility || announcementVisibility(item, now) === filters.visibility) &&
      (!filters.category || item.category === filters.category) &&
      (!needle || `${item.title}\n${item.summary}\n${item.body}`.toLowerCase().includes(needle)),
  );
  const filtering = Boolean(needle || filters.visibility || filters.category);
  note.hidden = !(filtering && hasMore);
  note.textContent = `Filters apply to the ${items.length} loaded announcements. Load more to include older records.`;
  if (items.length === 0) {
    list.appendChild(h('p', 'text-muted dark:text-mist', 'No announcements yet.'));
    return;
  }
  if (visible.length === 0) {
    list.appendChild(h('p', 'text-muted dark:text-mist', 'No loaded announcements match these filters.'));
    return;
  }
  for (const item of visible) {
    const active = item.id === selectedId ? 'border-navy-800 dark:border-sand' : 'border-line dark:border-line-dark';
    const button = h('button', `btn btn-secondary min-w-0 !justify-start text-left border ${active}`);
    button.type = 'button';
    button.setAttribute('data-announcement-id', item.id);
    button.appendChild(h('span', 'font-bold text-navy-900 dark:text-fog', item.title));
    const meta = [announcementVisibilityLabels[announcementVisibility(item, now)], categoryLabel(item.category)];
    if (item.pinned) meta.push('Pinned');
    button.appendChild(h('span', 'mt-1 block text-sm font-normal text-muted dark:text-mist', meta.join(' · ')));
    list.appendChild(button);
  }
}

function paintAudits(audits: AnnouncementAuditRecord[]) {
  const box = el<HTMLElement>('announcement-audit-list');
  box.replaceChildren();
  if (audits.length === 0) {
    box.appendChild(h('p', 'text-muted dark:text-mist', 'No audit entries yet.'));
    return;
  }
  const list = h('ul', 'grid gap-2');
  for (const audit of audits) {
    const item = h('li', 'rounded-lg border border-line p-3 text-sm dark:border-line-dark');
    item.appendChild(h('strong', undefined, audit.action || 'change'));
    item.appendChild(document.createTextNode(` — ${audit.summary ?? ''} `));
    item.appendChild(h('span', 'text-muted dark:text-mist', `(uid ${audit.byUid ?? 'unknown'})`));
    list.appendChild(item);
  }
  box.appendChild(list);
}

function setPagedButton(id: string, visible: boolean, label: string) {
  const button = document.getElementById(id);
  if (!(button instanceof HTMLButtonElement)) return;
  button.hidden = !visible;
  button.disabled = false;
  button.textContent = label;
}

export function initAdminAnnouncementsPage() {
  let started = false;
  subscribeToAuthSession((session) => {
    const ready = document.querySelector('[data-admin-ready]');
    if (!(ready instanceof HTMLElement) || ready.hidden) return;
    if (!session.user || !session.profile || !canManageAnnouncements(session.profile.role as SiteRole)) {
      setStatus('Announcement management requires the administrator role, with Firebase configured.', true);
      return;
    }
    if (!operationalMutationsAllowed()) {
      setStatus(
        'Announcement writes are disabled on Hosting preview domains. Use Auth/Firestore emulators for write testing.',
        true,
      );
      return;
    }
    if (started) return;
    started = true;

    const uid = session.user.uid;
    const state: EditorState = { selectedId: null, loadedUpdatedAt: 0, loadedStatus: null };
    let managedItems: AnnouncementDoc[] = [];
    let managedCursor: QueryDocumentSnapshot<DocumentData> | null = null;
    let auditItems: AnnouncementAuditRecord[] = [];
    let auditCursor: QueryDocumentSnapshot<DocumentData> | null = null;
    const opLock = new OperationLock();
    const staleEditor = new StaleEditorGuard();
    const form = el<HTMLFormElement>('announcement-form');
    const formUi = new FormController({
      form,
      summary: el<HTMLElement>('announcement-form-summary'),
      fieldMap,
      snapshot: () => JSON.stringify(readRaw()),
      revalidate: () => {
        const checked = validateForm(readForm(state.loadedStatus ?? 'draft'));
        return checked.ok ? [] : checked.errors;
      },
    });
    const releaseUnload = formUi.guardUnload(true);

    const saveAction = createAsyncAction(el<HTMLButtonElement>('an-save'), { busy: 'Saving…' }, opLock);
    const publishAction = createAsyncAction(el<HTMLButtonElement>('an-publish'), { busy: 'Publishing…' }, opLock);
    const unpublishAction = createAsyncAction(el<HTMLButtonElement>('an-unpublish'), { busy: 'Unpublishing…' }, opLock);
    const archiveAction = createAsyncAction(el<HTMLButtonElement>('an-archive'), { busy: 'Archiving…' }, opLock);

    const filters = () => ({
      search: el<HTMLInputElement>('an-search').value,
      visibility: el<HTMLSelectElement>('an-filter-status').value,
      category: el<HTMLSelectElement>('an-filter-category').value,
    });
    const paintList = () => renderList(managedItems, state.selectedId, filters(), Boolean(managedCursor));

    const syncActionButtons = () => {
      el<HTMLButtonElement>('an-unpublish').hidden = state.loadedStatus !== 'published';
      el<HTMLButtonElement>('an-archive').hidden = !state.selectedId || state.loadedStatus === 'archived';
    };

    const setControlsBusy = (busy: boolean) => {
      for (const id of [
        'an-new',
        'an-refresh',
        'an-save',
        'an-preview',
        'an-publish',
        'an-unpublish',
        'an-archive',
        'an-load-more',
        'an-audit-load-more',
      ]) {
        const node = document.getElementById(id);
        if (node instanceof HTMLButtonElement) node.disabled = busy || node.classList.contains('is-loading');
      }
      for (const button of document.querySelectorAll<HTMLButtonElement>('[data-announcement-id]')) {
        button.disabled = busy;
      }
    };
    opLock.subscribe(setControlsBusy);

    void loadLocalGroupOptions(el<HTMLSelectElement>('an-groupId'));
    for (const id of ['an-verification', 'an-origin']) {
      el<HTMLElement>(id).addEventListener('change', () => syncAll(state.loadedStatus));
    }
    for (const id of ['an-title', 'an-summary', 'an-body']) {
      el<HTMLElement>(id).addEventListener('input', () => syncElectionWarning());
    }
    for (const id of ['an-search', 'an-filter-status', 'an-filter-category']) {
      el<HTMLElement>(id).addEventListener('input', paintList);
      el<HTMLElement>(id).addEventListener('change', paintList);
    }

    const loadIntoEditor = (item: AnnouncementDoc | null) => {
      state.selectedId = item?.id ?? null;
      state.loadedUpdatedAt = timestampMillis(item?.updatedAt);
      state.loadedStatus = item?.status ?? null;
      fillForm(item);
      formUi.clearErrors();
      formUi.markClean();
      staleEditor.clear();
      syncActionButtons();
      el<HTMLElement>('an-preview-panel').hidden = true;
    };

    const refreshList = async (append = false) => {
      const page = await readManagedPage(append ? managedCursor : null);
      managedItems = append ? mergeById(managedItems, page.items) : page.items;
      managedCursor = page.nextCursor;
      paintList();
      setPagedButton('an-load-more', Boolean(managedCursor), 'Load more announcements');
    };

    const refreshAudits = async (announcementId: string | null, append = false) => {
      if (!announcementId) {
        auditItems = [];
        auditCursor = null;
        el<HTMLElement>('announcement-audit-list').replaceChildren(
          h('p', 'text-muted dark:text-mist', 'Select an announcement to see its audit history.'),
        );
        setPagedButton('an-audit-load-more', false, 'Load more audit entries');
        return;
      }
      const page = await listAnnouncementAuditsPage(announcementId, undefined, append ? auditCursor : null);
      auditItems = append ? [...auditItems, ...page.items] : page.items;
      auditCursor = page.nextCursor;
      paintAudits(auditItems);
      setPagedButton('an-audit-load-more', Boolean(auditCursor), 'Load more audit entries');
    };

    /** After a committed write: refresh list/audits without ever re-running the write. */
    const afterCommit = async (message: string, commitRefreshError?: string) => {
      let refreshError = commitRefreshError;
      try {
        await refreshList();
        await refreshAudits(state.selectedId);
      } catch (error) {
        refreshError = humanizeError(error);
      }
      if (refreshError) {
        setStatus(
          `${message} The list or record could not refresh (${refreshError}). Do not save again — the write already succeeded.`,
          true,
        );
        notify('Saved, but the list could not refresh. Do not duplicate the save.', 'error');
        return;
      }
      setStatus(message);
      notify(message, 'success');
    };

    const applyCommit = async (result: AnnouncementCommitResult<AnnouncementDoc>, message: string) => {
      loadIntoEditor(result.value);
      await afterCommit(message, result.refreshError);
    };

    const reportFailure = (error: unknown) => {
      if (isStaleAnnouncementError(error)) {
        staleEditor.markStale();
        setStatus(STALE_MESSAGE, true);
        notify(STALE_MESSAGE, 'error');
        return;
      }
      if (error instanceof ZodError) formUi.showFieldErrors(fieldErrorsFromZod(error));
      else formUi.showFailure(error);
      setStatus(humanizeError(error), true);
      notify(humanizeError(error), 'error');
    };

    /** Block writes only when the UI already knows the loaded version is stale. */
    const ensureNotMarkedStale = (): boolean => {
      if (!staleEditor.needsReconcile) return true;
      setStatus(STALE_MESSAGE, true);
      notify(STALE_MESSAGE, 'error');
      return false;
    };

    const select = async (requestedId: string) => {
      if (formUi.isDirty() && !window.confirm('Discard unsaved changes to this announcement?')) return;
      let item: AnnouncementDoc | null;
      try {
        item = await readAnnouncement(requestedId);
      } catch (error) {
        setStatus(`Could not load that announcement (${humanizeError(error)}). Your previous selection is unchanged.`, true);
        notify('Could not load the selected announcement. Previous selection kept.', 'error');
        return;
      }
      if (!item) {
        setStatus('That announcement was not found. Refresh the list and try again.', true);
        notify('Announcement not found. Previous selection kept.', 'error');
        return;
      }
      loadIntoEditor(item);
      paintList();
      try {
        await refreshAudits(item.id);
      } catch (error) {
        setStatus(`Editing “${item.title}”, but the audit history could not load (${humanizeError(error)}).`, true);
        return;
      }
      setStatus(`Editing “${item.title}”.`);
    };

    el<HTMLElement>('announcement-list').addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const button = target.closest('[data-announcement-id]');
      if (!(button instanceof HTMLElement)) return;
      const id = button.getAttribute('data-announcement-id');
      if (!id) return;
      void opLock.run(() => select(id));
    });

    el<HTMLButtonElement>('an-new').addEventListener('click', () => {
      void opLock.run(async () => {
        if (formUi.isDirty() && !window.confirm('Discard unsaved changes to this announcement?')) return;
        loadIntoEditor(null);
        paintList();
        await refreshAudits(null);
        setStatus('New announcement draft.');
      });
    });

    el<HTMLButtonElement>('an-refresh').addEventListener('click', () => {
      void opLock.run(async () => {
        try {
          await refreshList(false);
          if (state.selectedId) {
            if (formUi.isDirty() && !window.confirm('Reload the selected announcement and discard unsaved edits?')) {
              await refreshAudits(state.selectedId);
              setStatus('List refreshed. Your edits were kept.');
              return;
            }
            loadIntoEditor(await readAnnouncement(state.selectedId));
            paintList();
          }
          await refreshAudits(state.selectedId);
          setStatus('Refreshed.');
        } catch (error) {
          setStatus(`Refresh failed: ${humanizeError(error)}`, true);
          notify(humanizeError(error), 'error');
        }
      });
    });

    el<HTMLButtonElement>('an-load-more').addEventListener('click', () => {
      void opLock.run(async () => {
        try {
          await refreshList(true);
          setStatus(`Showing ${managedItems.length} announcements.`);
        } catch (error) {
          setStatus(`Could not load more announcements (${humanizeError(error)}).`, true);
          setPagedButton('an-load-more', Boolean(managedCursor), 'Load more announcements');
        }
      });
    });

    el<HTMLButtonElement>('an-audit-load-more').addEventListener('click', () => {
      void opLock.run(async () => {
        try {
          await refreshAudits(state.selectedId, true);
        } catch (error) {
          setStatus(`Could not load more audit entries (${humanizeError(error)}).`, true);
          setPagedButton('an-audit-load-more', Boolean(auditCursor), 'Load more audit entries');
        }
      });
    });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void saveAction.run(async () => {
        const status: AnnouncementPublicationStatus = state.loadedStatus ?? 'draft';
        const checked = validateForm(readForm(status));
        if (!checked.ok) {
          formUi.showFieldErrors(checked.errors);
          setStatus('Please fix the highlighted fields.', true);
          notify('Please fix the highlighted fields.', 'error');
          return;
        }
        if (status === 'published' && syncElectionWarning().length > 0) {
          if (!window.confirm(`This published announcement may contain election content.\n\n${electionEditorialPolicy}\n\nSave anyway?`)) {
            return;
          }
        }
        try {
          if (!ensureNotMarkedStale()) return;
          const result = state.selectedId
            ? await updateAnnouncement(state.selectedId, checked.data, uid, state.loadedUpdatedAt)
            : await createAnnouncement(checked.data, uid);
          await applyCommit(
            result,
            status === 'draft'
              ? `Saved draft “${result.value.title}”.`
              : `Saved changes to “${result.value.title}” (${statusLabels[result.value.status]}).`,
          );
        } catch (error) {
          reportFailure(error);
        }
      });
    });

    el<HTMLButtonElement>('an-preview').addEventListener('click', () => {
      const payload = readForm(state.loadedStatus ?? 'draft');
      const panel = el<HTMLElement>('an-preview-panel');
      const body = el<HTMLElement>('an-preview-body');
      body.replaceChildren();
      body.appendChild(
        h(
          'p',
          'text-sm font-bold uppercase tracking-wide text-copper',
          `${originLabel(payload.origin)} · ${categoryLabel(payload.category)}${payload.pinned ? ' · Pinned' : ''}`,
        ),
      );
      body.appendChild(h('h4', 'mt-1 font-sans text-2xl text-navy-900 dark:text-fog', payload.title || '(untitled)'));
      body.appendChild(h('p', 'mt-2 text-muted dark:text-mist', payload.summary || '(no summary)'));
      body.appendChild(
        h(
          'p',
          'mt-2 text-sm',
          `Publishes: ${payload.publishAt ? formatAnnouncementInstant(payload.publishAt) : 'when you publish'} · Expires: ${payload.expiresAt ? formatAnnouncementInstant(payload.expiresAt) : 'no expiration'}`,
        ),
      );
      const content = h('div');
      renderAnnouncementBody(content, payload.body);
      body.appendChild(content);
      panel.hidden = false;
      setStatus('Preview uses the current unsaved form values. Nothing was written.');
    });

    el<HTMLButtonElement>('an-publish').addEventListener('click', async () => {
      if (opLock.isBusy) return;
      const checked = validateForm(readForm('published'));
      if (!checked.ok) {
        formUi.showFieldErrors(checked.errors);
        setStatus('Please fix the highlighted fields before publishing.', true);
        notify('Please fix the highlighted fields before publishing.', 'error');
        return;
      }
      const election = syncElectionWarning();
      if (
        election.length > 0 &&
        !window.confirm(
          `Possible election content (${election.join(', ')}).\n\n${electionEditorialPolicy}\n\nPublish anyway?`,
        )
      ) {
        return;
      }
      const when = checked.data.publishAt
        ? `It becomes public at ${formatAnnouncementInstant(checked.data.publishAt)}.`
        : 'It becomes public immediately.';
      if (!window.confirm(`Publish “${checked.data.title}”? ${when}`)) return;
      await publishAction.run(async () => {
        try {
          if (!ensureNotMarkedStale()) return;
          const result = state.selectedId
            ? await updateAnnouncement(state.selectedId, checked.data, uid, state.loadedUpdatedAt)
            : await createAnnouncement(checked.data, uid);
          const visibility = announcementVisibilityLabels[announcementVisibility(result.value)];
          await applyCommit(result, `Published “${result.value.title}” (${visibility}).`);
        } catch (error) {
          reportFailure(error);
        }
      });
    });

    const statusChange = (
      action: ReturnType<typeof createAsyncAction>,
      button: string,
      next: AnnouncementPublicationStatus,
      verb: string,
      past: string,
      consequence: string,
    ) => {
      el<HTMLButtonElement>(button).addEventListener('click', async () => {
        if (opLock.isBusy) return;
        if (!state.selectedId) {
          setStatus(`Save the announcement before you ${verb} it.`, true);
          notify(`Save the announcement before you ${verb} it.`, 'error');
          return;
        }
        const title = el<HTMLInputElement>('an-title').value || 'this announcement';
        const dirtyNote = formUi.isDirty() ? '\n\nUnsaved form edits will be discarded.' : '';
        if (!window.confirm(`${verb[0]!.toUpperCase()}${verb.slice(1)} “${title}”? ${consequence}${dirtyNote}`)) return;
        await action.run(async () => {
          try {
            if (!ensureNotMarkedStale()) return;
            const result = await setAnnouncementStatus(
              state.selectedId!,
              next,
              uid,
              state.loadedUpdatedAt,
            );
            await applyCommit(result, `${past} “${result.value.title}”.`);
          } catch (error) {
            reportFailure(error);
          }
        });
      });
    };
    statusChange(unpublishAction, 'an-unpublish', 'draft', 'unpublish', 'Unpublished', 'It returns to draft and leaves public pages.');
    statusChange(archiveAction, 'an-archive', 'archived', 'archive', 'Archived', 'It leaves public pages and stays in the audit history.');

    window.addEventListener('pagehide', () => releaseUnload());

    void (async () => {
      try {
        loadIntoEditor(null);
        await refreshList();
        await refreshAudits(null);
        setStatus('Ready. Drafts stay private until published.');
      } catch (error) {
        setStatus(`Could not load announcements (${humanizeError(error)}).`, true);
      }
    })();
  });
}

if (document.querySelector('[data-admin-announcements]')) {
  initAdminAnnouncementsPage();
}
