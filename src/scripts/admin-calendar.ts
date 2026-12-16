import { ZodError } from 'astro/zod';
import { canManageCalendarEvents, type SiteRole } from '../lib/access';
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

  toggleRequiredClass('ev-startTime-label', timeKnown);
  toggleRequiredClass('ev-repeatUntil-label', repeats !== 'none');
  toggleRequiredClass('ev-weekday-label', repeats === 'monthly-weekday');
  toggleRequiredClass('ev-ordinal-label', repeats === 'monthly-weekday');
  toggleRequiredClass('ev-verifiedDate-label', verification === 'verified' || (publicStatus && official));
  toggleRequiredClass('ev-sourceUrl-label', publicStatus && official);
  toggleRequiredClass('ev-cancelNotice-label', status === 'cancelled');
}

function toggleRequiredClass(labelId: string, required: boolean) {
  const label = document.getElementById(labelId);
  if (!label) return;
  label.classList.toggle('field-required', required);
  label.classList.toggle('field-optional', !required);
}

function setStatus(message: string, isError = false) {
  const node = el<HTMLElement>('calendar-admin-status');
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

function renderEventList(events: CalendarEventDoc[], selectedId: string | null) {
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
    const button = document.createElement('button');
    button.type = 'button';
    const active = event.id === selectedId ? 'border-navy-800 dark:border-sand' : 'border-line dark:border-line-dark';
    button.className = `btn btn-secondary block w-full !justify-start text-left ${active}`;
    button.setAttribute('data-event-id', event.id);
    const title = document.createElement('span');
    title.className = 'font-bold text-navy-900 dark:text-fog';
    title.textContent = event.title;
    const meta = document.createElement('span');
    meta.className = 'mt-1 block text-sm font-normal text-muted dark:text-mist';
    meta.textContent = `${event.startDate} · ${event.status} · ${event.origin}`;
    button.appendChild(title);
    button.appendChild(meta);
    list.appendChild(button);
  }
}

async function refreshList(selectedId: string | null) {
  const events = await listManagedCalendarEvents();
  renderEventList(events, selectedId);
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
    const uid = session.user.uid;
    const form = el<HTMLFormElement>('calendar-event-form');
    const formUi = new FormController({
      form,
      summary: el<HTMLElement>('calendar-form-summary'),
      fieldMap,
      snapshot: () => JSON.stringify(readForm()),
    });
    const releaseUnload = formUi.guardUnload(true);

    const saveAction = createAsyncAction(el<HTMLButtonElement>('ev-save'), { busy: 'Saving…' });
    const publishAction = createAsyncAction(el<HTMLButtonElement>('ev-publish'), { busy: 'Publishing…' });
    const cancelAction = createAsyncAction(el<HTMLButtonElement>('ev-cancel'), { busy: 'Cancelling…' });
    const archiveAction = createAsyncAction(el<HTMLButtonElement>('ev-archive'), { busy: 'Archiving…' });

    const syncAll = () => {
      syncTimeFields();
      syncRepeatFields();
      syncConditionalLabels();
    };

    el<HTMLInputElement>('ev-timeKnown').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-repeats').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-status').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-verification').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-origin').addEventListener('change', syncAll);
    el<HTMLSelectElement>('ev-category').addEventListener('change', syncAll);

    el<HTMLElement>('calendar-event-list').addEventListener('click', async (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const button = target.closest('[data-event-id]');
      if (!(button instanceof HTMLElement)) return;
      if (formUi.isDirty() && !window.confirm('Discard unsaved changes to this event?')) return;
      selectedId = button.getAttribute('data-event-id');
      if (!selectedId) return;
      const doc = await getCalendarEvent(selectedId);
      fillForm(doc);
      formUi.clearErrors();
      formUi.markClean();
      await refreshList(selectedId);
      await refreshAudits(selectedId);
      setStatus(`Editing “${doc?.title ?? selectedId}”.`);
    });

    el<HTMLButtonElement>('ev-new').addEventListener('click', () => {
      if (formUi.isDirty() && !window.confirm('Discard unsaved changes to this event?')) return;
      selectedId = null;
      fillForm(null);
      formUi.clearErrors();
      formUi.markClean();
      void refreshAudits(null);
      setStatus('New event draft.');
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
          await refreshList(selectedId);
          await refreshAudits(selectedId);
          setStatus(`Saved “${saved.title}” (${saved.status}).`);
          notify(`Saved “${saved.title}”.`, 'success');
        } catch (error) {
          // Keep entered values; only surface readable feedback.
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
          await refreshList(selectedId);
          await refreshAudits(selectedId);
          setStatus(`Published “${saved.title}”.`);
          notify(`Published “${saved.title}”.`, 'success');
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
      await cancelAction.run(async () => {
        const notice = el<HTMLTextAreaElement>('ev-cancelNotice').value || 'This event has been cancelled.';
        try {
          const saved = await setCalendarEventStatus(selectedId!, 'cancelled', uid, { cancellationNotice: notice });
          fillForm(saved);
          formUi.clearErrors();
          formUi.markClean();
          await refreshList(selectedId);
          await refreshAudits(selectedId);
          setStatus(`Cancelled “${saved.title}”.`);
          notify(`Cancelled “${saved.title}”.`, 'success');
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
      await archiveAction.run(async () => {
        try {
          const saved = await setCalendarEventStatus(selectedId!, 'archived', uid);
          fillForm(saved);
          formUi.clearErrors();
          formUi.markClean();
          await refreshList(selectedId);
          await refreshAudits(selectedId);
          setStatus(`Archived “${saved.title}”.`);
          notify(`Archived “${saved.title}”.`, 'success');
        } catch (error) {
          if (error instanceof ZodError) formUi.showFieldErrors(fieldErrorsFromZod(error));
          else formUi.showFailure(error);
          setStatus(humanizeError(error), true);
          notify(humanizeError(error), 'error');
        }
      });
    });

    window.addEventListener('pagehide', () => releaseUnload());

    void (async () => {
      fillForm(null);
      formUi.markClean();
      await refreshList(null);
      await refreshAudits(null);
      setStatus('Ready. Drafts stay private until published.');
    })();
  });
}

if (document.querySelector('[data-admin-calendar]')) {
  initAdminCalendarPage();
}
