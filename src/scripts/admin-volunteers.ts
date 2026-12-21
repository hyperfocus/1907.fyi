import { ZodError } from 'astro/zod';
import { canManageVolunteers, type SiteRole } from '../lib/access';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import {
  createVolunteerOpportunity,
  getVolunteerOpportunity,
  getVolunteerOpportunityPrivate,
  listManagedVolunteerOpportunitiesPage,
  listOpportunityAuditsPage,
  listOpportunityRegistrationsPage,
  setVolunteerOpportunityStatus,
  updateVolunteerOpportunity,
} from '../lib/firebase/volunteer-opportunities';
import { listPublicGroups, organizationClientDb } from '../lib/firebase/organization';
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
import { subscribeToAuthSession } from '../lib/firebase/session';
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

function readStandingLabels(): { id: string; name: string }[] {
  const node = document.getElementById('organization-standing-labels');
  if (!(node instanceof HTMLScriptElement) || !node.textContent) return [];
  try {
    const parsed = JSON.parse(node.textContent) as { id: string; name: string }[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Local groups with a current public profile, loaded once. Standing committees are built in. */
let localSponsors: { id: string; name: string }[] = [];

function paintSponsorOptions(selected: string) {
  const select = el<HTMLSelectElement>('vo-groupId');
  const options: { id: string; name: string }[] = [...readStandingLabels(), ...localSponsors];
  select.replaceChildren(new Option('None', ''));
  for (const option of options) select.appendChild(new Option(option.name, option.id));
  if (selected && !options.some((option) => option.id === selected)) {
    select.appendChild(new Option(`${selected} (no current public profile; kept as saved)`, selected));
  }
  select.value = selected;
}

const STALE_MESSAGE =
  'This opportunity changed since you opened it (for example a member signed up or cancelled). Your edits are preserved, but saving stays blocked until you reload the opportunity from the list.';

interface EditorState {
  selectedId: string | null;
  loadedDoc: VolunteerOpportunityDoc | null;
  /** updatedAt of the record as loaded into the form. */
  loadedUpdatedAt: number;
  loadedConfirmed: number;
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
  paintSponsorOptions(data.groupId);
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
  syncAll();
}

function syncAll() {
  const known = el<HTMLInputElement>('vo-timeKnown').checked;
  el<HTMLInputElement>('vo-startTime').disabled = !known;
  el<HTMLInputElement>('vo-endTime').disabled = !known;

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
  if (!(button instanceof HTMLButtonElement)) return;
  const selectedId = el<HTMLInputElement>('vo-id').value.trim();
  const status = el<HTMLSelectElement>('vo-status').value;
  const isNewOrDraft = !selectedId || status === 'draft';
  button.textContent = isNewOrDraft ? 'Save draft' : 'Save changes';
  button.setAttribute('data-save-mode', isNewOrDraft ? 'draft' : 'changes');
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
    const button = h('button', `btn btn-secondary min-w-0 !justify-start text-left border ${active}`);
    button.type = 'button';
    button.setAttribute('data-opportunity-id', item.id);
    button.appendChild(h('span', 'font-bold text-navy-900 dark:text-fog', item.title));
    button.appendChild(
      h(
        'span',
        'mt-1 block text-sm font-normal text-muted dark:text-mist',
        `${item.startDate} · ${statusLabel(item.status)} · ${item.confirmedCount}/${item.volunteersRequested}`,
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

export function initAdminVolunteersPage() {
  let started = false;
  subscribeToAuthSession((session) => {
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
    const state: EditorState = { selectedId: null, loadedDoc: null, loadedUpdatedAt: 0, loadedConfirmed: 0 };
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
      ]) {
        const node = document.getElementById(id);
        if (node instanceof HTMLButtonElement) node.disabled = busy || node.classList.contains('is-loading');
      }
      for (const button of document.querySelectorAll<HTMLButtonElement>('[data-opportunity-id]')) {
        button.disabled = busy;
      }
    };
    opLock.subscribe(setControlsBusy);

    for (const id of ['vo-timeKnown', 'vo-status', 'vo-verification', 'vo-origin', 'vo-contactVisibility']) {
      el<HTMLElement>(id).addEventListener('change', syncAll);
    }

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

    void (async () => {
      try {
        const groups = await listPublicGroups(organizationClientDb());
        localSponsors = groups
          .filter((group) => group.groupId.startsWith('local-'))
          .map((group) => ({ id: group.groupId, name: group.name || group.groupId }))
          .sort((a, b) => a.name.localeCompare(b.name));
        paintSponsorOptions(el<HTMLSelectElement>('vo-groupId').value);
      } catch {
        // Standing committees remain available; local groups need a readable public profile.
      }
    })();

    const loadIntoEditor = async (doc: VolunteerOpportunityDoc | null) => {
      state.selectedId = doc?.id ?? null;
      state.loadedDoc = doc;
      state.loadedUpdatedAt = timestampMillis(doc?.updatedAt);
      state.loadedConfirmed = doc?.confirmedCount ?? 0;
      fillForm(doc);
      paintStaffing(doc);
      if (doc?.id && doc.contactVisibility === 'organizers-only') {
        try {
          const privateMeta = await getVolunteerOpportunityPrivate(doc.id);
          if (privateMeta?.organizerContactLabel) {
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
            ? await updateVolunteerOpportunity(state.selectedId, checked.data, uid)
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
        const payload = { ...readForm(state.loadedConfirmed), status: 'open' as const };
        const checked = validateForm(payload);
        if (!checked.ok) {
          formUi.showFieldErrors(fieldErrorsFromZod(checked.error));
          setStatus('Please fix the highlighted fields before publishing.', true);
          notify('Please fix the highlighted fields before publishing.', 'error');
          return;
        }
        try {
          if (!(await ensureFresh())) return;
          const saved = state.selectedId
            ? await updateVolunteerOpportunity(state.selectedId, checked.data, uid)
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
      } catch (error) {
        setStatus(`Could not load opportunities (${humanizeError(error)}).`, true);
      }
    })();
  });
}

if (document.querySelector('[data-admin-volunteers]')) {
  initAdminVolunteersPage();
}
