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
import {
  EVENT_TIMEZONE,
  eventSourceMediumLabels,
  type CalendarEventDoc,
  type EventSourceMedium,
} from '../lib/events/types';
import {
  calendarEventInputSchema,
  effectiveSourceMedium,
  requiresSourceAttribution,
  todayInEventZone,
} from '../lib/events/validate';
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
import { runBulkFollowUp, StaleEditorGuard } from '../lib/ui/stale-editor';
import { loadLocalGroupOptions, paintGroupOptions } from './group-options';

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
  sourceMedium: 'ev-sourceMedium',
  sourceAttribution: 'ev-sourceAttribution',
  verificationStatus: 'ev-verification',
  verifiedDate: 'ev-verifiedDate',
  groupId: 'ev-groupId',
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
    sourceMedium: 'online',
    sourceAttribution: '',
    verificationStatus: 'unverified',
    verifiedDate: '',
    groupId: '',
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
    sourceMedium: el<HTMLSelectElement>('ev-sourceMedium').value || null,
    sourceAttribution: el<HTMLInputElement>('ev-sourceAttribution').value || null,
    verificationStatus: el<HTMLSelectElement>('ev-verification').value,
    verifiedDate: el<HTMLInputElement>('ev-verifiedDate').value || null,
    groupId: el<HTMLSelectElement>('ev-groupId').value || null,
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
        sourceMedium: effectiveSourceMedium(event),
        sourceAttribution: event.sourceAttribution ?? '',
        verificationStatus: event.verificationStatus,
        verifiedDate: event.verifiedDate ?? '',
        groupId: event.groupId ?? '',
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
  paintOriginalEventLink(data.sourceUrl);
  el<HTMLSelectElement>('ev-sourceType').value = data.sourceType;
  el<HTMLSelectElement>('ev-sourceMedium').value = data.sourceMedium;
  el<HTMLInputElement>('ev-sourceAttribution').value = data.sourceAttribution;
  el<HTMLSelectElement>('ev-verification').value = data.verificationStatus;
  el<HTMLInputElement>('ev-verifiedDate').value = data.verifiedDate;
  autoFilledVerifiedDate = null;
  syncVerifiedDate();
  paintGroupOptions(el<HTMLSelectElement>('ev-groupId'), data.groupId);
  syncTimeFields();
  syncRepeatFields();
  syncConditionalLabels();
}

/** The date this editor session filled in, so it can be withdrawn if the editor changes their mind. */
let autoFilledVerifiedDate: string | null = null;

