import { ZodError } from 'astro/zod';
import { canManageVolunteers, type SiteRole } from '../lib/access';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import {
  createVolunteerOpportunity,
  getVolunteerOpportunity,
  getVolunteerOpportunityPrivate,
  getVolunteerSeriesState,
  listManagedVolunteerOpportunitiesPage,
  listOpportunityAuditsPage,
  listOpportunityRegistrationsPage,
  prepareVolunteerSeriesApproval,
  publishVolunteerSeries,
  saveVolunteerSeries,
  setVolunteerOpportunityStatus,
  updateVolunteerOpportunity,
  VolunteerSeriesIncompleteError,
  VolunteerSeriesMismatchError,
  VolunteerSeriesReviewError,
  type VolunteerSeriesProgress,
  type VolunteerSeriesPublishResult,
  type VolunteerSeriesResult,
  type VolunteerSeriesState,
} from '../lib/firebase/volunteer-opportunities';
import { formatDate, formatDateWithWeekday, formatTime, weekdayName } from '../lib/dates';
import type { OrdinalWeek } from '../lib/events/types';
import { todayEastern } from '../lib/volunteers/schedule';
import { sponsorChangeInvitationsNote } from '../lib/volunteers/invitations';
import {
  isSeriesId,
  monthlyWeekdayOrdinals,
  newSeriesId,
  ordinalLabels,
  planVolunteerSeries,
  seriesApprovalChanges,
  seriesRepeatOptions,
  seriesSummary,
  type SeriesApproval,
  type SeriesPlan,
  type SeriesRepeat,
  type SeriesRequest,
} from '../lib/volunteers/series';
import { loadLocalGroupOptions, paintGroupOptions } from './group-options';
import {
  GENERAL_ROLE_NAME,
  MAX_VOLUNTEER_ROLES,
  hasNamedRoles,
  opportunityRoles,
  registrationRoleId,
  roleNameFor,
  volunteerDetailKeys,
  type VolunteerAuditRecord,
  type VolunteerRegistrationDoc,
} from '../lib/volunteers/types';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { createAsyncAction } from '../lib/ui/async-action';
import { fieldErrorsFromZod, humanizeError } from '../lib/ui/errors';
import { FormController } from '../lib/ui/form-controller';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';
import { StaleEditorGuard } from '../lib/ui/stale-editor';
import { VOLUNTEER_TIMEZONE, type OpportunityStatus, type VolunteerOpportunityDoc } from '../lib/volunteers/types';
import { volunteerOpportunityInputSchema } from '../lib/volunteers/validate';
import { byId as el, h, opportunityWhen, staffingBlock, statusLabel, timestampMillis } from './volunteer-ui';

const fieldMap: Record<string, string> = {
  title: 'vo-title',
  description: 'vo-description',
  kind: 'vo-kind',
  origin: 'vo-origin',
  startDate: 'vo-startDate',
  endDate: 'vo-endDate',
  timeKnown: 'vo-timeKnown',
  startTime: 'vo-startTime',
  endTime: 'vo-endTime',
  location: 'vo-location',
  skills: 'vo-skills',
  volunteersRequested: 'vo-volunteersRequested',
  status: 'vo-status',
  cancellationNotice: 'vo-cancelNotice',
  contactVisibility: 'vo-contactVisibility',
  contactLabel: 'vo-contactLabel',
  sourceUrl: 'vo-sourceUrl',
  sourceType: 'vo-sourceType',
  verificationStatus: 'vo-verification',
  verifiedDate: 'vo-verifiedDate',
  relatedCalendarEventId: 'vo-relatedCalendarEventId',
  groupId: 'vo-groupId',
  serviceScope: 'vo-serviceScope',
  roles: 'vo-roles',
  details: 'vo-tasks',
};

interface RoleRowInput {
  id?: string;
  name: string;
  description: string | null;
  capacity: number;
  confirmed: number;
}

let roleRowCounter = 0;

function roleRows(): HTMLElement[] {
  return [...el<HTMLElement>('vo-roles').querySelectorAll<HTMLElement>('[data-role-row]')];
}

function roleField(label: string, control: HTMLInputElement, required: boolean, className = 'field'): HTMLLabelElement {
  const wrap = h('label', className);
  const span = h('span', `field-label ${required ? 'field-required' : 'field-optional'}`, label);
  span.setAttribute('data-role-label', label);
  wrap.append(span, control);
  return wrap;
}

function addRoleRow(role: RoleRowInput) {
  roleRowCounter += 1;
  const row = h('div', 'grid gap-3 rounded-xl border border-line p-3 dark:border-line-dark sm:grid-cols-[1fr_9rem]');
  row.setAttribute('data-role-row', '');
  if (role.id) row.setAttribute('data-role-id', role.id);
  row.setAttribute('data-role-confirmed', String(role.confirmed));

  const name = h('input', 'field-control');
  name.id = `vo-role-${roleRowCounter}-name`;
  name.maxLength = 80;
  name.value = role.name;
  name.setAttribute('data-role-name', '');
  const capacity = h('input', 'field-control');
  capacity.id = `vo-role-${roleRowCounter}-capacity`;
  capacity.type = 'number';
  capacity.min = String(Math.max(1, role.confirmed));
  capacity.max = '500';
  capacity.step = '1';
  capacity.inputMode = 'numeric';
  capacity.value = Number.isFinite(role.capacity) ? String(role.capacity) : '';
  capacity.setAttribute('data-role-capacity', '');
  const description = h('input', 'field-control');
  description.id = `vo-role-${roleRowCounter}-description`;
  description.maxLength = 500;
  description.value = role.description ?? '';
  description.setAttribute('data-role-description', '');

  const footer = h('div', 'flex flex-wrap items-center justify-between gap-2 sm:col-span-2');
  footer.appendChild(
    h(
      'span',
      'text-sm text-muted dark:text-mist',
      role.confirmed === 0
        ? 'No one signed up yet.'
        : `${role.confirmed} signed up. This role cannot be removed or set below ${role.confirmed}.`,
    ),
  );
  const remove = h('button', 'btn btn-secondary text-sm', 'Remove role');
  remove.type = 'button';
  remove.setAttribute('data-role-remove', '');
  footer.appendChild(remove);

  row.append(
    roleField('Role name', name, true),
    roleField('Number needed', capacity, true),
    roleField('What this role does', description, false, 'field sm:col-span-2'),
    footer,
  );
  el<HTMLElement>('vo-roles').appendChild(row);
}

/** Renumbers role labels, sums the total, and enables Remove only where it is allowed. */
function syncRoles() {
  const rows = roleRows();
  let total = 0;
  rows.forEach((row, index) => {
    for (const span of row.querySelectorAll<HTMLElement>('[data-role-label]')) {
      span.textContent = rows.length > 1 ? `Role ${index + 1}: ${span.getAttribute('data-role-label')}` : span.getAttribute('data-role-label');
    }
    const capacityRaw = row.querySelector<HTMLInputElement>('[data-role-capacity]')?.value.trim() ?? '';
    total += capacityRaw === '' ? Number.NaN : Number(capacityRaw);
    const remove = row.querySelector<HTMLButtonElement>('[data-role-remove]');
    const confirmed = Number(row.getAttribute('data-role-confirmed') || '0');
    if (remove) {
      remove.disabled = rows.length < 2 || confirmed > 0;
      remove.title = confirmed > 0 ? 'Volunteers signed up for this role' : rows.length < 2 ? 'Every opportunity needs a role' : '';
    }
  });
  el<HTMLInputElement>('vo-volunteersRequested').value = Number.isFinite(total) ? String(total) : '';
  const add = document.getElementById('vo-add-role');
  if (add instanceof HTMLButtonElement) add.disabled = rows.length >= MAX_VOLUNTEER_ROLES;
}

function readRoles() {
  return roleRows().map((row) => {
    const capacityRaw = row.querySelector<HTMLInputElement>('[data-role-capacity]')?.value.trim() ?? '';
    const id = row.getAttribute('data-role-id');
    return {
      ...(id ? { id } : {}),
      name: row.querySelector<HTMLInputElement>('[data-role-name]')?.value ?? '',
      description: row.querySelector<HTMLInputElement>('[data-role-description]')?.value.trim() || null,
      capacity: capacityRaw === '' ? Number.NaN : Number(capacityRaw),
    };
  });
}

function fillRoles(opportunity: VolunteerOpportunityDoc | null) {
  el<HTMLElement>('vo-roles').replaceChildren();
  if (opportunity) {
    for (const role of opportunityRoles(opportunity)) addRoleRow(role);
  } else {
    addRoleRow({ name: GENERAL_ROLE_NAME, description: null, capacity: 1, confirmed: 0 });
  }
  syncRoles();
}

/** The sponsor the open opportunity was saved with, or null for a new one. */
let savedSponsor: string | null = null;

