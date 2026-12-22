import { organizationPersistenceAvailable } from '../lib/access';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { signInWithGoogle, subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { getVolunteerOpportunity, opportunityDetailHref } from '../lib/firebase/volunteer-opportunities';
import {
  inviteVolunteer,
  listOpportunityInvitations,
  searchVolunteers,
  withdrawVolunteerInvitation,
  type DiscoveryCursor,
  type FinderOpportunity,
  type InviteOutcome,
} from '../lib/firebase/volunteer-invitations';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { findVolunteersGroupIds } from '../lib/organization/operations/admin-access';
import { createAccountScope } from '../lib/ui/account-scope';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import {
  INVITATION_LIMITS,
  invitationDisplayStatus,
  invitationPreviewText,
  invitationStaffing,
  invitationStatusLabels,
  opportunityStillInvitable,
  validateInvitationMessage,
  type DiscoveryFilters,
  type DiscoveryRow,
  type VolunteerInvitationDoc,
} from '../lib/volunteers/invitations';
import {
  availabilityLabels,
  categoryById,
  commitmentLabels,
  skillById,
  skillLevelLabels,
  skillLevels,
  type AvailabilityOption,
  type CommitmentOption,
  type SkillLevel,
} from '../lib/volunteers/skills';
import { hasNamedRoles, opportunityRoles, roleNameFor, type VolunteerOpportunityDoc } from '../lib/volunteers/types';
import { h, opportunityWhen, setHidden } from './volunteer-ui';

type Step = 'checking' | 'signed-out' | 'denied' | 'ready';

const permissionDenied = (error: unknown) =>
  Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'permission-denied');

const outcomeText: Record<InviteOutcome['kind'], string> = {
  invited: 'Invitation sent.',
  'already-invited': 'Already invited; nothing new was sent.',
  'declined-earlier': 'Declined an earlier invitation to this date; nothing was sent.',
  registered: 'Accepted an earlier invitation to this date; nothing was sent.',
  'not-eligible': 'Not sent.',
  unconfirmed: 'Not confirmed. Check the invitation list below before trying again.',
};

let initialized = false;

/**
 * Milestone 3B organizer page. Everything private here belongs to one signed-in account and one
 * opportunity: a different account, a lost grant or a closed opportunity clears results, selections
 * and invitations at once, and answers from earlier work are dropped.
 */
