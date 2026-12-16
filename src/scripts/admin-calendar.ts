import { canManageCalendarEvents, type SiteRole } from '../lib/access';
import { EVENT_TIMEZONE } from '../lib/events/types';
import type { CalendarEventDoc } from '../lib/events/types';
import {
  createCalendarEvent,
  getCalendarEvent,
  listEventAudits,
  listManagedCalendarEvents,
  setCalendarEventStatus,
  updateCalendarEvent,
} from '../lib/firebase/calendar-events';
import { subscribeToAuthSession } from '../lib/firebase/session';

const weekdayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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
    demonstration: false,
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

async function refreshList(selectedId: string | null) {
  const list = el<HTMLElement>('calendar-event-list');
  const events = await listManagedCalendarEvents();
  if (events.length === 0) {
    list.innerHTML = '<p class="text-muted dark:text-mist">No Firestore events yet.</p>';
    return events;
  }
  list.innerHTML = events
    .map((event) => {
      const active = event.id === selectedId ? 'border-navy-800 dark:border-sand' : 'border-line dark:border-line-dark';
      return `<button type="button" class="block w-full rounded-xl border ${active} bg-cream p-3 text-left dark:bg-night-2" data-event-id="${event.id}">
        <span class="font-bold text-navy-900 dark:text-fog">${event.title}</span>
        <span class="mt-1 block text-sm text-muted dark:text-mist">${event.startDate} · ${event.status} · ${event.origin}</span>
      </button>`;
    })
    .join('');
  return events;
}

async function refreshAudits(eventId: string | null) {
  const box = el<HTMLElement>('calendar-audit-list');
  if (!eventId) {
    box.innerHTML = '<p class="text-muted dark:text-mist">Select an event to see its audit history.</p>';
    return;
  }
  const audits = await listEventAudits(eventId);
  if (audits.length === 0) {
    box.innerHTML = '<p class="text-muted dark:text-mist">No audit entries yet.</p>';
    return;
  }
  box.innerHTML = `<ul class="grid gap-2">${audits
    .map((audit) => {
      const row = audit as { summary?: string; action?: string; byUid?: string };
      return `<li class="rounded-lg border border-line p-3 text-sm dark:border-line-dark"><strong>${row.action ?? 'change'}</strong> — ${row.summary ?? ''} <span class="text-muted dark:text-mist">(uid ${row.byUid ?? 'unknown'})</span></li>`;
    })
    .join('')}</ul>`;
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
    if (started) return;
    started = true;

    let selectedId: string | null = null;
    const uid = session.user.uid;

    el<HTMLInputElement>('ev-timeKnown').addEventListener('change', syncTimeFields);
    el<HTMLSelectElement>('ev-repeats').addEventListener('change', syncRepeatFields);

    el<HTMLElement>('calendar-event-list').addEventListener('click', async (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const button = target.closest('[data-event-id]');
      if (!(button instanceof HTMLElement)) return;
      selectedId = button.getAttribute('data-event-id');
      if (!selectedId) return;
      const doc = await getCalendarEvent(selectedId);
      fillForm(doc);
      await refreshList(selectedId);
      await refreshAudits(selectedId);
      setStatus(`Editing “${doc?.title ?? selectedId}”.`);
    });

    el<HTMLButtonElement>('ev-new').addEventListener('click', () => {
      selectedId = null;
      fillForm(null);
      void refreshAudits(null);
      setStatus('New event draft.');
    });

    el<HTMLButtonElement>('ev-preview').addEventListener('click', () => {
      el<HTMLElement>('calendar-preview').textContent = previewText(readForm());
    });

    el<HTMLButtonElement>('ev-save').addEventListener('click', async () => {
      try {
        const payload = readForm();
        const saved = selectedId
          ? await updateCalendarEvent(selectedId, payload, uid)
          : await createCalendarEvent(payload, uid);
        selectedId = saved.id;
        await refreshList(selectedId);
        await refreshAudits(selectedId);
        setStatus(`Saved “${saved.title}” (${saved.status}).`);
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Save failed.', true);
      }
    });

    el<HTMLButtonElement>('ev-publish').addEventListener('click', async () => {
      if (!selectedId) {
        setStatus('Save the event before publishing.', true);
        return;
      }
      try {
        const payload = { ...readForm(), status: 'published' };
        const saved = await updateCalendarEvent(selectedId, payload, uid);
        fillForm(saved);
        await refreshList(selectedId);
        await refreshAudits(selectedId);
        setStatus(`Published “${saved.title}”.`);
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Publish failed.', true);
      }
    });

    el<HTMLButtonElement>('ev-cancel').addEventListener('click', async () => {
      if (!selectedId) {
        setStatus('Save the event before cancelling.', true);
        return;
      }
      try {
        const notice = el<HTMLTextAreaElement>('ev-cancelNotice').value || 'This event has been cancelled.';
        const saved = await setCalendarEventStatus(selectedId, 'cancelled', uid, { cancellationNotice: notice });
        fillForm(await getCalendarEvent(selectedId));
        await refreshList(selectedId);
        await refreshAudits(selectedId);
        setStatus(`Cancelled “${saved.title}”.`);
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Cancel failed.', true);
      }
    });

    el<HTMLButtonElement>('ev-archive').addEventListener('click', async () => {
      if (!selectedId) {
        setStatus('Save the event before archiving.', true);
        return;
      }
      try {
        const saved = await setCalendarEventStatus(selectedId, 'archived', uid);
        fillForm(await getCalendarEvent(selectedId));
        await refreshList(selectedId);
        await refreshAudits(selectedId);
        setStatus(`Archived “${saved.title}”.`);
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Archive failed.', true);
      }
    });

    void (async () => {
      fillForm(null);
      await refreshList(null);
      await refreshAudits(null);
      setStatus('Ready. Drafts stay private until published.');
    })();
  });
}

if (document.querySelector('[data-admin-calendar]')) {
  initAdminCalendarPage();
}