/** Explains what changing the sponsor of a saved date does to any invitations sent for it. */
function paintSponsorChangeNote() {
  const note = document.querySelector<HTMLElement>('[data-vo-sponsor-change]');
  if (!note) return;
  note.textContent = sponsorChangeInvitationsNote;
  note.hidden = savedSponsor === null || el<HTMLSelectElement>('vo-groupId').value === savedSponsor;
}

const STALE_MESSAGE =
  'This opportunity changed since you opened it (for example a member signed up or cancelled). Your edits are preserved, but saving stays blocked until you reload the opportunity from the list.';

interface EditorState {
  selectedId: string | null;
  loadedDoc: VolunteerOpportunityDoc | null;
  /** updatedAt of the record as loaded into the form. */
  loadedUpdatedAt: number;
  loadedConfirmed: number;
  restrictedSourceUrl: string | null;
}

function sourceReleaseConfirmed(): boolean {
  const box = document.getElementById('vo-source-release');
  return box instanceof HTMLInputElement && box.checked;
}

function paintRestrictedSource(meta: {
  restrictedSourceUrl?: string | null;
  restrictedSourceNote?: string | null;
  sourceNote?: string | null;
  sourceReleaseConfirmed?: boolean;
} | null) {
  const panel = document.getElementById('vo-restricted-source');
  if (!(panel instanceof HTMLElement)) return;
  const url = meta?.restrictedSourceUrl?.trim() || '';
  panel.hidden = !url && !meta?.sourceNote;
  el<HTMLElement>('vo-restricted-url').textContent = url;
  el<HTMLElement>('vo-restricted-note').textContent = meta?.restrictedSourceNote?.trim() || '';
  el<HTMLElement>('vo-source-note').textContent = meta?.sourceNote?.trim() ? `Source note: ${meta.sourceNote.trim()}` : '';
  el<HTMLInputElement>('vo-source-release').checked = meta?.sourceReleaseConfirmed === true;
  el<HTMLInputElement>('vo-source-release').disabled = !url;
}

function requireRestrictedSourceRelease(): boolean {
  const panel = document.getElementById('vo-restricted-source');
  if (!(panel instanceof HTMLElement) || panel.hidden || !el<HTMLElement>('vo-restricted-url').textContent) return true;
  if (sourceReleaseConfirmed()) return true;
  setStatus('Confirm the restricted Facebook source before publishing.', true);
  notify('Confirm the restricted Facebook source before publishing.', 'error');
  return false;
}

function setStatus(message: string, isError = false) {
  const node = el<HTMLElement>('volunteer-admin-status');
  node.textContent = message;
  node.classList.toggle('text-red-800', isError);
  node.classList.toggle('dark:text-red-200', isError);
}

function emptyForm() {
  return {
    title: '',
    description: '',
    kind: 'general',
    origin: 'lodge-official',
    startDate: '',
    endDate: '',
    timeKnown: false,
    startTime: '',
    endTime: '',
    location: '',
    skills: '',
    volunteersRequested: '1',
    status: 'draft',
    cancellationNotice: '',
    contactVisibility: 'none',
    contactLabel: '',
    sourceUrl: '',
    sourceType: '',
    verificationStatus: 'unverified',
    verifiedDate: '',
    relatedCalendarEventId: '',
    groupId: '',
    serviceScope: '',
  };
}

function readDetails() {
  const details: Partial<Record<(typeof volunteerDetailKeys)[number], string>> = {};
  for (const key of volunteerDetailKeys) {
    const value = el<HTMLTextAreaElement>(`vo-${key}`).value.trim();
    if (value) details[key] = value;
  }
  return Object.keys(details).length > 0 ? details : null;
}

function readForm(confirmedCount: number) {
  const timeKnown = el<HTMLInputElement>('vo-timeKnown').checked;
  const roles = readRoles();
  const requested = roles.reduce((sum, role) => sum + role.capacity, 0);
  let status = el<HTMLSelectElement>('vo-status').value;
  // Raising capacity on a filled opportunity reopens it; the count itself is never edited here.
  if (status === 'filled' && Number.isFinite(requested) && confirmedCount < requested) status = 'open';
  return {
    title: el<HTMLInputElement>('vo-title').value,
    description: el<HTMLTextAreaElement>('vo-description').value,
    kind: el<HTMLSelectElement>('vo-kind').value,
    origin: el<HTMLSelectElement>('vo-origin').value,
    startDate: el<HTMLInputElement>('vo-startDate').value,
    endDate: el<HTMLInputElement>('vo-endDate').value || null,
    timeKnown,
    startTime: timeKnown ? el<HTMLInputElement>('vo-startTime').value || null : null,
    endTime: timeKnown ? el<HTMLInputElement>('vo-endTime').value || null : null,
    location: el<HTMLInputElement>('vo-location').value || null,
    timezone: VOLUNTEER_TIMEZONE,
    skills: el<HTMLInputElement>('vo-skills').value || null,
    volunteersRequested: requested,
    confirmedCount,
    status,
    cancellationNotice: el<HTMLTextAreaElement>('vo-cancelNotice').value || null,
    contactVisibility: el<HTMLSelectElement>('vo-contactVisibility').value,
    contactLabel: el<HTMLInputElement>('vo-contactLabel').value || null,
    demonstration: false as const,
    sourceUrl: el<HTMLInputElement>('vo-sourceUrl').value || null,
    sourceType: el<HTMLSelectElement>('vo-sourceType').value || null,
    verificationStatus: el<HTMLSelectElement>('vo-verification').value,
    verifiedDate: el<HTMLInputElement>('vo-verifiedDate').value || null,
    relatedCalendarEventId: el<HTMLInputElement>('vo-relatedCalendarEventId').value.trim() || null,
    groupId: el<HTMLSelectElement>('vo-groupId').value || null,
    serviceScope: el<HTMLSelectElement>('vo-serviceScope').value || null,
    details: readDetails(),
    roles,
  };
}

function fillForm(opportunity: VolunteerOpportunityDoc | null) {
  const base = emptyForm();
  const data = opportunity
    ? {
        ...base,
        title: opportunity.title,
        description: opportunity.description,
        kind: opportunity.kind,
        origin: opportunity.origin,
        startDate: opportunity.startDate,
        endDate: opportunity.endDate ?? '',
        timeKnown: opportunity.timeKnown,
        startTime: opportunity.startTime ?? '',
        endTime: opportunity.endTime ?? '',
        location: opportunity.location ?? '',
        skills: opportunity.skills ?? '',
        volunteersRequested: String(opportunity.volunteersRequested),
        status: opportunity.status,
        cancellationNotice: opportunity.cancellationNotice ?? '',
        contactVisibility: opportunity.contactVisibility,
        contactLabel: opportunity.contactLabel ?? '',
        sourceUrl: opportunity.sourceUrl ?? '',
        sourceType: opportunity.sourceType ?? '',
        verificationStatus: opportunity.verificationStatus,
        verifiedDate: opportunity.verifiedDate ?? '',
        relatedCalendarEventId: opportunity.relatedCalendarEventId ?? '',
        groupId: opportunity.groupId ?? '',
        serviceScope: opportunity.serviceScope ?? '',
      }
    : base;

  el<HTMLInputElement>('vo-id').value = opportunity?.id ?? '';
  el<HTMLInputElement>('vo-title').value = data.title;
  el<HTMLTextAreaElement>('vo-description').value = data.description;
  el<HTMLSelectElement>('vo-kind').value = data.kind;
  el<HTMLSelectElement>('vo-origin').value = data.origin;
  el<HTMLInputElement>('vo-startDate').value = data.startDate;
  el<HTMLInputElement>('vo-endDate').value = data.endDate;
  el<HTMLInputElement>('vo-timeKnown').checked = data.timeKnown;
  el<HTMLInputElement>('vo-startTime').value = data.startTime;
  el<HTMLInputElement>('vo-endTime').value = data.endTime;
  el<HTMLInputElement>('vo-location').value = data.location;
  el<HTMLInputElement>('vo-skills').value = data.skills;
  fillRoles(opportunity);
  paintGroupOptions(el<HTMLSelectElement>('vo-groupId'), data.groupId);
  savedSponsor = opportunity ? data.groupId : null;
  paintSponsorChangeNote();
  el<HTMLSelectElement>('vo-serviceScope').value = data.serviceScope;
  for (const key of volunteerDetailKeys) {
    el<HTMLTextAreaElement>(`vo-${key}`).value = opportunity?.details?.[key] ?? '';
  }
  el<HTMLSelectElement>('vo-status').value = data.status;
  el<HTMLTextAreaElement>('vo-cancelNotice').value = data.cancellationNotice;
  el<HTMLSelectElement>('vo-contactVisibility').value = data.contactVisibility;
  el<HTMLInputElement>('vo-contactLabel').value = data.contactLabel;
  el<HTMLInputElement>('vo-sourceUrl').value = data.sourceUrl;
  el<HTMLSelectElement>('vo-sourceType').value = data.sourceType;
  el<HTMLSelectElement>('vo-verification').value = data.verificationStatus;
  el<HTMLInputElement>('vo-verifiedDate').value = data.verifiedDate;
  el<HTMLInputElement>('vo-relatedCalendarEventId').value = data.relatedCalendarEventId;
  el<HTMLElement>('vo-confirmed').textContent = String(opportunity?.confirmedCount ?? 0);
  el<HTMLSelectElement>('vo-repeats').value = 'none';
  el<HTMLInputElement>('vo-lastDate').value = '';
  scheduleExcluded = new Set();
  applyScheduleLock(opportunity);
  syncAll();
  paintSchedule();
}

