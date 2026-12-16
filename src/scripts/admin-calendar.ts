import { ZodError } from 'astro/zod';
import { canManageCalendarEvents, type SiteRole } from '../lib/access';
import {
  buildCalendarCsvTemplate,
  downloadTextFile,
  eventsToCsv,
  previewCalendarCsv,
  runBoundedImport,
  type CalendarCsvPreview,
  type CalendarCsvPreviewRow,
} from '../lib/events/csv';
import { EVENT_TIMEZONE, type CalendarEventDoc } from '../lib/events/types';
import { calendarEventInputSchema } from '../lib/events/validate';
import { calendarMutationsAllowed } from '../lib/firebase/calendar-env';
import {
  createCalendarEvent,
  getCalendarEvent,
  listEventAudits,
  listManagedCalendarEvents,
  setCalendarEventStatus,
  updateCalendarEvent,
} from '../lib/firebase/calendar-events';
import { subscribeToAuthSession } from '../lib/firebase/session';
import { createAsyncAction } from '../lib/ui/async-action';
import { fieldErrorsFromZod, humanizeError } from '../lib/ui/errors';
import { FormController } from '../lib/ui/form-controller';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';

const weekdayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const fieldMap: Record<string, string> = {
  title: 'ev-title',
  description: 'ev-description',
  category: 'ev-category',
  origin: 'ev-origin',
  startDate: 'ev-startDate',
  endDate: 'ev-endDate',
  timeKnown: 'ev-timeKnown',
  startTime: 'ev-startTime',
  endTime: 'ev-endTime',
  location: 'ev-location',
  repeats: 'ev-repeats',
  repeatUntil: 'ev-repeatUntil',
  weekday: 'ev-weekday',
  ordinalWeek: 'ev-ordinal',
  exceptionDates: 'ev-exceptions',
  status: 'ev-status',
  cancellationNotice: 'ev-cancelNotice',
  sourceUrl: 'ev-sourceUrl',
  sourceType: 'ev-sourceType',
  verificationStatus: 'ev-verification',
  verifiedDate: 'ev-verifiedDate',
};

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function emptyForm() {
  return {
    title: '',
    description: '',
    category: 'official',
    origin: 'lodge-official',
    startDate: '',
    endDate: '',
    timeKnown: false,
    startTime: '',
    endTime: '',
    location: '',
    timezone: EVENT_TIMEZONE,
    repeats: 'none',
    repeatUntil: '',
    weekday: '2',
    ordinalWeek: '1',
    exceptionDates: '',
    status: 'draft',
    cancellationNotice: '',
    demonstration: false,
    sourceUrl: '',
    sourceType: 'lodge-notice',
    verificationStatus: 'unverified',
    verifiedDate: '',
  };
}

function readForm() {
  const timeKnown = el<HTMLInputElement>('ev-timeKnown').checked;
  const repeats = el<HTMLSelectElement>('ev-repeats').value;
  const exceptionDates = el<HTMLInputElement>('ev-exceptions')
    .value.split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  return {
    title: el<HTMLInputElement>('ev-title').value,
    description: el<HTMLTextAreaElement>('ev-description').value,
    category: el<HTMLSelectElement>('ev-category').value,
    origin: el<HTMLSelectElement>('ev-origin').value,
    startDate: el<HTMLInputElement>('ev-startDate').value,
    endDate: el<HTMLInputElement>('ev-endDate').value || null,
    timeKnown,
    startTime: timeKnown ? el<HTMLInputElement>('ev-startTime').value || null : null,
    endTime: timeKnown ? el<HTMLInputElement>('ev-endTime').value || null : null,
    location: el<HTMLInputElement>('ev-location').value || null,
    timezone: EVENT_TIMEZONE,
    repeats,
    repeatUntil: repeats === 'none' ? null : el<HTMLInputElement>('ev-repeatUntil').value || null,
    weekday: repeats === 'monthly-weekday' ? Number(el<HTMLSelectElement>('ev-weekday').value) : null,
    ordinalWeek: repeats === 'monthly-weekday' ? Number(el<HTMLSelectElement>('ev-ordinal').value) : null,
    exceptionDates,
    status: el<HTMLSelectElement>('ev-status').value,
    cancellationNotice: el<HTMLTextAreaElement>('ev-cancelNotice').value || null,
    demonstration: false as const,
    sourceUrl: el<HTMLInputElement>('ev-sourceUrl').value || null,
    sourceType: el<HTMLSelectElement>('ev-sourceType').value || null,
    verificationStatus: el<HTMLSelectElement>('ev-verification').value,
    verifiedDate: el<HTMLInputElement>('ev-verifiedDate').value || null,
  };
}

