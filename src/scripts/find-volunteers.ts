import { organizationPersistenceAvailable } from '../lib/access';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { getAuthSession, signInWithGoogle, subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { getVolunteerOpportunityFromServer, opportunityDetailHref } from '../lib/firebase/volunteer-opportunities';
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
import type { OrganizationGrantRecord } from '../lib/organization/operations/types';
import { createAccountScope } from '../lib/ui/account-scope';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import {
  INVITATION_LIMITS,
  invitationDisplayStatus,
  invitationPreviewText,
  invitationStaffing,
  invitationStatusLabels,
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
import {
  FINDER_RECHECK_MS,
  checkFinderAccess,
  finderFailureIsLoss,
  finderLossMessages,
  finderResultsMayStay,
  type FinderContext,
} from '../lib/volunteers/finder-access';
import { hasNamedRoles, opportunityRoles, roleNameFor, type VolunteerOpportunityDoc } from '../lib/volunteers/types';
import { installInterestTestDelay, interestTestPause } from './interest-test-delay';
import { h, opportunityWhen, setHidden } from './volunteer-ui';

type Step = 'checking' | 'signed-out' | 'denied' | 'ready';
/** `stale`: the account, or what it was authorized for, changed while the check ran. */
type Verdict = 'ok' | 'lost' | 'unverified' | 'stale';

const outcomeText: Record<InviteOutcome['kind'], string> = {
  invited: 'Invitation sent.',
  'already-invited': 'Already invited; nothing new was sent.',
  'declined-earlier': 'Declined an earlier invitation to this date; nothing was sent.',
  registered: 'Accepted an earlier invitation to this date; nothing was sent.',
  'not-eligible': 'Not sent.',
  unconfirmed: 'Not confirmed. Check the invitation list below before trying again.',
};

const lostAccessMessage =
  'Your access changed or this opportunity stopped taking sign-ups, so search results and invitations were cleared.';
const unverifiedMessage =
  'Your access could not be confirmed just now (for example, the connection dropped). Search, preview and invitations are paused until it is; nothing was sent.';
const unverifiedClearedMessage =
  'Your access could not be confirmed for a while, so search results and invitations were cleared. They come back once access is confirmed again.';
const contextChangedMessage =
  'This opportunity’s sponsoring group or service scope changed, so earlier results and invitations were cleared.';

/** A refused read means the opportunity is no longer public (closed, drafted or archived): not open. */
const readOpportunity = (id: string) =>
  getVolunteerOpportunityFromServer(id).catch((error: unknown) => {
    if (finderFailureIsLoss(error)) return null;
    throw error;
  });

const finderFor = (context: FinderContext): FinderOpportunity => ({
  id: context.opportunityId,
  groupId: context.groupId,
  serviceScope: context.serviceScope,
  ...(context.administratorUid ? { administratorUid: context.administratorUid } : {}),
});

let initialized = false;

/**
 * Milestone 3B organizer page. Everything private here belongs to one signed-in account and one
 * authorization: the opportunity as it was when access was last confirmed, its sponsor and its
 * service scope. Access is confirmed again before every search, preview, send and withdrawal, every
 * 15 seconds while the page is visible, on focus, reconnection and grant expiry. A confirmed loss,
 * a different account, or a change of sponsor or scope clears everything private from the page and
 * from memory; answers from earlier work are dropped.
 */
export function initFindVolunteers(): void {
  const root = document.querySelector<HTMLElement>('[data-find-volunteers]');
  if (!root || !isFirebaseConfigured() || initialized) return;
  initialized = true;
  installInterestTestDelay();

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
  const titleText = q('[data-finder-opportunity-title]');
  const titleLink = q<HTMLAnchorElement>('[data-finder-opportunity-link]');
  const whenText = q('[data-finder-opportunity-when]');
  const scopeNote = q('[data-finder-scope-note]');

  const opportunityId = new URLSearchParams(location.search).get('id')?.trim() ?? '';

  const scope = createAccountScope({
    search: { button: q<HTMLButtonElement>('[data-finder-search]'), busy: 'Searching…' },
    more: { button: moreButton, busy: 'Looking…' },
    preview: { button: q<HTMLButtonElement>('[data-finder-preview]'), busy: 'Checking access…' },
    send: { button: q<HTMLButtonElement>('[data-finder-send]'), busy: 'Sending…' },
    signIn: { button: q<HTMLButtonElement>('[data-finder-sign-in]'), busy: 'Signing in…' },
  });

  let context: FinderContext | null = null;
  let opportunity: VolunteerOpportunityDoc | null = null;
  let rows = new Map<string, DiscoveryRow>();
  let selected = new Set<string>();
  let invitations: VolunteerInvitationDoc[] = [];
  let cursor: DiscoveryCursor = null;
  let filters: DiscoveryFilters | null = null;
  let checked = 0;
  /** Increments with every search, so an earlier answer never fills a later list. */
  let searchToken = 0;
  /** Increments whenever private state is cleared; work started before then is dropped. */
  let accessGen = 0;
  /** When access was last confirmed with the server, and when the grant used for it expires. */
  let verifiedAt = 0;
  let grantExpiresAt: number | null = null;
  let unverified = false;
  /** Cleared because access could not be confirmed (not refused): loading again on the next trigger. */
  let suspended = false;
  let checking: { gen: number; promise: Promise<Verdict> } | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;

  const alive = (mine: number, uid: string, gen: number) => scope.current(mine, uid) && gen === accessGen;

  const setStatus = (text: string, isError = false) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('text-red-800', isError);
    status.classList.toggle('dark:text-red-200', isError);
  };

  const show = (step: Step) => {
    for (const node of steps) node.hidden = node.dataset.finderStep !== step;
  };

  const clearExpiryTimer = () => {
    if (expiryTimer) clearTimeout(expiryTimer);
    expiryTimer = null;
  };

  /**
   * Removes everything found, chosen, written or loaded for the earlier account or authorization:
   * the DOM (including hidden parts) and memory alike. Nothing private survives in hidden elements.
   */
  const clearPrivate = () => {
    accessGen += 1;
    searchToken += 1;
    checking = null;
    clearExpiryTimer();
    context = null;
    opportunity = null;
    rows = new Map();
    selected = new Set();
    invitations = [];
    cursor = null;
    filters = null;
    checked = 0;
    verifiedAt = 0;
    grantExpiresAt = null;
    unverified = false;
    results.replaceChildren();
    resultsStatus.textContent = '';
    setHidden(moreButton, true);
    selectedText.textContent = '';
    roleSelect.replaceChildren();
    if (roleWrap) roleWrap.hidden = true;
    message.value = '';
    if (messageError) {
      messageError.textContent = '';
      messageError.hidden = true;
    }
    previewText.textContent = '';
    previewBox.hidden = true;
    sendResults.replaceChildren();
    inviteBox.hidden = true;
    sent.replaceChildren();
    sentStatus.textContent = '';
    staffingRows.replaceChildren();
    if (titleText) titleText.textContent = '';
    if (titleLink) titleLink.href = '/volunteer/';
    if (whenText) whenText.textContent = '';
    if (scopeNote) scopeNote.textContent = '';
    form.reset();
    if (deniedReason) deniedReason.textContent = '';
  };

  const deny = (reason: string) => {
    clearPrivate();
    suspended = false;
    if (deniedReason) deniedReason.textContent = reason;
    setStatus('');
    show('denied');
  };

  const suspend = (text: string) => {
    clearPrivate();
    suspended = true;
    setStatus(text, true);
    show('checking');
  };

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

  const loadGrants = async (uid: string): Promise<OrganizationGrantRecord[]> => {
    const { listOwnGrantsFromServer, organizationClientDb } = await import('../lib/firebase/organization');
    return (await listOwnGrantsFromServer(organizationClientDb(), uid)).items;
  };

  const scheduleExpiry = (expiresAt: number | null) => {
    clearExpiryTimer();
    grantExpiresAt = expiresAt;
    if (expiresAt === null) return;
    expiryTimer = setTimeout(() => recheck(true), Math.min(Math.max(0, expiresAt - Date.now()) + 25, 2_147_000_000));
  };

  /** Access could not be confirmed, but was not refused: private actions stay blocked meanwhile. */
  const markUnverified = () => {
    if (!finderResultsMayStay(verifiedAt, Date.now())) {
      suspend(unverifiedClearedMessage);
      return;
    }
    unverified = true;
    previewText.textContent = '';
    previewBox.hidden = true;
    setStatus(unverifiedMessage, true);
  };

  /**
   * Confirms access with the server: a fresh read of the opportunity (never from cache), the
   * account's own grants, and the invitation list for this sponsor, which the rules refuse unless
   * operations are on and the grant is active, unexpired and still for the current sponsor.
   */
  const revalidate = (mine: number, uid: string): Promise<Verdict> => {
    const before = context;
    if (!before || !scope.current(mine, uid)) return Promise.resolve('stale');
    if (checking && checking.gen === accessGen) return checking.promise;
    const gen = accessGen;
    const promise = (async (): Promise<Verdict> => {
      try {
        const [fresh, grants] = await Promise.all([readOpportunity(before.opportunityId), loadGrants(uid)]);
        await interestTestPause('finder-check');
        if (!alive(mine, uid, gen)) return 'stale';
        const check = checkFinderAccess({ opportunity: fresh, grants, nowMs: Date.now(), previous: before, administratorUid: getAuthSession().role === 'administrator' ? uid : undefined });
        if (check.kind === 'lost') {
          deny(finderLossMessages[check.reason]);
          return 'lost';
        }
        if (check.kind === 'changed') {
          clearPrivate();
          void load(mine, uid, contextChangedMessage);
          return 'lost';
        }
        const list = await listOpportunityInvitations(finderFor(check.context));
        if (!alive(mine, uid, gen)) return 'stale';
        opportunity = fresh;
        invitations = list.sort((a, b) => a.recipientName.localeCompare(b.recipientName));
        paintInvitations(mine, uid);
        verifiedAt = Date.now();
        scheduleExpiry(check.grantExpiresAtMs);
        if (unverified) {
          unverified = false;
          setStatus('');
        }
        return 'ok';
      } catch (error) {
        if (!alive(mine, uid, gen)) return 'stale';
        if (finderFailureIsLoss(error)) {
          deny(lostAccessMessage);
          return 'lost';
        }
        markUnverified();
        return 'unverified';
      }
    })();
    checking = { gen, promise };
    void promise.finally(() => {
      if (checking?.promise === promise) checking = null;
    });
    return promise;
  };

  /** Confirms access before a private action; the context to act on, or null (and nothing done). */
  const authorize = async (mine: number, uid: string): Promise<FinderContext | null> => {
    const verdict = await revalidate(mine, uid);
    return verdict === 'ok' && scope.current(mine, uid) && context ? context : null;
  };

  /** Runs on focus, visibility, reconnection, the poll and grant expiry. */
  const recheck = (fromExpiryTimer = false) => {
    const uid = scope.uid;
    const mine = scope.epoch;
    if (!uid) return;
    // A grant known to have expired needs no server answer to end access, even in a hidden tab.
    if (context && grantExpiresAt !== null && Date.now() >= grantExpiresAt) {
      deny(finderLossMessages['no-grant']);
      return;
    }
    if (!fromExpiryTimer && document.visibilityState === 'hidden') return;
    if (context) void revalidate(mine, uid);
    else if (suspended) void load(mine, uid);
  };

  const paintSelection = () => {
    const count = selected.size;
    inviteBox.hidden = count === 0;
    previewText.textContent = '';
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
    if (!uid || !context) return;
    if (!operationalMutationsAllowed()) {
      setStatus('Search is turned off on preview sites. Nothing was searched.', true);
      return;
    }
    void scope.action(kind === 'new' ? 'search' : 'more')?.run(async () => {
      if (!scope.current(mine, uid) || !context) return;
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
      const allowed = await authorize(mine, uid);
      if (!allowed || token !== searchToken) {
        if (scope.current(mine, uid) && context && token === searchToken) resultsStatus.textContent = 'Nothing was searched.';
        return;
      }
      const gen = accessGen;
      try {
        const page = await searchVolunteers(uid, finderFor(allowed), filters!, kind === 'more' ? cursor : null);
        await interestTestPause('finder-search');
        if (!alive(mine, uid, gen) || token !== searchToken) return;
        cursor = page.nextCursor;
        checked += page.checked;
        const fresh = page.rows.filter((row) => !rows.has(row.uid));
        for (const row of fresh) rows.set(row.uid, row);
        results.append(...fresh.map(rowFor));
        paintResultsStatus();
      } catch (error) {
        if (!alive(mine, uid, gen) || token !== searchToken) return;
        if (finderFailureIsLoss(error)) {
          deny(lostAccessMessage);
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
    const uid = scope.uid;
    const mine = scope.epoch;
    if (!uid || !context || selected.size === 0) return;
    if (checkedMessage() === false) return;
    void scope.action('preview')?.run(async () => {
      if (!(await authorize(mine, uid)) || !opportunity || selected.size === 0) return;
      const note = checkedMessage();
      if (note === false) return;
      previewText.textContent = invitationPreviewText({
        title: opportunity.title,
        when: opportunityWhen(opportunity),
        roleName: roleLabel(chosenRole()),
        message: note,
        recipients: [...selected].map((id) => rows.get(id)?.displayName ?? 'Member'),
      });
      previewBox.hidden = false;
      q<HTMLButtonElement>('[data-finder-send]')?.focus();
    });
  });

  const hidePreview = () => {
    previewText.textContent = '';
    previewBox.hidden = true;
  };

  q('[data-finder-edit]')?.addEventListener('click', hidePreview);

  q('[data-finder-clear]')?.addEventListener('click', () => {
    selected = new Set();
    for (const box of results.querySelectorAll<HTMLInputElement>('input[data-finder-select]')) box.checked = false;
    paintSelection();
  });

  for (const control of [roleSelect, message]) control.addEventListener('input', hidePreview);

  q('[data-finder-send]')?.addEventListener('click', () => {
    const uid = scope.uid;
    const mine = scope.epoch;
    if (!uid || !context || selected.size === 0) return;
    if (!operationalMutationsAllowed()) {
      setStatus('Invitations are turned off on preview sites. Nothing was sent.', true);
      return;
    }
    const note = checkedMessage();
    if (note === false) return;
    const roleId = chosenRole();
    const recipients = [...selected].slice(0, INVITATION_LIMITS.recipients).map((id) => rows.get(id)!).filter(Boolean);
    void scope.action('send')?.run(async () => {
      const allowed = await authorize(mine, uid);
      if (!allowed) return;
      const gen = accessGen;
      const target = finderFor(allowed);
      sendResults.replaceChildren();
      let sentCount = 0;
      let attempted = 0;
      for (const recipient of recipients) {
        let outcome: InviteOutcome;
        try {
          outcome = await inviteVolunteer(uid, target, recipient, { roleId, message: note });
        } catch (error) {
          outcome = { kind: 'not-eligible', message: humanizeError(error) };
        }
        if (!alive(mine, uid, gen)) return;
        attempted += 1;
        if (outcome.kind === 'invited') sentCount += 1;
        const li = h('li', '', `${recipient.displayName}: ${outcomeText[outcome.kind]}${outcome.kind === 'not-eligible' ? ` ${outcome.message}` : ''}`);
        li.setAttribute('data-finder-send-result', outcome.kind);
        sendResults.appendChild(li);
      }
      selected = new Set();
      for (const box of results.querySelectorAll<HTMLInputElement>('input[data-finder-select]')) box.checked = false;
      hidePreview();
      message.value = '';
      inviteBox.hidden = false;
      selectedText.textContent = '';
      const text = `${sentCount} of ${attempted} invitation${attempted === 1 ? '' : 's'} sent. Nobody was signed up and no places were held.`;
      setStatus(text);
      notify(text, sentCount ? 'success' : 'error');
      await revalidate(mine, uid);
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
      if (!(await authorize(mine, uid))) return;
      const gen = accessGen;
      try {
        const result = await withdrawVolunteerInvitation(invitation.id);
        if (!alive(mine, uid, gen)) return;
        const done = result.status === 'withdrawn';
        setStatus(
          done
            ? `Invitation to ${invitation.recipientName || 'this member'} withdrawn.`
            : `The invitation was already ${invitationStatusLabels[result.status].toLowerCase()}; nothing was changed.`,
        );
        // Names stay on the page, which is cleared with everything else; notices are not.
        notify(done ? 'Invitation withdrawn.' : 'Nothing was changed.', 'success');
      } catch (error) {
        if (!alive(mine, uid, gen)) return;
        if (finderFailureIsLoss(error)) {
          deny(lostAccessMessage);
          return;
        }
        setStatus(`Nothing was changed. ${humanizeError(error)}`, true);
      }
      await revalidate(mine, uid);
    });
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    search('new');
  });
  moreButton?.addEventListener('click', () => {
    if (cursor) search('more');
  });

  const load = async (mine: number, uid: string, note = '') => {
    clearPrivate();
    const gen = accessGen;
    show('checking');
    setStatus(note);
    if (!opportunityId) {
      deny('No opportunity was chosen. Open an opportunity and choose Find Volunteers.');
      return;
    }
    if (!organizationPersistenceAvailable()) {
      deny('Committee and group features are not turned on in this build.');
      return;
    }
    try {
      const [fresh, grants] = await Promise.all([readOpportunity(opportunityId), loadGrants(uid)]);
      if (!alive(mine, uid, gen)) return;
      const check = checkFinderAccess({ opportunity: fresh, grants, nowMs: Date.now(), previous: null, administratorUid: getAuthSession().role === 'administrator' ? uid : undefined });
      if (check.kind !== 'ok' || !fresh) {
        deny(
          check.kind === 'lost' && check.reason === 'no-grant'
            ? 'Your account does not have current find volunteers access for the group that sponsors this opportunity.'
            : 'This opportunity is not open for sign-ups, or is not sponsored by a committee or group.',
        );
        return;
      }
      const list = await listOpportunityInvitations(finderFor(check.context));
      if (!alive(mine, uid, gen)) return;
      suspended = false;
      context = check.context;
      opportunity = fresh;
      invitations = list.sort((a, b) => a.recipientName.localeCompare(b.recipientName));
      verifiedAt = Date.now();
      scheduleExpiry(check.grantExpiresAtMs);
      if (titleText) titleText.textContent = fresh.title;
      if (titleLink) titleLink.href = opportunityDetailHref(fresh.id);
      if (whenText) whenText.textContent = opportunityWhen(fresh);
      if (scopeNote) {
        scopeNote.textContent =
          check.context.serviceScope === 'community'
            ? 'This is a community service opportunity, so only members who agreed to be found for community service appear.'
            : 'This is a lodge opportunity, so only members who agreed to be found for lodge opportunities appear.';
      }
      q('[data-finder-preview-note]')!.hidden = operationalMutationsAllowed();
      paintRoles();
      paintSelection();
      paintInvitations(mine, uid);
      show('ready');
    } catch (error) {
      if (!alive(mine, uid, gen)) return;
      if (finderFailureIsLoss(error)) {
        deny('Your account does not have current find volunteers access for the group that sponsors this opportunity.');
        return;
      }
      suspend(`Access could not be checked (${humanizeError(error)}). It is checked again when the page is back in view or the connection returns.`);
    }
  };

  q('[data-finder-sign-in]')?.addEventListener('click', () => {
    void scope.action('signIn')?.run(() => signInWithGoogle().catch((error: unknown) => setStatus(humanizeError(error), true)));
  });

  const showWithoutAccount = (session: AuthSession) => {
    setStatus(session.status === 'error' ? (session.error ?? 'Your website account could not be loaded.') : '', session.status === 'error');
    show(session.status === 'initializing' || (session.user && session.status !== 'error') ? 'checking' : 'signed-out');
  };

  document.addEventListener('visibilitychange', () => recheck());
  window.addEventListener('focus', () => recheck());
  window.addEventListener('online', () => recheck());
  window.addEventListener('offline', () => {
    if (context) markUnverified();
  });
  setInterval(() => recheck(), FINDER_RECHECK_MS);

  subscribeToAuthSession((session: AuthSession) => {
    if (!scope.update(session)) {
      if (!scope.uid) showWithoutAccount(session);
      else if (context && context.administratorUid !== (session.role === 'administrator' ? scope.uid : undefined)) {
        clearPrivate();
        void load(scope.epoch, scope.uid);
      }
      return;
    }
    // Sign-out or an account switch: nothing found, chosen or sent for the earlier account stays.
    clearPrivate();
    suspended = false;
    setStatus('');
    const uid = scope.uid;
    if (!uid) {
      showWithoutAccount(session);
      return;
    }
    void load(scope.epoch, uid);
  });
}