function syncVerifiedDate() {
  const input = el<HTMLInputElement>('ev-verifiedDate');
  const today = todayInEventZone();
  input.max = today;
  if (el<HTMLSelectElement>('ev-verification').value === 'verified') {
    if (!input.value) {
      input.value = today;
      autoFilledVerifiedDate = today;
    }
  } else if (autoFilledVerifiedDate && input.value === autoFilledVerifiedDate) {
    input.value = '';
    autoFilledVerifiedDate = null;
  }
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
  // Match calendarEventInputSchema: verified, or official publish/cancel, needs an attributed source.
  // An online source needs its link; an offline source or direct confirmation needs a description instead.
  const attributionNeeded = requiresSourceAttribution({ origin, category, status, verificationStatus: verification });
  const online = el<HTMLSelectElement>('ev-sourceMedium').value === 'online';
  const sourceUrlRequired = attributionNeeded && online;

  setRequired('ev-startTime', 'ev-startTime-label', timeKnown);
  setRequired('ev-repeatUntil', 'ev-repeatUntil-label', repeats !== 'none');
  setRequired('ev-weekday', 'ev-weekday-label', repeats === 'monthly-weekday');
  setRequired('ev-ordinal', 'ev-ordinal-label', repeats === 'monthly-weekday');
  setRequired(
    'ev-verifiedDate',
    'ev-verifiedDate-label',
    verification === 'verified' || (publicStatus && official),
  );
  setRequired('ev-sourceUrl', 'ev-sourceUrl-label', sourceUrlRequired);
  setRequired('ev-sourceAttribution', 'ev-sourceAttribution-label', attributionNeeded && !online);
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
    data.sourceMedium && data.sourceMedium in eventSourceMediumLabels
      ? `Source: ${eventSourceMediumLabels[data.sourceMedium as EventSourceMedium]}${data.sourceAttribution ? ` · ${data.sourceAttribution}` : ''}${data.sourceUrl ? ` · ${data.sourceUrl}` : ''}`
      : data.sourceUrl
        ? `Source: ${data.sourceUrl}`
        : null,
    data.status === 'cancelled' ? `Cancellation: ${data.cancellationNotice}` : null,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function publicHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

function paintOriginalEventLink(sourceUrl: string | null | undefined) {
  const link = document.getElementById('ev-source-original');
  if (!(link instanceof HTMLAnchorElement)) return;
  const href = publicHttpUrl(sourceUrl);
  if (!href) {
    link.hidden = true;
    link.removeAttribute('href');
    return;
  }
  link.hidden = false;
  link.href = href;
}

function renderEventList(events: CalendarEventDoc[], selectedId: string | null, selectedIds: Set<string>) {
  const list = el<HTMLElement>('calendar-event-list');
  list.replaceChildren();
  const summary = document.getElementById('calendar-draft-summary');
  const drafts = events.filter((event) => event.status === 'draft');
  if (summary) {
    summary.hidden = drafts.length === 0;
    summary.textContent =
      drafts.length === 1 ? '1 draft is waiting for review.' : `${drafts.length} drafts are waiting for review.`;
  }
  if (events.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'text-muted dark:text-mist';
    empty.textContent = 'No Firestore events yet.';
    list.appendChild(empty);
    return;
  }
  const ordered = [...events].sort((a, b) => {
    if (a.status === 'draft' && b.status !== 'draft') return -1;
    if (b.status === 'draft' && a.status !== 'draft') return 1;
    return 0;
  });
  for (const event of ordered) {
    const row = document.createElement('div');
    const active = event.id === selectedId ? 'border-navy-800 dark:border-sand' : 'border-line dark:border-line-dark';
    const draftMark = event.status === 'draft' ? ' bg-cream dark:bg-night-2' : '';
    row.className = `flex items-start gap-2 rounded-lg border ${active}${draftMark} p-2`;
    if (event.status === 'draft') row.setAttribute('data-pending-draft', 'true');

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
    meta.textContent =
      event.status === 'draft'
        ? `${event.startDate} · Draft waiting for review · ${event.origin}`
        : `${event.startDate} · ${event.status} · ${event.origin}`;
    button.appendChild(title);
    button.appendChild(meta);

    const details = document.createElement('div');
    details.className = 'min-w-0 flex-1';
    details.appendChild(button);
    const sourceHref = publicHttpUrl(event.sourceUrl);
    if (sourceHref) {
      const source = document.createElement('a');
      source.href = sourceHref;
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
      source.className = 'mt-1 inline-flex text-sm font-bold underline-offset-4 hover:underline';
      source.textContent = 'View original event';
      details.appendChild(source);
    }

    row.appendChild(check);
    row.appendChild(details);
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

/** Browser-test hook: hold the next locked mutation until the test releases it. */
async function awaitTestMutationHold(): Promise<void> {
  const hold = (window as Window & { __1907TestHoldAdminMutation?: Promise<void> })
    .__1907TestHoldAdminMutation;
  if (hold) await hold;
}

function collectSelectedIds(): string[] {
  return [...document.querySelectorAll<HTMLInputElement>('[data-bulk-id]:checked')].map(
    (input) => input.getAttribute('data-bulk-id')!,
  );
}

function renderCsvPreview(
  preview: CalendarCsvPreview,
  stateRows: CalendarCsvPreviewRow[],
  options: { selectionLocked?: boolean } = {},
) {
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

  if (preview.headerWarnings.length) {
    const warnings = document.createElement('ul');
    warnings.className = 'mb-3 list-disc pl-5 text-sm text-muted dark:text-mist';
    for (const message of preview.headerWarnings) {
      const item = document.createElement('li');
      item.textContent = message;
      warnings.appendChild(item);
    }
    tableHost.appendChild(warnings);
  }

  if (stateRows.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'text-sm text-muted dark:text-mist';
    empty.textContent = preview.headerErrors.length
      ? 'Fix the CSV structure and load the file again.'
      : 'No data rows found.';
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
    checkbox.checked = row.included && !row.imported;
    checkbox.disabled =
      Boolean(options.selectionLocked) ||
      row.imported ||
      row.fieldErrors.length > 0 ||
      !row.payload;
    checkbox.setAttribute('data-csv-row', String(row.rowNumber));
    checkbox.setAttribute('aria-label', `Include row ${row.rowNumber}`);
    includeTd.appendChild(checkbox);

    const rowTd = document.createElement('td');
    rowTd.className = 'py-2 pr-2';
    rowTd.textContent = String(row.rowNumber);

    const opTd = document.createElement('td');
    opTd.className = 'py-2 pr-2';
    opTd.textContent =
      (row.imported ? 'imported' : row.operation) + (row.touchesPublic ? ' (public)' : '');

    const titleTd = document.createElement('td');
    titleTd.className = 'py-2 pr-2';
    titleTd.textContent = `${row.title} · ${row.startDate || 'no date'}`;

    const issuesTd = document.createElement('td');
    issuesTd.className = 'py-2';
    const bits = [
      ...row.fieldErrors.map((error) => `${error.field}: ${error.message}`),
      ...row.warnings,
      ...(row.importError ? [`Import failed: ${row.importError}`] : []),
      ...(row.imported ? ['Imported — excluded from retry.'] : []),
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
    const staleEditor = new StaleEditorGuard();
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
      for (const check of document.querySelectorAll<HTMLInputElement>('[data-csv-row]')) {
        if (busy) {
          check.disabled = true;
          continue;
        }
        const rowNumber = Number(check.getAttribute('data-csv-row'));
        const row = csvRows.find((item) => item.rowNumber === rowNumber);
        check.disabled = !row || row.imported || row.fieldErrors.length > 0 || !row.payload;
      }
      for (const button of document.querySelectorAll<HTMLButtonElement>('[data-event-id]')) {
        button.disabled = busy;
      }
    };

    opLock.subscribe(setControlsBusy);

    el<HTMLInputElement>('ev-timeKnown').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-repeats').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-status').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-verification').addEventListener('change', () => {
      syncVerifiedDate();
      syncAll();
    });
    el<HTMLSelectElement>('ev-origin').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-category').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-sourceMedium').addEventListener('change', syncAll);
    el<HTMLInputElement>('ev-sourceUrl').addEventListener('input', () => {
      paintOriginalEventLink(el<HTMLInputElement>('ev-sourceUrl').value);
    });
    void loadLocalGroupOptions(el<HTMLSelectElement>('ev-groupId'));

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
        const requestedId = button.getAttribute('data-event-id');
        if (!requestedId) return;
        if (formUi.isDirty() && !window.confirm('Discard unsaved changes to this event?')) return;

        let doc: CalendarEventDoc | null;
        try {
          doc = await getCalendarEvent(requestedId);
        } catch (error) {
          setStatus(
            `Could not load that event (${humanizeError(error)}). Your previous selection and edits are unchanged.`,
            true,
          );
          notify('Could not load the selected event. Previous selection kept.', 'error');
          return;
        }
        if (!doc) {
          setStatus(
            'That event was not found. Your previous selection and edits are unchanged. Refresh the list and try again.',
            true,
          );
          notify('Event not found. Previous selection kept.', 'error');
          try {
            cachedEvents = await refreshList(selectedId, selectedIds);
          } catch {
            // Keep prior list if refresh also fails.
          }
          return;
        }

        selectedId = requestedId;
        fillForm(doc);
        formUi.clearErrors();
        formUi.markClean();
        staleEditor.clear();
        try {
          cachedEvents = await refreshList(selectedId, selectedIds);
          await refreshAudits(selectedId);
        } catch (error) {
          setStatus(
            `Editing “${doc.title}”, but the list or audit history could not refresh (${humanizeError(error)}).`,
            true,
          );
          return;
        }
        setStatus(`Editing “${doc.title}”.`);
      });
    });

    el<HTMLButtonElement>('ev-new').addEventListener('click', () => {
      void opLock.run(async () => {
        if (formUi.isDirty() && !window.confirm('Discard unsaved changes to this event?')) return;
        selectedId = null;
        fillForm(null);
        formUi.clearErrors();
        formUi.markClean();
        staleEditor.clear();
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
        await awaitTestMutationHold();
        if (staleEditor.needsReconcile) {
          setStatus(staleEditor.blockMessage(), true);
          notify(staleEditor.blockMessage(), 'error');
          return;
        }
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
          staleEditor.clear();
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
      // Do not clobber an in-flight Save status with an early publish hint.
      if (opLock.isBusy) return;
      if (staleEditor.needsReconcile) {
        setStatus(staleEditor.blockMessage(), true);
        notify(staleEditor.blockMessage(), 'error');
        return;
      }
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
          staleEditor.clear();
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
      if (opLock.isBusy) return;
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
          staleEditor.clear();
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
      if (opLock.isBusy) return;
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
          staleEditor.clear();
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

    const resetPublicConfirm = () => {
      el<HTMLInputElement>('csv-confirm-public').checked = false;
    };

    const reconcileEditorAfterBulk = async (changedIds: string[]) => {
      if (!selectedId || !changedIds.includes(selectedId)) return;
      if (formUi.isDirty()) {
        const reload = window.confirm(
          'A bulk action changed the event open in the editor. Reload the editor and discard unsaved edits?',
        );
        if (!reload) {
          staleEditor.markStale();
          setStatus(staleEditor.blockMessage(), true);
          notify(staleEditor.blockMessage(), 'error');
          return;
        }
      }
      try {
        const doc = await getCalendarEvent(selectedId);
        if (!doc) {
          selectedId = null;
          fillForm(null);
          formUi.clearErrors();
          formUi.markClean();
          staleEditor.clear();
          await refreshAudits(null);
          setStatus('The selected event is no longer available after the bulk action.');
          return;
        }
        fillForm(doc);
        formUi.clearErrors();
        formUi.markClean();
        staleEditor.clear();
        try {
          await refreshAudits(selectedId);
        } catch {
          // Editor values are reconciled even if audits cannot refresh.
        }
        setStatus(`Editor reloaded “${doc.title}” after the bulk action.`);
      } catch (error) {
        staleEditor.markStale();
        setStatus(
          `${staleEditor.blockMessage()} Reload failed (${humanizeError(error)}).`,
          true,
        );
        notify(staleEditor.blockMessage(), 'error');
      }
    };

    el<HTMLButtonElement>('csv-export').addEventListener('click', () => {
      void opLock.run(async () => {
        try {
          cachedEvents = await listManagedCalendarEvents();
          downloadTextFile('1907-calendar-export.csv', eventsToCsv(cachedEvents));
          setBulkStatus(`Exported ${cachedEvents.length} event(s).`);
          notify('Calendar CSV exported.', 'success');
        } catch (error) {
          setBulkStatus(`Export failed: ${humanizeError(error)}`, true);
          notify(humanizeError(error), 'error');
        }
      });
    });

    el<HTMLInputElement>('csv-import-file').addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      void opLock.run(async () => {
        resetPublicConfirm();
        let text: string;
        try {
          text = await file.text();
        } catch (error) {
          setBulkStatus(`Could not read that CSV file (${humanizeError(error)}).`, true);
          notify('Could not read the CSV file.', 'error');
          return;
        }
        try {
          cachedEvents = await listManagedCalendarEvents();
        } catch (error) {
          setBulkStatus(
            `Could not load existing events for duplicate checks (${humanizeError(error)}).`,
            true,
          );
          notify('Could not load existing events for import preview.', 'error');
          return;
        }
        csvPreview = previewCalendarCsv(text, cachedEvents);
        csvRows = csvPreview.rows.map((row) => ({ ...row }));
        renderCsvPreview(csvPreview, csvRows);
        const ready = csvRows.filter((row) => row.included && !row.imported).length;
        const blocked = csvRows.length - ready;
        const structural = csvPreview.headerErrors.length
          ? csvPreview.headerErrors.join(' ')
          : csvPreview.headerWarnings.length
            ? `${csvPreview.headerWarnings.join(' ')} Preview ready: ${ready} includable, ${blocked} need attention.`
            : `Preview ready: ${ready} includable, ${blocked} need attention.`;
        setBulkStatus(structural, Boolean(csvPreview.headerErrors.length));
      });
    });

    el<HTMLElement>('csv-import-table').addEventListener('change', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || !target.hasAttribute('data-csv-row')) return;
      if (opLock.isBusy) {
        target.checked = !target.checked;
        return;
      }
      const rowNumber = Number(target.getAttribute('data-csv-row'));
      const row = csvRows.find((item) => item.rowNumber === rowNumber);
      if (!row || row.imported || row.fieldErrors.length || !row.payload) {
        target.checked = false;
        return;
      }
      row.included = target.checked;
      row.importError = undefined;
      resetPublicConfirm();
    });

    el<HTMLButtonElement>('csv-import-dismiss').addEventListener('click', () => {
      if (opLock.isBusy) return;
      csvPreview = null;
      csvRows = [];
      el<HTMLElement>('csv-import-preview').classList.add('hidden');
      el<HTMLElement>('csv-import-table').replaceChildren();
      resetPublicConfirm();
      setBulkStatus('Import preview dismissed.');
    });

    el<HTMLButtonElement>('csv-import-confirm').addEventListener('click', () => {
      void csvImportAction.run(async () => {
        if (!csvRows.length) {
          setBulkStatus('Load a CSV preview first.', true);
          return;
        }
        if (csvPreview?.headerErrors.length) {
          setBulkStatus(csvPreview.headerErrors.join(' '), true);
          return;
        }
        const confirmPublic = el<HTMLInputElement>('csv-confirm-public').checked;
        const publicUpdates = csvRows.filter(
          (row) => row.included && !row.imported && row.touchesPublic,
        );
        if (publicUpdates.length && !confirmPublic) {
          setBulkStatus('Confirm public event updates before importing those rows.', true);
          notify('Confirm public updates before importing.', 'error');
          return;
        }
        if (csvPreview) renderCsvPreview(csvPreview, csvRows, { selectionLocked: true });
        const result = await runBoundedImport(csvRows, {
          uid,
          confirmPublicUpdates: confirmPublic,
          createEvent: createCalendarEvent,
          updateEvent: updateCalendarEvent,
          onProgress: (done, total, rowNumber) => {
            setBulkStatus(`Importing row ${rowNumber} (${done}/${total})…`);
          },
        });
        const changedIds: string[] = [];
        for (const item of result.results) {
          const row = csvRows.find((entry) => entry.rowNumber === item.rowNumber);
          if (!row || item.skipped) continue;
          if (item.ok) {
            row.included = false;
            row.imported = true;
            row.importError = undefined;
            row.warnings = [...row.warnings, `Imported as ${item.eventId ?? 'event'}.`];
            if (item.eventId) changedIds.push(item.eventId);
          } else {
            row.importError = item.error ?? 'Import failed for this row.';
            row.included = Boolean(row.payload) && row.fieldErrors.length === 0;
          }
        }
        if (csvPreview) renderCsvPreview(csvPreview, csvRows, { selectionLocked: false });
        const failures = result.results.filter((item) => !item.ok && !item.skipped);
        const failureDetail = failures.length
          ? ` Failed rows: ${failures
              .map((item) => `${item.rowNumber} (${item.error ?? 'unknown error'})`)
              .join('; ')}.`
          : '';
        const summary = `Import finished: ${result.succeeded} succeeded, ${result.skipped} skipped, ${result.failed} failed.${failureDetail}`;
        const followUp = await runBulkFollowUp({
          refresh: async () => {
            cachedEvents = await refreshList(selectedId, selectedIds);
          },
          reconcile: async () => {
            await reconcileEditorAfterBulk(changedIds);
          },
        });
        const refreshNote = followUp.refreshError
          ? ` List refresh failed (${followUp.refreshError}). Counts above are from committed writes — do not re-import succeeded rows.`
          : '';
        setBulkStatus(summary + refreshNote, result.failed > 0 || Boolean(refreshNote));
        notify(
          `Import: ${result.succeeded} succeeded, ${result.failed} failed.`,
          result.failed > 0 ? 'error' : 'success',
        );
        resetPublicConfirm();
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
        let ok = 0;
        let failed = 0;
        const changedIds: string[] = [];
        const failureNotes: string[] = [];

        if (nextStatus === 'published') {
          const drafts = cachedEvents.filter((event) => ids.includes(event.id) && event.status === 'draft');
          if (drafts.length === 0) {
            setBulkStatus('No selected drafts to publish.', true);
            return;
          }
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
                sourceMedium: event.sourceMedium ?? null,
                sourceAttribution: event.sourceAttribution ?? null,
                verificationStatus: event.verificationStatus,
                verifiedDate: event.verifiedDate ?? null,
                groupId: event.groupId ?? null,
              };
              const checked = calendarEventInputSchema.safeParse(payload);
              if (!checked.success) {
                failed += 1;
                failureNotes.push(`${event.title}: ${fieldErrorsFromZod(checked.error)[0]?.message ?? 'invalid'}`);
                continue;
              }
              await updateCalendarEvent(event.id, checked.data, uid);
              ok += 1;
              changedIds.push(event.id);
            } catch (error) {
              failed += 1;
              failureNotes.push(`${event.title}: ${humanizeError(error)}`);
            }
          }
        } else {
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
              changedIds.push(id);
            } catch (error) {
              failed += 1;
              failureNotes.push(`${id}: ${humanizeError(error)}`);
            }
          }
        }

        const summary = `Bulk ${label}: ${ok} succeeded, ${failed} failed.${
          failureNotes.length ? ` ${failureNotes.join('; ')}` : ''
        }`;
        const followUp = await runBulkFollowUp({
          refresh: async () => {
            cachedEvents = await refreshList(selectedId, selectedIds);
          },
          reconcile: async () => {
            await reconcileEditorAfterBulk(changedIds);
          },
        });
        const refreshNote = followUp.refreshError
          ? ` List refresh failed (${followUp.refreshError}). Counts above are from committed writes.`
          : '';
        setBulkStatus(summary + refreshNote, failed > 0 || Boolean(refreshNote));
        notify(`${label} finished: ${ok} succeeded, ${failed} failed.`, failed ? 'error' : 'success');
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
      // Review links (for example from a ChatGPT draft) open one event: /admin/calendar/?edit=<id>.
      const requested = new URLSearchParams(location.search).get('edit');
      if (requested) {
        const button = [...document.querySelectorAll<HTMLElement>('#calendar-event-list [data-event-id]')]
          .find((item) => item.getAttribute('data-event-id') === requested);
        if (button) button.click();
        else setStatus('The event in this review link was not found. It may have been removed or you may not have access.', true);
      }
    })();
  });
}

if (document.querySelector('[data-admin-calendar]')) {
  initAdminCalendarPage();
}