function fillForm(event: CalendarEventDoc | null) {
  const base = emptyForm();
  const data = event
    ? {
        ...base,
        title: event.title,
        description: event.description,
        category: event.category,
        origin: event.origin,
        startDate: event.startDate,
        endDate: event.endDate ?? '',
        timeKnown: event.timeKnown,
        startTime: event.startTime ?? '',
        endTime: event.endTime ?? '',
        location: event.location ?? '',
        repeats: event.repeats,
        repeatUntil: event.repeatUntil ?? '',
        weekday: String(event.weekday ?? 2),
        ordinalWeek: String(event.ordinalWeek ?? 1),
        exceptionDates: (event.exceptionDates ?? []).join(', '),
        status: event.status,
        cancellationNotice: event.cancellationNotice ?? '',
        sourceUrl: event.sourceUrl ?? '',
        sourceType: event.sourceType ?? 'lodge-notice',
        verificationStatus: event.verificationStatus,
        verifiedDate: event.verifiedDate ?? '',
      }
    : base;

  el<HTMLInputElement>('ev-title').value = data.title;
  el<HTMLTextAreaElement>('ev-description').value = data.description;
  el<HTMLSelectElement>('ev-category').value = data.category;
  el<HTMLSelectElement>('ev-origin').value = data.origin;
  el<HTMLInputElement>('ev-startDate').value = data.startDate;
  el<HTMLInputElement>('ev-endDate').value = data.endDate;
  el<HTMLInputElement>('ev-timeKnown').checked = data.timeKnown;
  el<HTMLInputElement>('ev-startTime').value = data.startTime;
  el<HTMLInputElement>('ev-endTime').value = data.endTime;
  el<HTMLInputElement>('ev-location').value = data.location;
  el<HTMLSelectElement>('ev-repeats').value = data.repeats;
  el<HTMLInputElement>('ev-repeatUntil').value = data.repeatUntil;
  el<HTMLSelectElement>('ev-weekday').value = data.weekday;
  el<HTMLSelectElement>('ev-ordinal').value = data.ordinalWeek;
  el<HTMLInputElement>('ev-exceptions').value = data.exceptionDates;
  el<HTMLSelectElement>('ev-status').value = data.status;
  el<HTMLTextAreaElement>('ev-cancelNotice').value = data.cancellationNotice;
  el<HTMLInputElement>('ev-sourceUrl').value = data.sourceUrl;
  el<HTMLSelectElement>('ev-sourceType').value = data.sourceType;
  el<HTMLSelectElement>('ev-verification').value = data.verificationStatus;
  el<HTMLInputElement>('ev-verifiedDate').value = data.verifiedDate;
  syncTimeFields();
  syncRepeatFields();
  syncConditionalLabels();
}

function syncTimeFields() {
  const known = el<HTMLInputElement>('ev-timeKnown').checked;
  el<HTMLInputElement>('ev-startTime').disabled = !known;
  el<HTMLInputElement>('ev-endTime').disabled = !known;
}

function syncRepeatFields() {
  const repeats = el<HTMLSelectElement>('ev-repeats').value;
  const recurring = repeats !== 'none';
  const ordinal = repeats === 'monthly-weekday';
  el<HTMLInputElement>('ev-repeatUntil').disabled = !recurring;
  el<HTMLSelectElement>('ev-weekday').disabled = !ordinal;
  el<HTMLSelectElement>('ev-ordinal').disabled = !ordinal;
}