function syncAll() {
  const known = el<HTMLInputElement>('vo-timeKnown').checked;
  el<HTMLInputElement>('vo-startTime').disabled = !known || scheduleTimesLocked;
  el<HTMLInputElement>('vo-endTime').disabled = !known || scheduleTimesLocked;

  const status = el<HTMLSelectElement>('vo-status').value;
  const verification = el<HTMLSelectElement>('vo-verification').value;
  const origin = el<HTMLSelectElement>('vo-origin').value;
  const contact = el<HTMLSelectElement>('vo-contactVisibility').value;
  const publicStatus = status === 'open' || status === 'filled';
  const official = origin === 'lodge-official';

  setRequired('vo-startTime', 'vo-startTime-label', known);
  setRequired('vo-cancelNotice', 'vo-cancelNotice-label', status === 'cancelled');
  setRequired('vo-contactLabel', 'vo-contactLabel-label', contact === 'public' || contact === 'organizers-only');
  setRequired('vo-verifiedDate', 'vo-verifiedDate-label', verification === 'verified' || (official && publicStatus));
  setRequired('vo-sourceUrl', 'vo-sourceUrl-label', official && publicStatus);
  syncSaveButtonLabel();
}

function syncSaveButtonLabel() {
  const button = document.getElementById('vo-save');
  const publish = document.getElementById('vo-publish');
  if (!(button instanceof HTMLButtonElement) || !(publish instanceof HTMLButtonElement)) return;
  if (button.classList.contains('is-loading') || publish.classList.contains('is-loading')) return;
  const selectedId = el<HTMLInputElement>('vo-id').value.trim();
  const status = el<HTMLSelectElement>('vo-status').value;
  const isNewOrDraft = !selectedId || status === 'draft';
  const dates = isRepeating() ? scheduleDateCount : 0;
  button.textContent = dates ? `Save ${dates} draft ${dates === 1 ? 'date' : 'dates'}` : isNewOrDraft ? 'Save draft' : 'Save changes';
  publish.textContent = dates ? `Publish ${dates} ${dates === 1 ? 'date' : 'dates'}` : 'Publish';
  button.setAttribute('data-save-mode', isNewOrDraft ? 'draft' : 'changes');
}

/** Dates the organizer cleared in the schedule preview. Reset whenever the editor is reloaded. */
let scheduleExcluded = new Set<string>();
/** Dates in the current valid schedule, or 0 when it is not repeating or not valid. */
let scheduleDateCount = 0;
/** True while the loaded date has volunteers and belongs to a repeating schedule. */
let scheduleTimesLocked = false;

function repeatValue(): SeriesRepeat {
  const value = el<HTMLSelectElement>('vo-repeats').value;
  return (seriesRepeatOptions as readonly string[]).includes(value) ? (value as SeriesRepeat) : 'none';
}

/** Repeating applies only while creating; a saved date is edited on its own. */
function isRepeating(): boolean {
  return !el<HTMLInputElement>('vo-id').value.trim() && repeatValue() !== 'none';
}

function seriesRequest(excluded: Iterable<string>): SeriesRequest {
  const ordinal = el<HTMLSelectElement>('vo-ordinalWeek').value;
  return {
    repeats: repeatValue(),
    firstDate: el<HTMLInputElement>('vo-startDate').value,
    lastDate: el<HTMLInputElement>('vo-lastDate').value || null,
    ordinalWeek: ordinal ? (Number(ordinal) as OrdinalWeek) : null,
    excludedDates: [...excluded],
    today: todayEastern(),
  };
}

function syncOrdinalOptions() {
  const select = el<HTMLSelectElement>('vo-ordinalWeek');
  const firstDate = el<HTMLInputElement>('vo-startDate').value;
  const previous = select.value;
  const options = monthlyWeekdayOrdinals(firstDate);
  select.replaceChildren(
    ...options.map(
      (value) => new Option(`${ordinalLabels[String(value)]} ${weekdayName(firstDate)} of each month`, String(value)),
    ),
  );
  if (options.some((value) => String(value) === previous)) select.value = previous;
}

function scheduleTimeText(): string {
  if (!el<HTMLInputElement>('vo-timeKnown').checked) return 'Time not stated';
  const start = formatTime(el<HTMLInputElement>('vo-startTime').value || undefined);
  const end = formatTime(el<HTMLInputElement>('vo-endTime').value || undefined);
  if (!start) return 'Start time not set';
  return `${end ? `${start}–${end}` : start} Eastern time`;
}

function scheduleRolesText(): string {
  const roles = readRoles();
  const total = roles.reduce((sum, role) => sum + role.capacity, 0);
  const parts = roles.map((role) => `${role.name.trim() || 'Unnamed role'} ${Number.isFinite(role.capacity) ? role.capacity : '?'}`);
  return `${Number.isFinite(total) ? total : '?'} volunteers per date (${parts.join(', ')})`;
}

/** Shows or hides the repeat controls and repaints the live date preview. Never writes anything. */
function paintSchedule(): SeriesPlan | null {
  const repeating = isRepeating();
  const repeats = repeatValue();
  el<HTMLElement>('vo-repeat').hidden = Boolean(el<HTMLInputElement>('vo-id').value.trim());
  el<HTMLElement>('vo-ordinal-field').hidden = !(repeating && repeats === 'monthly-weekday');
  el<HTMLElement>('vo-lastDate-field').hidden = !repeating;
  const preview = el<HTMLElement>('vo-schedule');
  preview.hidden = !repeating;
  const endDate = el<HTMLInputElement>('vo-endDate');
  if (repeating) endDate.value = '';
  endDate.disabled = repeating || Boolean(el<HTMLInputElement>('vo-id').value.trim() && currentLoadedSeries);
  if (!repeating) {
    scheduleDateCount = 0;
    syncSaveButtonLabel();
    return null;
  }
  syncOrdinalOptions();

  const candidates = planVolunteerSeries(seriesRequest([])).generated;
  scheduleExcluded = new Set([...scheduleExcluded].filter((date) => candidates.includes(date)));
  const plan = planVolunteerSeries(seriesRequest(scheduleExcluded));

  const list = preview.querySelector<HTMLElement>('[data-schedule-dates]')!;
  const focused = document.activeElement instanceof HTMLInputElement ? document.activeElement.getAttribute('data-schedule-date') : null;
  list.replaceChildren(
    ...candidates.map((date) => {
      const item = h('li', 'flex items-center gap-2');
      const box = h('input', 'h-5 w-5');
      box.type = 'checkbox';
      box.id = `vo-schedule-${date}`;
      box.checked = !scheduleExcluded.has(date);
      box.setAttribute('data-schedule-date', date);
      const label = h('label', box.checked ? '' : 'text-muted line-through dark:text-mist', formatDateWithWeekday(date));
      label.htmlFor = box.id;
      item.append(box, label);
      if (!box.checked) item.appendChild(h('span', 'text-sm text-muted dark:text-mist', 'Skipped'));
      return item;
    }),
  );
  if (focused) list.querySelector<HTMLInputElement>(`[data-schedule-date="${focused}"]`)?.focus();

  const error = preview.querySelector<HTMLElement>('[data-schedule-error]')!;
  const summary = preview.querySelector<HTMLElement>('[data-schedule-summary]')!;
  if (plan.ok) {
    error.hidden = true;
    error.textContent = '';
    const skipped = plan.excluded.length ? ` Skipping ${plan.excluded.map(formatDate).join(', ')}.` : '';
    summary.textContent = `${seriesSummary(plan.dates)}. ${scheduleTimeText()}. ${scheduleRolesText()}.${skipped}`;
    scheduleDateCount = plan.dates.length;
  } else {
    error.hidden = false;
    error.textContent = plan.error;
    summary.textContent = candidates.length ? `${candidates.length} ${candidates.length === 1 ? 'date' : 'dates'} in this pattern.` : '';
    scheduleDateCount = 0;
  }
  syncSaveButtonLabel();
  return plan;
}

/** Series id of the date loaded in the editor, if any. */
let currentLoadedSeries: string | null = null;