export function initFindVolunteers(): void {
  const root = document.querySelector<HTMLElement>('[data-find-volunteers]');
  if (!root || !isFirebaseConfigured() || initialized) return;
  initialized = true;

  const q = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const status = q('[data-finder-status]');
  const steps = [...root.querySelectorAll<HTMLElement>('[data-finder-step]')];
  const deniedReason = q('[data-finder-denied-reason]');
  const form = q<HTMLFormElement>('[data-finder-form]')!;
  const results = q('[data-finder-results]')!;
  const resultsStatus = q('[data-finder-results-status]')!;
  const moreButton = q<HTMLButtonElement>('[data-finder-more]');
  const inviteBox = q('[data-finder-invite]')!;
  const selectedText = q('[data-finder-selected]')!;
  const roleWrap = q('[data-finder-role-wrap]');
  const roleSelect = q<HTMLSelectElement>('[data-finder-role]')!;
  const message = q<HTMLTextAreaElement>('[data-finder-message]')!;
  const messageError = q('[data-finder-message-error]');
  const previewBox = q('[data-finder-preview-box]')!;
  const previewText = q('[data-finder-preview-text]')!;
  const sendResults = q('[data-finder-send-results]')!;
  const sent = q('[data-finder-sent]')!;
  const sentStatus = q('[data-finder-sent-status]')!;
  const staffingRows = q('[data-finder-staffing-rows]')!;

  const opportunityId = new URLSearchParams(location.search).get('id')?.trim() ?? '';

  const scope = createAccountScope({
    search: { button: q<HTMLButtonElement>('[data-finder-search]'), busy: 'Searching…' },
    more: { button: moreButton, busy: 'Looking…' },
    send: { button: q<HTMLButtonElement>('[data-finder-send]'), busy: 'Sending…' },
    signIn: { button: q<HTMLButtonElement>('[data-finder-sign-in]'), busy: 'Signing in…' },
  });

  let opportunity: VolunteerOpportunityDoc | null = null;
  let finder: FinderOpportunity | null = null;
  let rows = new Map<string, DiscoveryRow>();
  let selected = new Set<string>();
  let invitations: VolunteerInvitationDoc[] = [];
  let cursor: DiscoveryCursor = null;
  let filters: DiscoveryFilters | null = null;
  let checked = 0;
  /** Increments with every search, so an earlier answer never fills a later list. */
  let searchToken = 0;

  const setStatus = (text: string, isError = false) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('text-red-800', isError);
    status.classList.toggle('dark:text-red-200', isError);
  };

  const show = (step: Step) => {
    for (const node of steps) node.hidden = node.dataset.finderStep !== step;
  };

  const clearPrivate = () => {
    searchToken += 1;
    opportunity = null;
    finder = null;
    rows = new Map();
    selected = new Set();
    invitations = [];
    cursor = null;
    filters = null;
    checked = 0;
    results.replaceChildren();
    resultsStatus.textContent = '';
    setHidden(moreButton, true);
    sent.replaceChildren();
    sentStatus.textContent = '';
    staffingRows.replaceChildren();
    sendResults.replaceChildren();
    message.value = '';
    previewBox.hidden = true;
    inviteBox.hidden = true;
  };

  const deny = (reason: string) => {
    clearPrivate();
    if (deniedReason) deniedReason.textContent = reason;
    setStatus('');
    show('denied');
  };

  const lostAccess = () =>
    deny('Your access changed or this opportunity stopped taking sign-ups, so search results and invitations were cleared.');

  const invitationFor = (uid: string) => invitations.find((invitation) => invitation.recipientUid === uid) ?? null;

  const paintStaffing = () => {
    if (!opportunity) return;
    staffingRows.replaceChildren(
      ...invitationStaffing(opportunity, invitations).map((row) => {
        const tr = h('tr', 'border-t border-line dark:border-line-dark');
        tr.setAttribute('data-finder-staffing-row', row.label);
        for (const value of [row.label, row.needed, row.confirmed, row.pending, row.remaining]) {
          tr.appendChild(h('td', 'py-1 pr-3', String(value)));
        }
        return tr;
      }),
    );
  };

  const roleLabel = (roleId: string | null) => (roleId && opportunity && hasNamedRoles(opportunity) ? roleNameFor(opportunity, roleId) : null);

  const paintInvitations = (mine: number, uid: string) => {
    if (!opportunity) return;
    const now = Date.now();
    sent.replaceChildren(
      ...invitations.map((invitation) => {
        const li = h('li', 'rounded-xl border border-line p-3 dark:border-line-dark');
        li.setAttribute('data-finder-invitation', invitation.recipientUid);
        const shown = invitationDisplayStatus(invitation, opportunity, now);
        li.setAttribute('data-finder-invitation-status', shown);
        li.appendChild(h('p', 'font-bold', invitation.recipientName || 'Member'));
        const role = roleLabel(invitation.roleId);
        li.appendChild(h('p', 'text-sm', `${invitationStatusLabels[shown]}${role ? ` · suggested role: ${role}` : ''}`));
        if (invitation.status === 'pending') {
          const button = h('button', 'btn btn-secondary mt-2 text-sm', 'Withdraw invitation');
          button.type = 'button';
          button.setAttribute('data-finder-withdraw', invitation.recipientUid);
          button.addEventListener('click', () => withdraw(mine, uid, invitation, button));
          li.appendChild(button);
        }
        return li;
      }),
    );
    sentStatus.textContent = invitations.length
      ? `${invitations.length} invitation${invitations.length === 1 ? '' : 's'}.`
      : 'No invitations sent for this opportunity yet.';
    paintStaffing();
    for (const row of results.querySelectorAll<HTMLElement>('[data-finder-row]')) paintRowState(row);
  };

  const loadInvitations = async (mine: number, uid: string) => {
    if (!finder) return;
    try {
      const list = await listOpportunityInvitations(finder);
      if (!scope.current(mine, uid)) return;
      invitations = list.sort((a, b) => a.recipientName.localeCompare(b.recipientName));
      paintInvitations(mine, uid);
    } catch (error) {
      if (!scope.current(mine, uid)) return;
      if (permissionDenied(error)) {
        lostAccess();
        return;
      }
      sentStatus.textContent = `Invitations could not be loaded (${humanizeError(error)}).`;
    }
  };

  /** Re-reads the opportunity; false (and the page cleared) once it no longer takes invitations. */
  const refreshOpportunity = async (mine: number, uid: string): Promise<boolean> => {
    try {
      const fresh = await getVolunteerOpportunity(opportunityId);
      if (!scope.current(mine, uid)) return false;
      if (!fresh || !opportunityStillInvitable(fresh, Date.now())) {
        deny('This opportunity is no longer open for sign-ups, so invitations cannot be sent for it.');
        return false;
      }
      opportunity = fresh;
      return true;
    } catch {
      return scope.current(mine, uid);
    }
  };

  const paintSelection = () => {
    const count = selected.size;
    inviteBox.hidden = count === 0;
    previewBox.hidden = true;
    const names = [...selected].map((uid) => rows.get(uid)?.displayName ?? 'Member');
    selectedText.textContent = count
      ? `${count} selected (up to ${INVITATION_LIMITS.recipients} at a time): ${names.join(', ')}`
      : '';
    for (const box of results.querySelectorAll<HTMLInputElement>('input[data-finder-select]')) {
      if (!box.checked) box.disabled = count >= INVITATION_LIMITS.recipients || box.dataset.blocked === '1';
    }
  };

  /** A row shows whether its member already has an invitation; those cannot be selected again. */
  const paintRowState = (row: HTMLElement) => {
    const uid = row.dataset.finderRow ?? '';
    const invitation = invitationFor(uid);
    const note = row.querySelector<HTMLElement>('[data-finder-row-note]');
    const box = row.querySelector<HTMLInputElement>('input[data-finder-select]');
    const blocked = Boolean(invitation && invitation.status !== 'withdrawn');
    if (note) note.textContent = blocked && invitation && opportunity
      ? `Invitation: ${invitationStatusLabels[invitationDisplayStatus(invitation, opportunity, Date.now())]}`
      : '';
    if (box) {
      box.dataset.blocked = blocked ? '1' : '0';
      if (blocked) {
        box.checked = false;
        selected.delete(uid);
      }
      box.disabled = blocked || (!box.checked && selected.size >= INVITATION_LIMITS.recipients);
    }
  };

  const rowFor = (row: DiscoveryRow): HTMLLIElement => {
    const li = h('li', 'rounded-xl border border-line p-3 dark:border-line-dark');
    li.setAttribute('data-finder-row', row.uid);
    const label = h('label', 'flex cursor-pointer items-start gap-3');
    const box = h('input', 'mt-1 h-5 w-5 shrink-0');
    box.type = 'checkbox';
    box.setAttribute('data-finder-select', row.uid);
    box.checked = selected.has(row.uid);
    box.addEventListener('change', () => {
      if (box.checked && selected.size >= INVITATION_LIMITS.recipients) {
        box.checked = false;
        return;
      }
      if (box.checked) selected.add(row.uid);
      else selected.delete(row.uid);
      paintSelection();
    });
    const body = h('span', 'grid gap-1');
    body.appendChild(h('span', 'font-bold', row.displayName));
    const skills = Object.entries(row.skills)
      .map(([id, level]) => `${skillById(id)?.label ?? id} (${skillLevelLabels[level as SkillLevel] ?? level})`)
      .join(', ');
    body.appendChild(h('span', 'text-sm', `Skills: ${skills || 'none listed'}`));
    const kinds = row.activities.map((id) => categoryById(id)?.label ?? id).join(', ');
    if (kinds) body.appendChild(h('span', 'text-sm', `Kinds of work: ${kinds}`));
    if (row.commitments.length) {
      body.appendChild(h('span', 'text-sm', `Commitment: ${row.commitments.map((c) => commitmentLabels[c as CommitmentOption] ?? c).join(', ')}`));
    }
    if (row.availability.length) {
      body.appendChild(h('span', 'text-sm', `Available: ${row.availability.map((a) => availabilityLabels[a as AvailabilityOption] ?? a).join(', ')}`));
    }
    const note = h('span', 'text-sm font-bold');
    note.setAttribute('data-finder-row-note', '');
    body.appendChild(note);
    label.append(box, body);
    li.appendChild(label);
    paintRowState(li);
    return li;
  };

  const readFilters = (): DiscoveryFilters => {
    const data = new FormData(form);
    const skill = String(data.get('skill') ?? '');
    const level = String(data.get('minLevel') ?? '');
    return {
      skill: skill && skillById(skill) ? skill : null,
      minLevel: (skillLevels as readonly string[]).includes(level) ? (level as SkillLevel) : null,
      availability: data.getAll('availability').map(String) as AvailabilityOption[],
      commitments: data.getAll('commitment').map(String) as CommitmentOption[],
    };
  };

  const paintResultsStatus = () => {
    const found = rows.size;
    const more = cursor ? ' Look further to check more members.' : '';
    resultsStatus.textContent = found
      ? `${found} member${found === 1 ? '' : 's'} found among ${checked} checked.${more}`
      : `No members match among ${checked} checked.${more}`;
    setHidden(moreButton, !cursor);
  };

  const search = (kind: 'new' | 'more') => {
    const uid = scope.uid;
    const mine = scope.epoch;
    if (!uid || !finder) return;
    if (!operationalMutationsAllowed()) {
      setStatus('Search is turned off on preview sites. Nothing was searched.', true);
      return;
    }
    void scope.action(kind === 'new' ? 'search' : 'more')?.run(async () => {
      if (!scope.current(mine, uid) || !finder) return;
      if (kind === 'new') {
        filters = readFilters();
        cursor = null;
        checked = 0;
        rows = new Map();
        selected = new Set();
        results.replaceChildren();
        paintSelection();
        resultsStatus.textContent = 'Searching…';
      }
      const token = ++searchToken;
      try {
        if (!(await refreshOpportunity(mine, uid)) || token !== searchToken) return;
        const page = await searchVolunteers(uid, finder, filters!, kind === 'more' ? cursor : null);
        if (!scope.current(mine, uid) || token !== searchToken) return;
        cursor = page.nextCursor;
        checked += page.checked;
        const fresh = page.rows.filter((row) => !rows.has(row.uid));
        for (const row of fresh) rows.set(row.uid, row);
        results.append(...fresh.map(rowFor));
        paintResultsStatus();
        setStatus('');
      } catch (error) {
        if (!scope.current(mine, uid) || token !== searchToken) return;
        if (permissionDenied(error)) {
          lostAccess();
          return;
        }
        resultsStatus.textContent = `Search failed (${humanizeError(error)}). Nothing was changed.`;
      }
    });
  };

  const paintRoles = () => {
    if (!opportunity) return;
    roleSelect.replaceChildren();
    if (!hasNamedRoles(opportunity)) {
      if (roleWrap) roleWrap.hidden = true;
      return;
    }
    if (roleWrap) roleWrap.hidden = false;
    const none = h('option', '', 'No suggested role');
    none.value = '';
    roleSelect.appendChild(none);
    for (const role of opportunityRoles(opportunity)) {
      const option = h('option', '', `${role.name}${role.full ? ' (full)' : ` (${role.remaining} of ${role.capacity} left)`}`);
      option.value = role.id;
      option.disabled = role.full;
      roleSelect.appendChild(option);
    }
  };

  const chosenRole = (): string | null => (opportunity && hasNamedRoles(opportunity) && roleSelect.value ? roleSelect.value : null);

  const checkedMessage = (): string | null | false => {
    const checkedNote = validateInvitationMessage(message.value);
    if (messageError) {
      messageError.hidden = checkedNote.ok;
      messageError.textContent = checkedNote.ok ? '' : checkedNote.errors[0]!.message;
    }
    if (!checkedNote.ok) {
      message.focus();
      return false;
    }
    return checkedNote.value;
  };

  q('[data-finder-preview]')?.addEventListener('click', () => {
    if (!opportunity || selected.size === 0) return;
    const note = checkedMessage();
    if (note === false) return;
    previewText.textContent = invitationPreviewText({
      title: opportunity.title,
      when: opportunityWhen(opportunity),
      roleName: roleLabel(chosenRole()),
      message: note,
      recipients: [...selected].map((uid) => rows.get(uid)?.displayName ?? 'Member'),
    });
    previewBox.hidden = false;
    q<HTMLButtonElement>('[data-finder-send]')?.focus();
  });

  q('[data-finder-edit]')?.addEventListener('click', () => {
    previewBox.hidden = true;
  });

  q('[data-finder-clear]')?.addEventListener('click', () => {
    selected = new Set();
    for (const box of results.querySelectorAll<HTMLInputElement>('input[data-finder-select]')) box.checked = false;
    paintSelection();
  });

  for (const control of [roleSelect, message]) {
    control.addEventListener('input', () => {
      previewBox.hidden = true;
    });
  }

  q('[data-finder-send]')?.addEventListener('click', () => {
    const uid = scope.uid;
    const mine = scope.epoch;
    if (!uid || !finder || !opportunity || selected.size === 0) return;
    if (!operationalMutationsAllowed()) {
      setStatus('Invitations are turned off on preview sites. Nothing was sent.', true);
      return;
    }
    const note = checkedMessage();
    if (note === false) return;
    const roleId = chosenRole();
    const recipients = [...selected].slice(0, INVITATION_LIMITS.recipients).map((id) => rows.get(id)!).filter(Boolean);
    const target = finder;
    void scope.action('send')?.run(async () => {
      if (!scope.current(mine, uid)) return;
      sendResults.replaceChildren();
      let sentCount = 0;
      for (const recipient of recipients) {
        let outcome: InviteOutcome;
        try {
          outcome = await inviteVolunteer(uid, target, recipient, { roleId, message: note });
        } catch (error) {
          outcome = { kind: 'not-eligible', message: humanizeError(error) };
        }
        if (!scope.current(mine, uid)) return;
        if (outcome.kind === 'invited') sentCount += 1;
        const li = h('li', '', `${recipient.displayName}: ${outcomeText[outcome.kind]}${outcome.kind === 'not-eligible' ? ` ${outcome.message}` : ''}`);
        li.setAttribute('data-finder-send-result', outcome.kind);
        sendResults.appendChild(li);
      }
      selected = new Set();
      for (const box of results.querySelectorAll<HTMLInputElement>('input[data-finder-select]')) box.checked = false;
      previewBox.hidden = true;
      message.value = '';
      inviteBox.hidden = false;
      selectedText.textContent = '';
      const text = `${sentCount} of ${recipients.length} invitation${recipients.length === 1 ? '' : 's'} sent. Nobody was signed up and no places were held.`;
      setStatus(text);
      notify(text, sentCount ? 'success' : 'error');
      if (!(await refreshOpportunity(mine, uid))) return;
      await loadInvitations(mine, uid);
    });
  });

  const withdraw = (mine: number, uid: string, invitation: VolunteerInvitationDoc, button: HTMLButtonElement) => {
    if (!scope.current(mine, uid) || scope.lock.isBusy) return;
    if (!operationalMutationsAllowed()) {
      setStatus('Invitations are turned off on preview sites. Nothing was changed.', true);
      return;
    }
    if (!window.confirm(`Withdraw the invitation to ${invitation.recipientName || 'this member'}? A sign-up they already made is not affected.`)) return;
    button.disabled = true;
    button.textContent = 'Withdrawing…';
    void scope.lock.run(async () => {
      try {
        const result = await withdrawVolunteerInvitation(invitation.id);
        if (!scope.current(mine, uid)) return;
        const text =
          result.status === 'withdrawn'
            ? `Invitation to ${invitation.recipientName || 'this member'} withdrawn.`
            : `The invitation was already ${invitationStatusLabels[result.status].toLowerCase()}; nothing was changed.`;
        setStatus(text);
        notify(text, 'success');
      } catch (error) {
        if (!scope.current(mine, uid)) return;
        if (permissionDenied(error)) {
          lostAccess();
          return;
        }
        setStatus(`Nothing was changed. ${humanizeError(error)}`, true);
      }
      await loadInvitations(mine, uid);
    });
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    search('new');
  });
  moreButton?.addEventListener('click', () => {
    if (cursor) search('more');
  });

  const load = async (mine: number, uid: string) => {
    show('checking');
    setStatus('');
    if (!opportunityId) {
      deny('No opportunity was chosen. Open an opportunity and choose Find Volunteers.');
      return;
    }
    if (!organizationPersistenceAvailable()) {
      deny('Committee and group features are not turned on in this build.');
      return;
    }
    try {
      const [fresh, { listOwnGrantsFromServer, organizationClientDb }] = await Promise.all([
        getVolunteerOpportunity(opportunityId),
        import('../lib/firebase/organization'),
      ]);
      if (!scope.current(mine, uid)) return;
      if (!fresh || !fresh.groupId || !opportunityStillInvitable(fresh, Date.now())) {
        deny('This opportunity is not open for sign-ups, or is not sponsored by a committee or group.');
        return;
      }
      const grants = await listOwnGrantsFromServer(organizationClientDb(), uid);
      if (!scope.current(mine, uid)) return;
      if (!findVolunteersGroupIds(grants.items, Date.now()).includes(fresh.groupId)) {
        deny('Your account does not have current find volunteers access for the group that sponsors this opportunity.');
        return;
      }
      opportunity = fresh;
      finder = { id: fresh.id, groupId: fresh.groupId, serviceScope: fresh.serviceScope ?? null };
      q('[data-finder-opportunity-title]')!.textContent = fresh.title;
      q<HTMLAnchorElement>('[data-finder-opportunity-link]')!.href = opportunityDetailHref(fresh.id);
      q('[data-finder-opportunity-when]')!.textContent = opportunityWhen(fresh);
      q('[data-finder-scope-note]')!.textContent =
        fresh.serviceScope === 'community'
          ? 'This is a community service opportunity, so only members who agreed to be found for community service appear.'
          : 'This is a lodge opportunity, so only members who agreed to be found for lodge opportunities appear.';
      q('[data-finder-preview-note]')!.hidden = operationalMutationsAllowed();
      paintRoles();
      paintSelection();
      paintStaffing();
      show('ready');
      await loadInvitations(mine, uid);
    } catch (error) {
      if (!scope.current(mine, uid)) return;
      deny(`Access could not be checked (${humanizeError(error)}). Reload the page to try again.`);
    }
  };

  q('[data-finder-sign-in]')?.addEventListener('click', () => {
    void scope.action('signIn')?.run(() => signInWithGoogle().catch((error: unknown) => setStatus(humanizeError(error), true)));
  });

  const showWithoutAccount = (session: AuthSession) => {
    setStatus(session.status === 'error' ? (session.error ?? 'Your website account could not be loaded.') : '', session.status === 'error');
    show(session.status === 'initializing' || (session.user && session.status !== 'error') ? 'checking' : 'signed-out');
  };

  subscribeToAuthSession((session: AuthSession) => {
    if (!scope.update(session)) {
      if (!scope.uid) showWithoutAccount(session);
      return;
    }
    // Sign-out or an account switch: nothing found or sent for the earlier account stays on screen.
    clearPrivate();
    const uid = scope.uid;
    if (!uid) {
      showWithoutAccount(session);
      return;
    }
    void load(scope.epoch, uid);
  });
}