function syncConditionalLabels() {
  const timeKnown = el<HTMLInputElement>('ev-timeKnown').checked;
  const repeats = el<HTMLSelectElement>('ev-repeats').value;
  const status = el<HTMLSelectElement>('ev-status').value;
  const verification = el<HTMLSelectElement>('ev-verification').value;
  const origin = el<HTMLSelectElement>('ev-origin').value;
  const category = el<HTMLSelectElement>('ev-category').value;
  const official = origin === 'lodge-official' || category === 'official';
  const publicStatus = status === 'published' || status === 'cancelled';

  setRequired('ev-startTime', 'ev-startTime-label', timeKnown);
  setRequired('ev-repeatUntil', 'ev-repeatUntil-label', repeats !== 'none');
  setRequired('ev-weekday', 'ev-weekday-label', repeats === 'monthly-weekday');
  setRequired('ev-ordinal', 'ev-ordinal-label', repeats === 'monthly-weekday');
  setRequired(
    'ev-verifiedDate',
    'ev-verifiedDate-label',
    verification === 'verified' || (publicStatus && official),
  );
  setRequired('ev-sourceUrl', 'ev-sourceUrl-label', publicStatus && official);
  setRequired('ev-cancelNotice', 'ev-cancelNotice-label', status === 'cancelled');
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

function setStatus(message: string, isError = false) {
  const node = el<HTMLElement>('calendar-admin-status');
  node.textContent = message;
  node.classList.toggle('text-red-800', isError);
  node.classList.toggle('dark:text-red-200', isError);
}

function setBulkStatus(message: string, isError = false) {
  const node = el<HTMLElement>('bulk-status');
  node.textContent = message;
  node.classList.toggle('text-red-800', isError);
  node.classList.toggle('dark:text-red-200', isError);
}

function previewText(data: ReturnType<typeof readForm>): string {
  const when = data.timeKnown && data.startTime ? `${data.startDate} ${data.startTime}` : `${data.startDate} (time not stated)`;
  const cadence =
    data.repeats === 'monthly-weekday'
      ? `monthly on the ${data.ordinalWeek === -1 ? 'last' : data.ordinalWeek}${['', 'st', 'nd', 'rd', 'th'][Number(data.ordinalWeek)] ?? 'th'} ${weekdayLabels[Number(data.weekday)]}`
      : data.repeats;
  return [
    data.title,
    data.description,
    `Category: ${data.category} · Origin: ${data.origin}`,
    `When: ${when} ${EVENT_TIMEZONE}`,
    data.location ? `Where: ${data.location}` : null,
    `Repeats: ${cadence}${data.repeatUntil ? ` through ${data.repeatUntil}` : ''}`,
    data.exceptionDates.length ? `Exceptions: ${data.exceptionDates.join(', ')}` : null,
    `Status: ${data.status} · Verification: ${data.verificationStatus}`,
    data.sourceUrl ? `Source: ${data.sourceUrl}` : null,
    data.status === 'cancelled' ? `Cancellation: ${data.cancellationNotice}` : null,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function renderEventList(events: CalendarEventDoc[], selectedId: string | null, selectedIds: Set<string>) {
  const list = el<HTMLElement>('calendar-event-list');
  list.replaceChildren();
  if (events.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'text-muted dark:text-mist';
    empty.textContent = 'No Firestore events yet.';
    list.appendChild(empty);
    return;
  }
  for (const event of events) {
    const row = document.createElement('div');
    const active = event.id === selectedId ? 'border-navy-800 dark:border-sand' : 'border-line dark:border-line-dark';
    row.className = `flex items-start gap-2 rounded-lg border ${active} p-2`;

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'mt-1 h-5 w-5 shrink-0';
    check.setAttribute('data-bulk-id', event.id);
    check.checked = selectedIds.has(event.id);
    check.setAttribute('aria-label', `Select ${event.title}`);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary min-w-0 flex-1 !justify-start text-left';
    button.setAttribute('data-event-id', event.id);
    const title = document.createElement('span');
    title.className = 'font-bold text-navy-900 dark:text-fog';
    title.textContent = event.title;
    const meta = document.createElement('span');
    meta.className = 'mt-1 block text-sm font-normal text-muted dark:text-mist';
    meta.textContent = `${event.startDate} · ${event.status} · ${event.origin}`;
    button.appendChild(title);
    button.appendChild(meta);

    row.appendChild(check);
    row.appendChild(button);
    list.appendChild(row);
  }
}

async function refreshList(selectedId: string | null, selectedIds: Set<string>) {
  const events = await listManagedCalendarEvents();
  renderEventList(events, selectedId, selectedIds);
  return events;
}

async function refreshAudits(eventId: string | null) {
  const box = el<HTMLElement>('calendar-audit-list');
  box.replaceChildren();
  if (!eventId) {
    const hint = document.createElement('p');
    hint.className = 'text-muted dark:text-mist';
    hint.textContent = 'Select an event to see its audit history.';
    box.appendChild(hint);
    return;
  }
  const audits = await listEventAudits(eventId);
  if (audits.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'text-muted dark:text-mist';
    empty.textContent = 'No audit entries yet.';
    box.appendChild(empty);
    return;
  }
  const list = document.createElement('ul');
  list.className = 'grid gap-2';
  for (const audit of audits) {
    const row = audit as { summary?: string; action?: string; byUid?: string };
    const item = document.createElement('li');
    item.className = 'rounded-lg border border-line p-3 text-sm dark:border-line-dark';
    const strong = document.createElement('strong');
    strong.textContent = row.action ?? 'change';
    item.appendChild(strong);
    item.appendChild(document.createTextNode(` — ${row.summary ?? ''} `));
    const uid = document.createElement('span');
    uid.className = 'text-muted dark:text-mist';
    uid.textContent = `(uid ${row.byUid ?? 'unknown'})`;
    item.appendChild(uid);
    list.appendChild(item);
  }
  box.appendChild(list);
}

function validateForm(payload: ReturnType<typeof readForm>) {
  const result = calendarEventInputSchema.safeParse(payload);
  if (result.success) return { ok: true as const, data: result.data };
  return { ok: false as const, error: result.error };
}

function collectSelectedIds(): string[] {
  return [...document.querySelectorAll<HTMLInputElement>('[data-bulk-id]:checked')].map(
    (input) => input.getAttribute('data-bulk-id')!,
  );
}

function renderCsvPreview(preview: CalendarCsvPreview, stateRows: CalendarCsvPreviewRow[]) {
  const wrap = el<HTMLElement>('csv-import-preview');
  const tableHost = el<HTMLElement>('csv-import-table');
  wrap.classList.remove('hidden');
  tableHost.replaceChildren();

  if (preview.headerErrors.length) {
    const errors = document.createElement('ul');
    errors.className = 'mb-3 list-disc pl-5 text-sm text-red-800 dark:text-red-200';
    for (const message of preview.headerErrors) {
      const item = document.createElement('li');
      item.textContent = message;
      errors.appendChild(item);
    }
    tableHost.appendChild(errors);
  }

  if (stateRows.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'text-sm text-muted dark:text-mist';
    empty.textContent = 'No data rows found.';
    tableHost.appendChild(empty);
    return;
  }

  const table = document.createElement('table');
  table.className = 'w-full min-w-[40rem] border-collapse text-left text-sm';
  const thead = document.createElement('thead');
  thead.innerHTML =
    '<tr><th scope="col">Include</th><th scope="col">Row</th><th scope="col">Operation</th><th scope="col">Title</th><th scope="col">Issues</th></tr>';
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  for (const row of stateRows) {
    const tr = document.createElement('tr');
    tr.className = 'border-t border-line align-top dark:border-line-dark';
    const includeTd = document.createElement('td');
    includeTd.className = 'py-2 pr-2';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'h-5 w-5';
    checkbox.checked = row.included;
    checkbox.disabled = row.fieldErrors.length > 0;
    checkbox.setAttribute('data-csv-row', String(row.rowNumber));
    checkbox.setAttribute('aria-label', `Include row ${row.rowNumber}`);
    includeTd.appendChild(checkbox);

    const rowTd = document.createElement('td');
    rowTd.className = 'py-2 pr-2';
    rowTd.textContent = String(row.rowNumber);

    const opTd = document.createElement('td');
    opTd.className = 'py-2 pr-2';
    opTd.textContent = row.operation + (row.touchesPublic ? ' (public)' : '');

    const titleTd = document.createElement('td');
    titleTd.className = 'py-2 pr-2';
    titleTd.textContent = `${row.title} · ${row.startDate || 'no date'}`;

    const issuesTd = document.createElement('td');
    issuesTd.className = 'py-2';
    const bits = [
      ...row.fieldErrors.map((error) => `${error.field}: ${error.message}`),
      ...row.warnings,
    ];
    issuesTd.textContent = bits.length ? bits.join(' · ') : 'Ready';

    tr.append(includeTd, rowTd, opTd, titleTd, issuesTd);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  tableHost.appendChild(table);
}

async function afterSuccessfulCommit(
  message: string,
  selectedId: string | null,
  selectedIds: Set<string>,
): Promise<CalendarEventDoc[] | null> {
  try {
    const events = await refreshList(selectedId, selectedIds);
    await refreshAudits(selectedId);
    setStatus(message);
    notify(message, 'success');
    return events;
  } catch (error) {
    const detail = humanizeError(error);
    setStatus(
      `${message} The list or audit history could not refresh (${detail}). Do not save again — the write already succeeded.`,
      true,
    );
    notify('Saved, but the list could not refresh. Do not duplicate the save.', 'error');
    return null;
  }
}

export function initAdminCalendarPage() {
  let started = false;
  subscribeToAuthSession((session) => {
    const ready = document.querySelector('[data-admin-ready]');
    if (!(ready instanceof HTMLElement) || ready.hidden) return;
    if (!session.user || !session.profile || !canManageCalendarEvents(session.profile.role as SiteRole)) {
      setStatus('Calendar management requires an event publisher or administrator role, with Firebase configured.', true);
      return;
    }
    if (!calendarMutationsAllowed()) {
      setStatus(
        'Calendar writes are disabled on Hosting preview domains. Use Auth/Firestore emulators for write testing.',
        true,
      );
      return;
    }
    if (started) return;
    started = true;

    let selectedId: string | null = null;
    const selectedIds = new Set<string>();
    let cachedEvents: CalendarEventDoc[] = [];
    let csvPreview: CalendarCsvPreview | null = null;
    let csvRows: CalendarCsvPreviewRow[] = [];
    const uid = session.user.uid;
    const opLock = new OperationLock();
    const form = el<HTMLFormElement>('calendar-event-form');
    const formUi = new FormController({
      form,
      summary: el<HTMLElement>('calendar-form-summary'),
      fieldMap,
      snapshot: () => JSON.stringify(readForm()),
      revalidate: () => {
        const checked = validateForm(readForm());
        return checked.ok ? [] : fieldErrorsFromZod(checked.error);
      },
    });
    const releaseUnload = formUi.guardUnload(true);

    const saveAction = createAsyncAction(el<HTMLButtonElement>('ev-save'), { busy: 'Saving…' }, opLock);
    const publishAction = createAsyncAction(el<HTMLButtonElement>('ev-publish'), { busy: 'Publishing…' }, opLock);
    const cancelAction = createAsyncAction(el<HTMLButtonElement>('ev-cancel'), { busy: 'Cancelling…' }, opLock);
    const archiveAction = createAsyncAction(el<HTMLButtonElement>('ev-archive'), { busy: 'Archiving…' }, opLock);
    const bulkPublishAction = createAsyncAction(el<HTMLButtonElement>('bulk-publish'), { busy: 'Publishing…' }, opLock);
    const bulkCancelAction = createAsyncAction(el<HTMLButtonElement>('bulk-cancel'), { busy: 'Cancelling…' }, opLock);
    const bulkArchiveAction = createAsyncAction(el<HTMLButtonElement>('bulk-archive'), { busy: 'Archiving…' }, opLock);
    const csvImportAction = createAsyncAction(
      el<HTMLButtonElement>('csv-import-confirm'),
      { busy: 'Importing…' },
      opLock,
    );

    const syncAll = () => {
      syncTimeFields();
      syncRepeatFields();
      syncConditionalLabels();
    };

    const setControlsBusy = (busy: boolean) => {
      for (const id of [
        'ev-new',
        'ev-preview',
        'ev-save',
        'ev-publish',
        'ev-cancel',
        'ev-archive',
        'csv-template',
        'csv-export',
        'bulk-publish',
        'bulk-cancel',
        'bulk-archive',
        'csv-import-confirm',
        'csv-import-dismiss',
      ]) {
        const node = document.getElementById(id);
        if (node instanceof HTMLButtonElement) node.disabled = busy || node.classList.contains('is-loading');
      }
      const file = document.getElementById('csv-import-file');
      if (file instanceof HTMLInputElement) file.disabled = busy;
      for (const check of document.querySelectorAll<HTMLInputElement>('[data-bulk-id]')) {
        check.disabled = busy;
      }
      for (const button of document.querySelectorAll<HTMLButtonElement>('[data-event-id]')) {
        button.disabled = busy;
      }
    };

    opLock.subscribe(setControlsBusy);

    el<HTMLInputElement>('ev-timeKnown').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-repeats').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-status').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-verification').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-origin').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-category').addEventListener('change', syncAll);

    el<HTMLElement>('calendar-event-list').addEventListener('change', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || !target.hasAttribute('data-bulk-id')) return;
      if (opLock.isBusy) {
        target.checked = !target.checked;
        return;
      }
      const id = target.getAttribute('data-bulk-id');
      if (!id) return;
      if (target.checked) selectedIds.add(id);
      else selectedIds.delete(id);
    });

    el<HTMLElement>('calendar-event-list').addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest('[data-bulk-id]')) return;
      const button = target.closest('[data-event-id]');
      if (!(button instanceof HTMLElement)) return;
      void opLock.run(async () => {
        if (formUi.isDirty() && !window.confirm('Discard unsaved changes to this event?')) return;
        selectedId = button.getAttribute('data-event-id');
        if (!selectedId) return;
        const doc = await getCalendarEvent(selectedId);
        fillForm(doc);
        formUi.clearErrors();
        formUi.markClean();
        try {
          cachedEvents = await refreshList(selectedId, selectedIds);
          await refreshAudits(selectedId);
        } catch (error) {
          setStatus(`Loaded editor, but refresh failed: ${humanizeError(error)}`, true);
          return;
        }
        setStatus(`Editing “${doc?.title ?? selectedId}”.`);
      });
    });

    el<HTMLButtonElement>('ev-new').addEventListener('click', () => {
      void opLock.run(async () => {
        if (formUi.isDirty() && !window.confirm('Discard unsaved changes to this event?')) return;
        selectedId = null;
        fillForm(null);
        formUi.clearErrors();
        formUi.markClean();
        await refreshAudits(null);
        setStatus('New event draft.');
      });
    });

    el<HTMLButtonElement>('ev-preview').addEventListener('click', () => {
      el<HTMLElement>('calendar-preview').textContent = previewText(readForm());
    });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void saveAction.run(async () => {
        const payload = readForm();
        const checked = validateForm(payload);
        if (!checked.ok) {
          formUi.showFieldErrors(fieldErrorsFromZod(checked.error));
          setStatus('Please fix the highlighted fields.', true);
          notify('Please fix the highlighted fields.', 'error');
          return;
        }
        try {
          const saved = selectedId
            ? await updateCalendarEvent(selectedId, checked.data, uid)
            : await createCalendarEvent(checked.data, uid);
          selectedId = saved.id;
          fillForm(saved);
          formUi.clearErrors();
          formUi.markClean();
          const refreshed = await afterSuccessfulCommit(
            `Saved “${saved.title}” (${saved.status}).`,
            selectedId,
            selectedIds,
          );
          if (refreshed) cachedEvents = refreshed;
        } catch (error) {
          if (error instanceof ZodError) formUi.showFieldErrors(fieldErrorsFromZod(error));
          else formUi.showFailure(error);
          setStatus(humanizeError(error), true);
          notify(humanizeError(error), 'error');
        }
      });
    });

    el<HTMLButtonElement>('ev-publish').addEventListener('click', async () => {
      if (!selectedId) {
        setStatus('Save the event before publishing.', true);
        notify('Save the event before publishing.', 'error');
        return;
      }
      await publishAction.run(async () => {
        const payload = { ...readForm(), status: 'published' as const };
        const checked = validateForm(payload);
        if (!checked.ok) {
          formUi.showFieldErrors(fieldErrorsFromZod(checked.error));
          setStatus('Please fix the highlighted fields before publishing.', true);
          notify('Please fix the highlighted fields before publishing.', 'error');
          return;
        }
        try {
          const saved = await updateCalendarEvent(selectedId!, checked.data, uid);
          fillForm(saved);
          formUi.clearErrors();
          formUi.markClean();
          const refreshed = await afterSuccessfulCommit(`Published “${saved.title}”.`, selectedId, selectedIds);
          if (refreshed) cachedEvents = refreshed;
        } catch (error) {
          if (error instanceof ZodError) formUi.showFieldErrors(fieldErrorsFromZod(error));
          else formUi.showFailure(error);
          setStatus(humanizeError(error), true);
          notify(humanizeError(error), 'error');
        }
      });
    });

    el<HTMLButtonElement>('ev-cancel').addEventListener('click', async () => {
      if (!selectedId) {
        setStatus('Save the event before cancelling.', true);
        notify('Save the event before cancelling.', 'error');
        return;
      }
      if (formUi.isDirty() && !window.confirm('You have unsaved changes. Cancel this event anyway?')) return;
      await cancelAction.run(async () => {
        const notice = el<HTMLTextAreaElement>('ev-cancelNotice').value || 'This event has been cancelled.';
        try {
          const saved = await setCalendarEventStatus(selectedId!, 'cancelled', uid, { cancellationNotice: notice });
          fillForm(saved);
          formUi.clearErrors();
          formUi.markClean();
          const refreshed = await afterSuccessfulCommit(`Cancelled “${saved.title}”.`, selectedId, selectedIds);
          if (refreshed) cachedEvents = refreshed;
        } catch (error) {
          if (error instanceof ZodError) formUi.showFieldErrors(fieldErrorsFromZod(error));
          else formUi.showFailure(error);
          setStatus(humanizeError(error), true);
          notify(humanizeError(error), 'error');
        }
      });
    });

    el<HTMLButtonElement>('ev-archive').addEventListener('click', async () => {
      if (!selectedId) {
        setStatus('Save the event before archiving.', true);
        notify('Save the event before archiving.', 'error');
        return;
      }
      if (formUi.isDirty() && !window.confirm('You have unsaved changes. Archive this event anyway?')) return;
      await archiveAction.run(async () => {
        try {
          const saved = await setCalendarEventStatus(selectedId!, 'archived', uid);
          fillForm(saved);
          formUi.clearErrors();
          formUi.markClean();
          const refreshed = await afterSuccessfulCommit(`Archived “${saved.title}”.`, selectedId, selectedIds);
          if (refreshed) cachedEvents = refreshed;
        } catch (error) {
          if (error instanceof ZodError) formUi.showFieldErrors(fieldErrorsFromZod(error));
          else formUi.showFailure(error);
          setStatus(humanizeError(error), true);
          notify(humanizeError(error), 'error');
        }
      });
    });

    el<HTMLButtonElement>('csv-template').addEventListener('click', () => {
      downloadTextFile('1907-calendar-template.csv', buildCalendarCsvTemplate());
      setBulkStatus('Downloaded CSV template with labeled examples (not production events).');
      notify('CSV template downloaded.', 'success');
    });

    el<HTMLButtonElement>('csv-export').addEventListener('click', () => {
      void opLock.run(async () => {
        cachedEvents = await listManagedCalendarEvents();
        downloadTextFile('1907-calendar-export.csv', eventsToCsv(cachedEvents));
        setBulkStatus(`Exported ${cachedEvents.length} event(s).`);
        notify('Calendar CSV exported.', 'success');
      });
    });

    el<HTMLInputElement>('csv-import-file').addEventListener('change', async (event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      const text = await file.text();
      cachedEvents = await listManagedCalendarEvents();
      csvPreview = previewCalendarCsv(text, cachedEvents);
      csvRows = csvPreview.rows.map((row) => ({ ...row }));
      renderCsvPreview(csvPreview, csvRows);
      const ready = csvRows.filter((row) => row.included).length;
      const blocked = csvRows.length - ready;
      setBulkStatus(
        csvPreview.headerErrors.length
          ? csvPreview.headerErrors.join(' ')
          : `Preview ready: ${ready} includable, ${blocked} need attention.`,
        Boolean(csvPreview.headerErrors.length),
      );
    });

    el<HTMLElement>('csv-import-table').addEventListener('change', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || !target.hasAttribute('data-csv-row')) return;
      const rowNumber = Number(target.getAttribute('data-csv-row'));
      const row = csvRows.find((item) => item.rowNumber === rowNumber);
      if (!row || row.fieldErrors.length) {
        target.checked = false;
        return;
      }
      row.included = target.checked;
    });

    el<HTMLButtonElement>('csv-import-dismiss').addEventListener('click', () => {
      csvPreview = null;
      csvRows = [];
      el<HTMLElement>('csv-import-preview').classList.add('hidden');
      el<HTMLElement>('csv-import-table').replaceChildren();
      el<HTMLInputElement>('csv-confirm-public').checked = false;
      setBulkStatus('Import preview dismissed.');
    });

    el<HTMLButtonElement>('csv-import-confirm').addEventListener('click', () => {
      void csvImportAction.run(async () => {
        if (!csvRows.length) {
          setBulkStatus('Load a CSV preview first.', true);
          return;
        }
        const confirmPublic = el<HTMLInputElement>('csv-confirm-public').checked;
        const publicUpdates = csvRows.filter((row) => row.included && row.touchesPublic);
        if (publicUpdates.length && !confirmPublic) {
          setBulkStatus('Confirm public event updates before importing those rows.', true);
          notify('Confirm public updates before importing.', 'error');
          return;
        }
        const result = await runBoundedImport(csvRows, {
          uid,
          confirmPublicUpdates: confirmPublic,
          createEvent: createCalendarEvent,
          updateEvent: updateCalendarEvent,
          onProgress: (done, total, rowNumber) => {
            setBulkStatus(`Importing row ${rowNumber} (${done}/${total})…`);
          },
        });
        for (const item of result.results) {
          if (!item.ok || item.skipped) continue;
          const row = csvRows.find((entry) => entry.rowNumber === item.rowNumber);
          if (row) {
            row.included = false;
            row.operation = 'skip';
            row.warnings = [...row.warnings, `Imported as ${item.eventId ?? 'event'}.`];
          }
        }
        if (csvPreview) renderCsvPreview(csvPreview, csvRows);
        try {
          cachedEvents = await refreshList(selectedId, selectedIds);
        } catch {
          // Commit counts still stand.
        }
        const summary = `Import finished: ${result.succeeded} succeeded, ${result.skipped} skipped, ${result.failed} failed.`;
        setBulkStatus(summary, result.failed > 0);
        notify(summary, result.failed > 0 ? 'error' : 'success');
      });
    });

    const runBulkStatus = async (
      action: ReturnType<typeof createAsyncAction>,
      nextStatus: 'published' | 'cancelled' | 'archived',
      label: string,
    ) => {
      await action.run(async () => {
        if (formUi.isDirty() && !window.confirm(`You have unsaved form changes. Continue ${label} on selected events?`)) {
          return;
        }
        const ids = collectSelectedIds();
        if (ids.length === 0) {
          setBulkStatus(`Select at least one event to ${label}.`, true);
          notify(`Select events to ${label}.`, 'error');
          return;
        }
        if (nextStatus === 'published') {
          const drafts = cachedEvents.filter((event) => ids.includes(event.id) && event.status === 'draft');
          if (drafts.length === 0) {
            setBulkStatus('No selected drafts to publish.', true);
            return;
          }
          let ok = 0;
          let failed = 0;
          for (const event of drafts) {
            try {
              const payload = {
                title: event.title,
                description: event.description,
                category: event.category,
                origin: event.origin,
                startDate: event.startDate,
                endDate: event.endDate ?? null,
                timeKnown: event.timeKnown,
                startTime: event.startTime ?? null,
                endTime: event.endTime ?? null,
                location: event.location ?? null,
                timezone: event.timezone,
                repeats: event.repeats,
                repeatUntil: event.repeatUntil ?? null,
                weekday: event.weekday ?? null,
                ordinalWeek: event.ordinalWeek ?? null,
                exceptionDates: event.exceptionDates ?? [],
                status: 'published' as const,
                cancellationNotice: event.cancellationNotice ?? null,
                demonstration: false as const,
                sourceUrl: event.sourceUrl ?? null,
                sourceType: event.sourceType ?? null,
                verificationStatus: event.verificationStatus,
                verifiedDate: event.verifiedDate ?? null,
              };
              const checked = calendarEventInputSchema.safeParse(payload);
              if (!checked.success) {
                failed += 1;
                continue;
              }
              await updateCalendarEvent(event.id, checked.data, uid);
              ok += 1;
            } catch {
              failed += 1;
            }
          }
          cachedEvents = await refreshList(selectedId, selectedIds);
          setBulkStatus(`Bulk publish: ${ok} succeeded, ${failed} failed.`);
          notify(`Published ${ok} draft(s).`, failed ? 'error' : 'success');
          return;
        }

        let ok = 0;
        let failed = 0;
        for (const id of ids) {
          try {
            if (nextStatus === 'cancelled') {
              await setCalendarEventStatus(id, 'cancelled', uid, {
                cancellationNotice: 'This event has been cancelled.',
              });
            } else {
              await setCalendarEventStatus(id, 'archived', uid);
            }
            ok += 1;
          } catch {
            failed += 1;
          }
        }
        cachedEvents = await refreshList(selectedId, selectedIds);
        setBulkStatus(`Bulk ${label}: ${ok} succeeded, ${failed} failed.`);
        notify(`${label} finished for ${ok} event(s).`, failed ? 'error' : 'success');
      });
    };

    el<HTMLButtonElement>('bulk-publish').addEventListener('click', () => {
      void runBulkStatus(bulkPublishAction, 'published', 'publish');
    });
    el<HTMLButtonElement>('bulk-cancel').addEventListener('click', () => {
      void runBulkStatus(bulkCancelAction, 'cancelled', 'cancel');
    });
    el<HTMLButtonElement>('bulk-archive').addEventListener('click', () => {
      void runBulkStatus(bulkArchiveAction, 'archived', 'archive');
    });

    window.addEventListener('pagehide', () => releaseUnload());

    void (async () => {
      fillForm(null);
      formUi.markClean();
      cachedEvents = await refreshList(null, selectedIds);
      await refreshAudits(null);
      setStatus('Ready. Drafts stay private until published.');
    })();
  });
}

if (document.querySelector('[data-admin-calendar]')) {
  initAdminCalendarPage();
}