/** A recurring date never moves, and its times are fixed once anyone is signed up. */
function applyScheduleLock(doc: VolunteerOpportunityDoc | null) {
  currentLoadedSeries = doc?.seriesId ?? null;
  const series = Boolean(doc?.seriesId);
  scheduleTimesLocked = series && (doc?.confirmedCount ?? 0) > 0;
  el<HTMLInputElement>('vo-startDate').disabled = series;
  el<HTMLInputElement>('vo-endDate').disabled = series;
  el<HTMLInputElement>('vo-timeKnown').disabled = scheduleTimesLocked;
  const hint = el<HTMLElement>('vo-schedule-lock');
  hint.hidden = !series;
  hint.textContent = !series
    ? ''
    : scheduleTimesLocked
      ? 'This date is part of a repeating schedule and volunteers are signed up, so its date and times cannot change. Cancel the date instead if it cannot go ahead.'
      : 'This date is part of a repeating schedule, so its date cannot change. Its times can change until someone signs up.';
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

function validateForm(payload: ReturnType<typeof readForm>) {
  const result = volunteerOpportunityInputSchema.safeParse(payload);
  if (result.success) return { ok: true as const, data: result.data };
  return { ok: false as const, error: result.error };
}

function renderOpportunityList(opportunities: VolunteerOpportunityDoc[], selectedId: string | null) {
  const list = el<HTMLElement>('volunteer-opportunity-list');
  list.replaceChildren();
  if (opportunities.length === 0) {
    list.appendChild(h('p', 'text-muted dark:text-mist', 'No volunteer opportunities yet.'));
    return;
  }
  for (const item of opportunities) {
    const active = item.id === selectedId ? 'border-navy-800 dark:border-sand' : 'border-line dark:border-line-dark';
    const draftMark = item.status === 'draft' ? ' bg-cream dark:bg-night-2' : '';
    const button = h('button', `btn btn-secondary min-w-0 !justify-start text-left border ${active}${draftMark}`);
    if (item.status === 'draft') button.setAttribute('data-pending-draft', 'true');
    button.type = 'button';
    button.setAttribute('data-opportunity-id', item.id);
    button.appendChild(h('span', 'font-bold text-navy-900 dark:text-fog', item.title));
    button.appendChild(
      h(
        'span',
        'mt-1 block text-sm font-normal text-muted dark:text-mist',
        `${item.seriesId ? `${weekdayName(item.startDate).slice(0, 3)} ` : ''}${item.startDate} · ${item.status === 'draft' ? 'Draft waiting for review' : statusLabel(item.status)} · ${item.confirmedCount}/${item.volunteersRequested}${item.seriesId ? ' · Repeating' : ''}`,
      ),
    );
    list.appendChild(button);
  }
}

function paintStaffing(opportunity: VolunteerOpportunityDoc | null) {
  const box = el<HTMLElement>('volunteer-staffing');
  if (!opportunity) {
    box.replaceChildren(h('p', 'text-muted dark:text-mist', 'Save the opportunity to see staffing.'));
    return;
  }
  box.replaceChildren(staffingBlock(opportunity));
}

function paintRoster(registrations: VolunteerRegistrationDoc[], opportunity: VolunteerOpportunityDoc | null) {
  const showRoles = opportunity !== null && hasNamedRoles(opportunity);
  const box = el<HTMLElement>('volunteer-roster-list');
  box.replaceChildren();
  if (registrations.length === 0) {
    box.appendChild(h('p', 'text-muted dark:text-mist', 'No one has signed up yet.'));
    return;
  }
  const ordered = [...registrations].sort(
    (a, b) =>
      Number(b.status === 'confirmed') - Number(a.status === 'confirmed') ||
      a.displayName.localeCompare(b.displayName),
  );
  const list = h('ul', 'grid gap-2');
  for (const registration of ordered) {
    const item = h('li', 'rounded-lg border border-line p-3 text-sm dark:border-line-dark');
    item.appendChild(h('strong', undefined, registration.displayName));
    const role = showRoles ? roleNameFor(opportunity, registrationRoleId(registration)) : null;
    if (role) item.appendChild(h('span', 'ml-2', role));
    item.appendChild(
      h(
        'span',
        'ml-2 text-muted dark:text-mist',
        registration.status === 'confirmed' ? 'Confirmed' : 'Cancelled by volunteer',
      ),
    );
    list.appendChild(item);
  }
  box.appendChild(list);
}

function paintAudits(audits: VolunteerAuditRecord[]) {
  const box = el<HTMLElement>('volunteer-audit-list');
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

/** Session storage key for the interrupted schedule's id and the account that started it. */
const PENDING_SERIES_KEY = '1907:volunteer-series-pending';

/** The settled account allowed to manage volunteers; null when signed out or not permitted. */
let sessionAccount: string | null = null;
let onAccountChange: (() => void) | null = null;

function trackSessionAccount(session: AuthSession) {
  if (session.status === 'initializing') return;
  const next =
    session.user && session.profile && canManageVolunteers(session.profile.role as SiteRole) ? session.user.uid : null;
  if (next === sessionAccount) return;
  sessionAccount = next;
  onAccountChange?.();
}

function countDates(count: number) {
  return `${count} ${count === 1 ? 'date' : 'dates'}`;
}

/** The approved details a finished save copies, for its confirmation. */
function approvalText(approval: SeriesApproval) {
  const template = approval.template;
  const start = typeof template.startTime === 'string' ? template.startTime : '';
  const end = typeof template.endTime === 'string' ? template.endTime : '';
  const time =
    template.timeKnown && start ? `${formatTime(start)}${end ? `–${formatTime(end)}` : ''} Eastern time` : 'Time to be announced';
  const roles = Array.isArray(template.roles)
    ? (template.roles as Array<{ name?: unknown; capacity?: unknown }>)
        .map((role) => `${String(role.name)} (${String(role.capacity)} ${role.capacity === 1 ? 'place' : 'places'})`)
        .join(', ')
    : '';
  const location = typeof template.location === 'string' && template.location.trim() ? `\n${template.location.trim()}` : '';
  return `${time}${location}\nRoles: ${roles}`;
}

/** What publishing actually did, counting only dates this run published. */
function publicationSummary(result: VolunteerSeriesPublishResult) {
  const parts = [`Published ${countDates(result.published)}.`];
  if (result.alreadyPublished) parts.push(`${countDates(result.alreadyPublished)} ${result.alreadyPublished === 1 ? 'was' : 'were'} already published.`);
  if (result.leftAsIs.length) {
    parts.push(
      `Left as they are: ${result.leftAsIs.map((item) => `${formatDateWithWeekday(item.date)} (${statusLabel(item.status).toLowerCase()})`).join(', ')}.`,
    );
  }
  return parts.join(' ');
}

function seriesSavedMessage(result: VolunteerSeriesResult, title: string) {
  const saved =
    result.created === result.total
      ? `Saved ${countDates(result.total)} of “${title}”`
      : `Saved ${result.created} more of the ${countDates(result.total)} of “${title}”`;
  return result.publication ? `${saved}. ${publicationSummary(result.publication)}` : `${saved} as drafts.`;
}

export function initAdminVolunteersPage() {
  let started = false;
  subscribeToAuthSession((session) => {
    trackSessionAccount(session);
    const ready = document.querySelector('[data-admin-ready]');
    if (!(ready instanceof HTMLElement) || ready.hidden) return;
    if (!session.user || !session.profile || !canManageVolunteers(session.profile.role as SiteRole)) {
      setStatus(
        'Volunteer management requires a volunteer organizer or administrator role, with Firebase configured.',
        true,
      );
      return;
    }
    if (!operationalMutationsAllowed()) {
      setStatus(
        'Volunteer writes are disabled on Hosting preview domains. Use Auth/Firestore emulators for write testing.',
        true,
      );
      return;
    }
    if (started) return;
    started = true;

    const uid = session.user.uid;
    const state: EditorState = { selectedId: null, loadedDoc: null, loadedUpdatedAt: 0, loadedConfirmed: 0, restrictedSourceUrl: null };
    let managedItems: VolunteerOpportunityDoc[] = [];
    let managedCursor: QueryDocumentSnapshot<DocumentData> | null = null;
    let managedHasMore = false;
    let rosterItems: VolunteerRegistrationDoc[] = [];
    let rosterCursor: QueryDocumentSnapshot<DocumentData> | null = null;
    let rosterHasMore = false;
    let auditItems: VolunteerAuditRecord[] = [];
    let auditCursor: QueryDocumentSnapshot<DocumentData> | null = null;
    let auditHasMore = false;
    const opLock = new OperationLock();
    const staleEditor = new StaleEditorGuard();
    const form = el<HTMLFormElement>('volunteer-opportunity-form');
    const formUi = new FormController({
      form,
      summary: el<HTMLElement>('volunteer-form-summary'),
      fieldMap,
      snapshot: () => JSON.stringify(readForm(state.loadedConfirmed)),
      revalidate: () => {
        const checked = validateForm(readForm(state.loadedConfirmed));
        return checked.ok ? [] : fieldErrorsFromZod(checked.error);
      },
    });
    const releaseUnload = formUi.guardUnload(true);

    const saveAction = createAsyncAction(el<HTMLButtonElement>('vo-save'), { busy: 'Saving…' }, opLock);
    const publishAction = createAsyncAction(el<HTMLButtonElement>('vo-publish'), { busy: 'Publishing…' }, opLock);
    const cancelAction = createAsyncAction(el<HTMLButtonElement>('vo-cancel'), { busy: 'Cancelling…' }, opLock);
    const completeAction = createAsyncAction(el<HTMLButtonElement>('vo-complete'), { busy: 'Completing…' }, opLock);
    const archiveAction = createAsyncAction(el<HTMLButtonElement>('vo-archive'), { busy: 'Archiving…' }, opLock);

    const setControlsBusy = (busy: boolean) => {
      for (const id of [
        'vo-new',
        'vo-refresh',
        'vo-save',
        'vo-preview',
        'vo-publish',
        'vo-cancel',
        'vo-complete',
        'vo-archive',
        'vo-load-more',
        'vo-roster-load-more',
        'vo-audit-load-more',
        'vo-series-finish',
        'vo-series-publish',
      ]) {
        const node = document.getElementById(id);
        if (node instanceof HTMLButtonElement) node.disabled = busy || node.classList.contains('is-loading');
      }
      for (const button of document.querySelectorAll<HTMLButtonElement>('[data-opportunity-id], [data-series-occurrence]')) {
        button.disabled = busy;
      }
    };
    opLock.subscribe(setControlsBusy);

    for (const id of ['vo-timeKnown', 'vo-status', 'vo-verification', 'vo-origin', 'vo-contactVisibility']) {
      el<HTMLElement>(id).addEventListener('change', syncAll);
    }
    el<HTMLSelectElement>('vo-groupId').addEventListener('change', paintSponsorChangeNote);

    const rolesBox = el<HTMLElement>('vo-roles');
    rolesBox.addEventListener('input', syncRoles);
    rolesBox.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const remove = target.closest('[data-role-remove]');
      if (!(remove instanceof HTMLButtonElement) || remove.disabled) return;
      const row = remove.closest('[data-role-row]');
      const next = row?.nextElementSibling ?? row?.previousElementSibling;
      row?.remove();
      syncRoles();
      next?.querySelector<HTMLInputElement>('[data-role-name]')?.focus();
      form.dispatchEvent(new Event('input', { bubbles: true }));
    });
    el<HTMLButtonElement>('vo-add-role').addEventListener('click', () => {
      if (roleRows().length >= MAX_VOLUNTEER_ROLES) return;
      addRoleRow({ name: '', description: null, capacity: 1, confirmed: 0 });
      syncRoles();
      roleRows().at(-1)?.querySelector<HTMLInputElement>('[data-role-name]')?.focus();
      form.dispatchEvent(new Event('input', { bubbles: true }));
    });

    void loadLocalGroupOptions(el<HTMLSelectElement>('vo-groupId'));

    const loadIntoEditor = async (doc: VolunteerOpportunityDoc | null) => {
      state.selectedId = doc?.id ?? null;
      state.loadedDoc = doc;
      state.loadedUpdatedAt = timestampMillis(doc?.updatedAt);
      state.loadedConfirmed = doc?.confirmedCount ?? 0;
      fillForm(doc);
      paintStaffing(doc);
      state.restrictedSourceUrl = null;
      paintRestrictedSource(null);
      if (doc?.id) {
        try {
          const privateMeta = await getVolunteerOpportunityPrivate(doc.id);
          state.restrictedSourceUrl = privateMeta?.restrictedSourceUrl ?? null;
          paintRestrictedSource(privateMeta);
          if (doc.contactVisibility === 'organizers-only' && privateMeta?.organizerContactLabel) {
            el<HTMLInputElement>('vo-contactLabel').value = privateMeta.organizerContactLabel;
          }
        } catch {
          // Private read failure leaves the public form fields as-is.
        }
      }
      formUi.clearErrors();
      formUi.markClean();
      staleEditor.clear();
      syncSaveButtonLabel();
      const preview = document.getElementById('vo-preview-panel');
      if (preview instanceof HTMLElement) preview.hidden = true;
      await paintSeriesPanel(doc?.seriesId ?? null);
    };

    const refreshList = async (append = false) => {
      const page = await listManagedVolunteerOpportunitiesPage(undefined, append ? managedCursor : null);
      managedItems = append
        ? [...managedItems, ...page.items.filter((item) => !managedItems.some((existing) => existing.id === item.id))]
        : page.items;
      managedCursor = page.nextCursor;
      managedHasMore = Boolean(page.nextCursor);
      renderOpportunityList(managedItems, state.selectedId);
      setPagedButton('vo-load-more', managedHasMore, 'Load more opportunities');
      return managedItems;
    };

    const refreshRoster = async (opportunityId: string | null, append = false) => {
      const box = el<HTMLElement>('volunteer-roster-list');
      if (!opportunityId) {
        rosterItems = [];
        rosterCursor = null;
        rosterHasMore = false;
        box.replaceChildren(h('p', 'text-muted dark:text-mist', 'Select an opportunity to see its roster.'));
        setPagedButton('vo-roster-load-more', false, 'Load more roster entries');
        return;
      }
      const page = await listOpportunityRegistrationsPage(opportunityId, undefined, append ? rosterCursor : null);
      rosterItems = append
        ? [
            ...rosterItems,
            ...page.items.filter((item) => !rosterItems.some((existing) => existing.id === item.id)),
          ]
        : page.items;
      rosterCursor = page.nextCursor;
      rosterHasMore = Boolean(page.nextCursor);
      paintRoster(rosterItems, state.loadedDoc);
      setPagedButton('vo-roster-load-more', rosterHasMore, 'Load more roster entries');
    };

    const refreshAudits = async (opportunityId: string | null, append = false) => {
      const box = el<HTMLElement>('volunteer-audit-list');
      if (!opportunityId) {
        auditItems = [];
        auditCursor = null;
        auditHasMore = false;
        box.replaceChildren(
          h('p', 'text-muted dark:text-mist', 'Select an opportunity to see its audit history.'),
        );
        setPagedButton('vo-audit-load-more', false, 'Load more audit entries');
        return;
      }
      const page = await listOpportunityAuditsPage(opportunityId, undefined, append ? auditCursor : null);
      auditItems = append ? [...auditItems, ...page.items] : page.items;
      auditCursor = page.nextCursor;
      auditHasMore = Boolean(page.nextCursor);
      paintAudits(auditItems);
      setPagedButton('vo-audit-load-more', auditHasMore, 'Load more audit entries');
    };

    const refreshPanels = async () => {
      await Promise.all([refreshRoster(state.selectedId), refreshAudits(state.selectedId)]);
    };

    /** After a committed write: refresh list/roster/audits without ever re-running the write. */
    const afterCommit = async (message: string) => {
      try {
        await refreshList();
        await refreshPanels();
        setStatus(message);
        notify(message, 'success');
      } catch (error) {
        setStatus(
          `${message} The list or roster could not refresh (${humanizeError(error)}). Do not save again — the write already succeeded.`,
          true,
        );
        notify('Saved, but the list could not refresh. Do not duplicate the save.', 'error');
      }
    };

    const reportFailure = (error: unknown) => {
      if (error instanceof ZodError) formUi.showFieldErrors(fieldErrorsFromZod(error));
      else formUi.showFailure(error);
      setStatus(humanizeError(error), true);
      notify(humanizeError(error), 'error');
    };

    /**
     * The schedule the last confirmed save started, kept after a failure so pressing Save or Publish
     * again continues the same schedule (deterministic ids, no duplicates). It belongs to the account
     * that started it and is dropped when the account changes or loses volunteer management.
     */
    let pendingSeries: { seriesId: string; uid: string } | null = null;
    const rememberPending = (value: { seriesId: string; uid: string } | null) => {
      pendingSeries = value;
      try {
        if (value) sessionStorage.setItem(PENDING_SERIES_KEY, JSON.stringify(value));
        else sessionStorage.removeItem(PENDING_SERIES_KEY);
      } catch {
        // Without session storage, recovery after a reload uses the schedule panel only.
      }
    };
    try {
      const stored = JSON.parse(sessionStorage.getItem(PENDING_SERIES_KEY) ?? 'null') as { seriesId?: unknown; uid?: unknown } | null;
      if (stored && stored.uid === uid && typeof stored.seriesId === 'string' && isSeriesId(stored.seriesId)) {
        pendingSeries = { seriesId: stored.seriesId, uid };
      } else {
        sessionStorage.removeItem(PENDING_SERIES_KEY);
      }
    } catch {
      // Unreadable storage holds no recovery state.
    }
    let panelSeriesId: string | null = null;

    const accountCurrent = () => sessionAccount === uid;
    const reportAccountChanged = () => {
      const message =
        'The signed-in account changed or can no longer manage volunteers, so nothing more was saved. Reload this page to continue with the current account.';
      setStatus(message, true);
      notify(message, 'error');
    };
    onAccountChange = () => {
      if (accountCurrent()) return;
      rememberPending(null);
      panelSeriesId = null;
      el<HTMLElement>('vo-series-section').hidden = true;
      reportAccountChanged();
    };

    const paintSeriesPanel = async (seriesId: string | null, message = '') => {
      const section = el<HTMLElement>('vo-series-section');
      panelSeriesId = seriesId;
      if (!seriesId || !accountCurrent()) {
        section.hidden = true;
        return;
      }
      const finish = el<HTMLButtonElement>('vo-series-finish');
      const publish = el<HTMLButtonElement>('vo-series-publish');
      const summary = section.querySelector<HTMLElement>('[data-series-summary]')!;
      const list = section.querySelector<HTMLElement>('[data-series-dates]')!;
      section.querySelector<HTMLElement>('[data-series-message]')!.textContent = message;
      section.hidden = false;
      let series: VolunteerSeriesState;
      try {
        series = await getVolunteerSeriesState(seriesId);
      } catch (error) {
        summary.textContent = `The schedule could not be loaded (${humanizeError(error)}). Refresh to try again.`;
        finish.hidden = true;
        publish.hidden = true;
        list.replaceChildren();
        return;
      }
      if (panelSeriesId !== seriesId || !accountCurrent()) return;
      const planned = series.planned ?? series.occurrences.map((item) => item.startDate);
      const saved = planned.length - series.missing.length;
      section.setAttribute('data-series-id', seriesId);
      section.setAttribute('data-series-missing', String(series.missing.length));
      section.setAttribute('data-series-drafts', String(series.drafts.length));
      section.toggleAttribute('data-series-problem', Boolean(series.problem));
      if (series.problem) {
        summary.textContent = series.problem;
        finish.hidden = true;
        publish.hidden = true;
      } else {
        summary.textContent = planned.length
          ? `${seriesSummary(planned)}. ${saved} of ${planned.length} dates saved${series.drafts.length ? `, ${series.drafts.length} not yet published` : ''}.`
          : 'No dates of this schedule are saved yet.';
        finish.hidden = series.missing.length === 0;
        finish.textContent = `Finish saving (${countDates(series.missing.length)} missing)`;
        publish.hidden = series.missing.length > 0 || series.drafts.length === 0;
        publish.textContent = `Publish ${series.drafts.length} draft ${series.drafts.length === 1 ? 'date' : 'dates'}`;
      }

      const byDate = new Map(series.occurrences.map((item) => [item.startDate, item]));
      list.replaceChildren(
        ...planned.map((date) => {
          const item = h('li');
          const occurrence = byDate.get(date);
          if (!occurrence) {
            item.className = 'rounded-lg border border-dashed border-line p-3 text-sm dark:border-line-dark';
            item.setAttribute('data-series-missing-date', date);
            item.textContent = `${formatDateWithWeekday(date)} · Not saved yet`;
            return item;
          }
          const current = occurrence.id === state.selectedId;
          const button = h(
            'button',
            `btn btn-secondary w-full min-w-0 !justify-start border text-left ${current ? 'border-navy-800 dark:border-sand' : 'border-line dark:border-line-dark'}`,
          );
          button.type = 'button';
          button.setAttribute('data-series-occurrence', occurrence.id);
          if (current) button.setAttribute('aria-current', 'true');
          button.appendChild(h('span', 'font-bold text-navy-900 dark:text-fog', formatDateWithWeekday(date)));
          const staffing = opportunityRoles(occurrence)
            .map((role) => `${role.name} ${role.confirmed} / ${role.capacity}`)
            .join(' · ');
          button.appendChild(
            h('span', 'mt-1 block text-sm font-normal text-muted dark:text-mist', `${statusLabel(occurrence.status)} · ${staffing}`),
          );
          item.appendChild(button);
          return item;
        }),
      );
      if (opLock.isBusy) setControlsBusy(true);
    };

    const seriesProgress = (progress: VolunteerSeriesProgress) => {
      if (!accountCurrent()) return;
      setStatus(
        progress.phase === 'save'
          ? `Saving dates: ${progress.done} of ${progress.total} saved…`
          : `Publishing dates: ${progress.done} of ${progress.total} checked, ${progress.published ?? 0} published…`,
      );
    };

    /** After a series write: show its first date when the form may be replaced, and the schedule panel. */
    const showSeriesResult = async (seriesId: string, message: string, loadFirst: boolean) => {
      if (!accountCurrent()) return;
      if (loadFirst) {
        const series = await getVolunteerSeriesState(seriesId).catch(() => null);
        const first = series?.occurrences[0] ?? null;
        if (first) await loadIntoEditor(first);
      }
      await afterCommit(message);
      await paintSeriesPanel(seriesId).catch(() => undefined);
    };

    const reportSeriesFailure = async (seriesId: string, error: unknown) => {
      if (!accountCurrent()) return;
      const explained =
        error instanceof VolunteerSeriesIncompleteError ||
        error instanceof VolunteerSeriesReviewError ||
        error instanceof VolunteerSeriesMismatchError;
      const message = explained ? error.message : `${humanizeError(error)} Nothing has been published unless the schedule below says so.`;
      if (error instanceof VolunteerSeriesReviewError && pendingSeries?.seriesId === seriesId) rememberPending(null);
      setStatus(message, true);
      notify(message, 'error');
      try {
        const series = await getVolunteerSeriesState(seriesId);
        if (series.occurrences.length) await paintSeriesPanel(seriesId, message);
        else setStatus(`${humanizeError(error)} Nothing was saved. Choose Save or Publish again to retry.`, true);
      } catch {
        // The status line already explains the failure.
      }
    };

    /** After a reload, show the schedule an interrupted save left behind. */
    const showInterruptedSeries = async () => {
      const seriesId = pendingSeries?.seriesId;
      if (!seriesId || !accountCurrent()) return;
      const series = await getVolunteerSeriesState(seriesId).catch(() => null);
      if (!series || !series.occurrences.length || (!series.problem && !series.missing.length && !series.drafts.length)) {
        if (series) rememberPending(null);
        return;
      }
      const message =
        'A save of this repeating schedule was interrupted. Finish saving it here, or fill in the form and choose Save or Publish; a form that differs is saved as a separate schedule.';
      await paintSeriesPanel(seriesId, message);
      setStatus(message);
    };

    /** Save a repeating schedule from the form. Returns false when it is not repeating. */
    const runSeries = async (publish: boolean): Promise<boolean> => {
      if (!isRepeating()) return false;
      if (!accountCurrent()) {
        reportAccountChanged();
        return true;
      }
      const payload = { ...readForm(0), endDate: null, status: publish ? ('open' as const) : ('draft' as const) };
      const checked = validateForm(payload);
      if (!checked.ok) {
        formUi.showFieldErrors(fieldErrorsFromZod(checked.error));
        setStatus('Please fix the highlighted fields.', true);
        notify('Please fix the highlighted fields.', 'error');
        return true;
      }
      const plan = paintSchedule();
      if (!plan || !plan.ok) {
        const message = plan?.error ?? 'Check the repeating schedule.';
        setStatus(message, true);
        notify(message, 'error');
        el<HTMLInputElement>('vo-lastDate').focus();
        return true;
      }
      let approval: SeriesApproval;
      try {
        approval = prepareVolunteerSeriesApproval(checked.data, plan.dates);
      } catch (error) {
        reportFailure(error);
        return true;
      }
      const title = checked.data.title.trim();

      // A retry continues the interrupted schedule only when the form still describes it exactly.
      let seriesId = pendingSeries?.uid === uid ? pendingSeries.seriesId : null;
      let alreadySaved = 0;
      let intro = '';
      if (seriesId) {
        let earlier: VolunteerSeriesState;
        try {
          earlier = await getVolunteerSeriesState(seriesId);
        } catch (error) {
          const message = `The interrupted schedule could not be checked (${humanizeError(error)}). Nothing was saved. Try again.`;
          setStatus(message, true);
          notify(message, 'error');
          return true;
        }
        if (earlier.problem) {
          rememberPending(null);
          const message = `${earlier.problem} Choose Save or Publish again to save this form as a new schedule.`;
          setStatus(message, true);
          notify(message, 'error');
          await paintSeriesPanel(seriesId, message);
          return true;
        }
        if (earlier.approval) {
          const changes = seriesApprovalChanges(earlier.approval, approval);
          if (changes.length) {
            intro = `An earlier save of “${String(earlier.approval.template.title)}” was interrupted after ${earlier.occurrences.length} of ${countDates(earlier.approval.dates.length)}, and this form no longer matches it (changed: ${changes.join(', ')}).\n\nChoosing OK saves this form as a separate, new schedule. The earlier schedule's saved dates stay unpublished drafts; finish or archive them from its schedule panel.\n\n`;
            seriesId = null;
          } else {
            alreadySaved = earlier.occurrences.length;
          }
        }
      }

      const skipped = plan.excluded.length ? `\nSkipping: ${plan.excluded.map(formatDate).join(', ')}.` : '';
      const details = `${seriesSummary(plan.dates)}\n${scheduleTimeText()}\n${scheduleRolesText()}${skipped}`;
      const question = alreadySaved
        ? `Finish saving the interrupted schedule “${title}”? ${alreadySaved} of ${plan.dates.length} dates are already saved; the other ${countDates(plan.dates.length - alreadySaved)} will be saved now${
            publish ? ', and then every draft date published' : ' as drafts'
          }.\n\n${details}`
        : `${intro}${publish ? 'Publish' : 'Save'} ${plan.dates.length} separate shifts for “${title}”?\n\n${details}\n\nEach date gets its own sign-ups and places. ${
            publish ? 'Members can sign up once every date is saved and published.' : 'They stay private drafts until you publish them.'
          }`;
      if (!window.confirm(question)) {
        setStatus('Nothing was saved.');
        return true;
      }
      if (!accountCurrent()) {
        reportAccountChanged();
        return true;
      }
      seriesId ??= newSeriesId();
      rememberPending({ seriesId, uid });
      try {
        const result = await saveVolunteerSeries({ seriesId, approval, publish }, uid, seriesProgress);
        if (!accountCurrent()) return true;
        rememberPending(null);
        formUi.markClean();
        await showSeriesResult(seriesId, seriesSavedMessage(result, title), true);
      } catch (error) {
        await reportSeriesFailure(seriesId, error);
      }
      return true;
    };

    /** The panel's schedule, re-read just before acting, or null after reporting why it cannot be used. */
    const readPanelSeries = async (seriesId: string): Promise<VolunteerSeriesState | null> => {
      try {
        const series = await getVolunteerSeriesState(seriesId);
        if (series.problem || !series.approval) {
          await paintSeriesPanel(seriesId, series.problem ?? '');
          if (series.problem) setStatus(series.problem, true);
          return null;
        }
        return series;
      } catch (error) {
        const message = `The schedule could not be checked (${humanizeError(error)}). Nothing was changed.`;
        setStatus(message, true);
        notify(message, 'error');
        return null;
      }
    };

    el<HTMLButtonElement>('vo-series-finish').addEventListener('click', () => {
      const seriesId = panelSeriesId;
      if (!seriesId || opLock.isBusy) return;
      if (!accountCurrent()) {
        reportAccountChanged();
        return;
      }
      void opLock.run(async () => {
        const series = await readPanelSeries(seriesId);
        if (!series?.approval || !accountCurrent()) return;
        if (!series.missing.length) {
          await paintSeriesPanel(seriesId, 'Every date of this schedule is already saved.');
          return;
        }
        const confirmed = window.confirm(
          `Save the ${countDates(series.missing.length)} of “${String(series.approval.template.title)}” that are missing (${series.missing
            .map(formatDateWithWeekday)
            .join(', ')}) as drafts?\n\nThey are created from the details approved when this schedule was first saved:\n${approvalText(
            series.approval,
          )}\n\nChanges made to individual dates since then are not copied.`,
        );
        if (!confirmed) return;
        const loadFirst = !formUi.isDirty() || pendingSeries?.seriesId === seriesId;
        try {
          const result = await saveVolunteerSeries({ seriesId, publish: false }, uid, seriesProgress);
          if (!accountCurrent()) return;
          if (pendingSeries?.seriesId === seriesId) {
            rememberPending(null);
            formUi.markClean();
          }
          await showSeriesResult(
            seriesId,
            `Finished saving the schedule: ${result.created} more ${result.created === 1 ? 'date' : 'dates'} saved as drafts.`,
            loadFirst,
          );
        } catch (error) {
          await reportSeriesFailure(seriesId, error);
        }
      });
    });

    el<HTMLButtonElement>('vo-series-publish').addEventListener('click', () => {
      const seriesId = panelSeriesId;
      if (!seriesId || opLock.isBusy) return;
      if (!accountCurrent()) {
        reportAccountChanged();
        return;
      }
      void opLock.run(async () => {
        const series = await readPanelSeries(seriesId);
        if (!series?.approval || !accountCurrent()) return;
        const confirmed = window.confirm(
          `Publish the ${countDates(series.drafts.length)} of “${String(series.approval.template.title)}” that are still drafts?\n\nDates that are already published, or were cancelled, completed or archived, are left as they are. Members can then sign up for each published date.`,
        );
        if (!confirmed) return;
        try {
          const result = await publishVolunteerSeries(seriesId, uid, seriesProgress);
          if (!accountCurrent()) return;
          if (pendingSeries?.seriesId === seriesId) rememberPending(null);
          await showSeriesResult(seriesId, publicationSummary(result), !formUi.isDirty());
        } catch (error) {
          await reportSeriesFailure(seriesId, error);
        }
      });
    });

    el<HTMLElement>('vo-series-section').addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const button = target.closest('[data-series-occurrence]');
      const id = button?.getAttribute('data-series-occurrence');
      if (!id || (button instanceof HTMLButtonElement && button.disabled)) return;
      void opLock.run(() => select(id));
    });

    for (const id of ['vo-repeats', 'vo-lastDate', 'vo-ordinalWeek', 'vo-startDate']) {
      el<HTMLElement>(id).addEventListener('change', () => paintSchedule());
    }
    form.addEventListener('input', (event) => {
      if (event.target instanceof HTMLElement && event.target.hasAttribute('data-schedule-date')) return;
      if (isRepeating()) paintSchedule();
    });
    el<HTMLElement>('vo-schedule').addEventListener('change', (event) => {
      const box = event.target;
      if (!(box instanceof HTMLInputElement) || !box.hasAttribute('data-schedule-date')) return;
      const date = box.getAttribute('data-schedule-date')!;
      if (box.checked) scheduleExcluded.delete(date);
      else scheduleExcluded.add(date);
      paintSchedule();
    });

    /** Re-read the record and compare updatedAt before any write against an existing opportunity. */
    const ensureFresh = async (): Promise<boolean> => {
      if (!state.selectedId) return true;
      if (staleEditor.needsReconcile) {
        setStatus(STALE_MESSAGE, true);
        notify(STALE_MESSAGE, 'error');
        return false;
      }
      const latest = await getVolunteerOpportunity(state.selectedId);
      if (!latest) {
        staleEditor.markStale();
        setStatus('This opportunity no longer exists. Refresh the list.', true);
        notify('This opportunity no longer exists.', 'error');
        return false;
      }
      if (timestampMillis(latest.updatedAt) !== state.loadedUpdatedAt) {
        staleEditor.markStale();
        setStatus(STALE_MESSAGE, true);
        notify(STALE_MESSAGE, 'error');
        return false;
      }
      return true;
    };

    const select = async (requestedId: string) => {
      if (formUi.isDirty() && !window.confirm('Discard unsaved changes to this opportunity?')) return;
      let doc: VolunteerOpportunityDoc | null;
      try {
        doc = await getVolunteerOpportunity(requestedId);
      } catch (error) {
        setStatus(`Could not load that opportunity (${humanizeError(error)}). Your previous selection is unchanged.`, true);
        notify('Could not load the selected opportunity. Previous selection kept.', 'error');
        return;
      }
      if (!doc) {
        setStatus('That opportunity was not found. Refresh the list and try again.', true);
        notify('Opportunity not found. Previous selection kept.', 'error');
        return;
      }
      await loadIntoEditor(doc);
      try {
        await refreshList();
        await refreshPanels();
      } catch (error) {
        setStatus(
          `Editing “${doc.title}”, but the list, roster, or audit history could not refresh (${humanizeError(error)}).`,
          true,
        );
        return;
      }
      setStatus(`Editing “${doc.title}”.`);
    };

    el<HTMLElement>('volunteer-opportunity-list').addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const button = target.closest('[data-opportunity-id]');
      if (!(button instanceof HTMLElement)) return;
      const id = button.getAttribute('data-opportunity-id');
      if (!id) return;
      void opLock.run(() => select(id));
    });

    el<HTMLButtonElement>('vo-new').addEventListener('click', () => {
      void opLock.run(async () => {
        if (formUi.isDirty() && !window.confirm('Discard unsaved changes to this opportunity?')) return;
        await loadIntoEditor(null);
        try {
          await refreshList();
          await refreshPanels();
        } catch {
          // The empty editor is still usable.
        }
        setStatus('New opportunity draft.');
      });
    });

    el<HTMLButtonElement>('vo-refresh').addEventListener('click', () => {
      void opLock.run(async () => {
        try {
          await refreshList(false);
          if (state.selectedId) {
            if (formUi.isDirty() && !window.confirm('Reload the selected opportunity and discard unsaved edits?')) {
              await refreshPanels();
              setStatus('List refreshed. Your edits were kept.');
              return;
            }
            const doc = await getVolunteerOpportunity(state.selectedId);
            if (doc) await loadIntoEditor(doc);
            else await loadIntoEditor(null);
          }
          await refreshPanels();
          setStatus('Refreshed.');
        } catch (error) {
          setStatus(`Refresh failed: ${humanizeError(error)}`, true);
          notify(humanizeError(error), 'error');
        }
      });
    });

    el<HTMLButtonElement>('vo-load-more').addEventListener('click', () => {
      void opLock.run(async () => {
        try {
          await refreshList(true);
          setStatus(`Showing ${managedItems.length} opportunities.`);
        } catch (error) {
          setStatus(`Could not load more opportunities (${humanizeError(error)}).`, true);
          setPagedButton('vo-load-more', managedHasMore, 'Load more opportunities');
        }
      });
    });

    el<HTMLButtonElement>('vo-roster-load-more').addEventListener('click', () => {
      void opLock.run(async () => {
        try {
          await refreshRoster(state.selectedId, true);
        } catch (error) {
          setStatus(`Could not load more roster entries (${humanizeError(error)}).`, true);
          setPagedButton('vo-roster-load-more', rosterHasMore, 'Load more roster entries');
        }
      });
    });

    el<HTMLButtonElement>('vo-audit-load-more').addEventListener('click', () => {
      void opLock.run(async () => {
        try {
          await refreshAudits(state.selectedId, true);
        } catch (error) {
          setStatus(`Could not load more audit entries (${humanizeError(error)}).`, true);
          setPagedButton('vo-audit-load-more', auditHasMore, 'Load more audit entries');
        }
      });
    });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void saveAction.run(async () => {
        if (await runSeries(false)) return;
        const saveMode = el<HTMLButtonElement>('vo-save').getAttribute('data-save-mode') || 'draft';
        const payload =
          saveMode === 'draft'
            ? { ...readForm(state.loadedConfirmed), status: 'draft' as const }
            : readForm(state.loadedConfirmed);
        const checked = validateForm(payload);
        if (!checked.ok) {
          formUi.showFieldErrors(fieldErrorsFromZod(checked.error));
          setStatus('Please fix the highlighted fields.', true);
          notify('Please fix the highlighted fields.', 'error');
          return;
        }
        try {
          if (!(await ensureFresh())) return;
          const saved = state.selectedId
            ? await updateVolunteerOpportunity(state.selectedId, checked.data, uid, {
                sourceReleaseConfirmed: sourceReleaseConfirmed(),
              })
            : await createVolunteerOpportunity(checked.data, uid);
          const reloaded = await getVolunteerOpportunity(saved.id).catch(() => null);
          await loadIntoEditor(reloaded ?? saved);
          await afterCommit(
            saveMode === 'draft'
              ? `Saved draft “${saved.title}”.`
              : `Saved changes to “${saved.title}” (${statusLabel(saved.status)}).`,
          );
        } catch (error) {
          reportFailure(error);
        }
      });
    });

    el<HTMLButtonElement>('vo-preview').addEventListener('click', () => {
      const payload = readForm(state.loadedConfirmed);
      const panel = el<HTMLElement>('vo-preview-panel');
      const body = el<HTMLElement>('vo-preview-body');
      body.replaceChildren();
      const lines: Array<[string, string]> = [
        ['Title', payload.title || '(untitled)'],
        ['Status', statusLabel(String(payload.status))],
        [
          'When',
          opportunityWhen({
            ...payload,
            roles: undefined,
            id: state.selectedId || 'preview',
            confirmedCount: state.loadedConfirmed,
            createdAt: null,
            updatedAt: null,
            demonstration: false,
          } as VolunteerOpportunityDoc),
        ],
        ['Location', payload.location || 'Not stated'],
        ['Capacity', `${state.loadedConfirmed} of ${payload.volunteersRequested || '?'} confirmed`],
        [
          'Contact',
          payload.contactVisibility === 'none'
            ? 'No public contact'
            : `${payload.contactVisibility}: ${payload.contactLabel || '(blank)'}`,
        ],
        [
          'Roles',
          payload.roles
            .map((role) => `${role.name.trim() || '(unnamed)'}: ${Number.isFinite(role.capacity) ? role.capacity : '?'}`)
            .join(' · '),
        ],
        [
          'Sponsor',
          payload.groupId ? el<HTMLSelectElement>('vo-groupId').selectedOptions[0]?.text ?? payload.groupId : 'None',
        ],
        ['Experience, qualifications or training', payload.skills || 'None listed'],
      ];
      for (const [label, value] of lines) {
        const row = h('p');
        row.appendChild(h('strong', undefined, `${label}: `));
        row.appendChild(document.createTextNode(value));
        body.appendChild(row);
      }
      const description = h('p', 'whitespace-pre-line', payload.description || '');
      body.appendChild(description);
      panel.hidden = false;
      setStatus('Preview uses the current unsaved form values. Nothing was written.');
    });

    el<HTMLButtonElement>('vo-publish').addEventListener('click', async () => {
      if (opLock.isBusy) return;
      await publishAction.run(async () => {
        if (await runSeries(true)) return;
        const payload = { ...readForm(state.loadedConfirmed), status: 'open' as const };
        const checked = validateForm(payload);
        if (!checked.ok) {
          formUi.showFieldErrors(fieldErrorsFromZod(checked.error));
          setStatus('Please fix the highlighted fields before publishing.', true);
          notify('Please fix the highlighted fields before publishing.', 'error');
          return;
        }
        if (!requireRestrictedSourceRelease()) return;
        try {
          if (!(await ensureFresh())) return;
          const saved = state.selectedId
            ? await updateVolunteerOpportunity(state.selectedId, checked.data, uid, {
                sourceReleaseConfirmed: sourceReleaseConfirmed(),
              })
            : await createVolunteerOpportunity(checked.data, uid);
          const reloaded = await getVolunteerOpportunity(saved.id).catch(() => null);
          await loadIntoEditor(reloaded ?? saved);
          await afterCommit(`Published “${saved.title}” (${statusLabel(saved.status)}).`);
        } catch (error) {
          reportFailure(error);
        }
      });
    });

    const statusChange = (
      action: ReturnType<typeof createAsyncAction>,
      button: string,
      next: OpportunityStatus,
      verb: string,
      past: string,
    ) => {
      el<HTMLButtonElement>(button).addEventListener('click', async () => {
        if (opLock.isBusy) return;
        if (!state.selectedId) {
          setStatus(`Save the opportunity before you ${verb} it.`, true);
          notify(`Save the opportunity before you ${verb} it.`, 'error');
          return;
        }
        if (formUi.isDirty() && !window.confirm(`You have unsaved changes. ${verb[0]!.toUpperCase()}${verb.slice(1)} this opportunity anyway?`)) {
          return;
        }
        const seriesDate = state.loadedDoc?.seriesId ? state.loadedDoc.startDate : null;
        if (
          seriesDate &&
          !window.confirm(
            `${verb[0]!.toUpperCase()}${verb.slice(1)} only ${formatDateWithWeekday(seriesDate)}?\n\nOther dates of this schedule and their sign-ups stay as they are. Volunteers for this date are not moved to another date.`,
          )
        ) {
          return;
        }
        await action.run(async () => {
          try {
            if (!(await ensureFresh())) return;
            const notice =
              next === 'cancelled'
                ? el<HTMLTextAreaElement>('vo-cancelNotice').value.trim() || 'This opportunity has been cancelled.'
                : undefined;
            const saved = await setVolunteerOpportunityStatus(state.selectedId!, next, uid, {
              cancellationNotice: notice,
            });
            const reloaded = await getVolunteerOpportunity(saved.id).catch(() => null);
            await loadIntoEditor(reloaded ?? saved);
            await afterCommit(`${past} “${saved.title}”.`);
          } catch (error) {
            reportFailure(error);
          }
        });
      });
    };
    statusChange(cancelAction, 'vo-cancel', 'cancelled', 'cancel', 'Cancelled');
    statusChange(completeAction, 'vo-complete', 'completed', 'complete', 'Completed');
    statusChange(archiveAction, 'vo-archive', 'archived', 'archive', 'Archived');

    window.addEventListener('pagehide', () => releaseUnload());

    void (async () => {
      try {
        await loadIntoEditor(null);
        await refreshList();
        await refreshRoster(null);
        await refreshAudits(null);
        setStatus('Ready. Drafts stay private until published.');
        const requested = new URLSearchParams(location.search).get('edit');
        if (requested) await select(requested);
        await showInterruptedSeries();
      } catch (error) {
        setStatus(`Could not load opportunities (${humanizeError(error)}).`, true);
      }
    })();
  });
}

if (document.querySelector('[data-admin-volunteers]')) {
  initAdminVolunteersPage();
}
