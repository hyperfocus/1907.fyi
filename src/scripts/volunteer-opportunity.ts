import { capacitySummary, publicContact, remainingLabel, statusNote } from '../lib/coordination';
import { FIREBASE_USE_EMULATORS, isFirebaseConfigured } from '../lib/firebase/config';
import { eventDetailHref } from '../lib/firebase/calendar-events';
import { subscribeToAuthSession, signInWithGoogle, type AuthSession } from '../lib/firebase/session';
import {
  cancelOpportunityRegistration,
  getMyRegistration,
  getVolunteerOpportunity,
  listPublicSeriesOccurrences,
  opportunityDetailHref,
  registerForOpportunity,
} from '../lib/firebase/volunteer-opportunities';
import { formatDateWithWeekday } from '../lib/dates';
import { seriesSummary } from '../lib/volunteers/series';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { createAccountScope } from '../lib/ui/account-scope';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { volunteerDetailLabels, volunteerServiceScopeLabels } from '../lib/site';
import { safeSourceHref } from '../lib/volunteers/validate';
import { canManageVolunteers, organizationPersistenceAvailable, type SiteRole } from '../lib/access';
import { attendanceHref, attendanceOpen, recordAttendanceGroupIds } from '../lib/volunteers/attendance';
import { suggestedRoleState } from '../lib/volunteers/invitations';
import {
  VOLUNTEER_ROLE_ID_PATTERN,
  hasNamedRoles,
  opportunityRoles,
  registrationRoleId,
  roleNameFor,
  volunteerDetailKeys,
  type VolunteerOpportunityDoc,
  type VolunteerRegistrationDoc,
} from '../lib/volunteers/types';
import {
  consumeReturnPath,
  h,
  isOpportunityOver,
  kindLabel,
  opportunityTimes,
  opportunityWhen,
  rememberReturnPath,
  roleAvailability,
  setHidden,
  statusLabel,
  timestampMillis,
} from './volunteer-ui';
import { installInterestTestDelay, interestTestPause } from './interest-test-delay';
import { resolveSponsor } from './volunteer-sponsor';

function query<T extends Element = HTMLElement>(root: ParentNode, selector: string): T | null {
  return root.querySelector<T>(selector);
}

function setText(root: ParentNode, selector: string, text: string) {
  const node = query(root, selector);
  if (node) node.textContent = text;
}

function originNote(origin: string): string {
  if (origin === 'lodge-official') return ' · official lodge information';
  if (origin === 'member-reported') return ' · member-reported (not official)';
  return ' · independent';
}

/**
 * Emulator-only refresh hooks for browser tests. Gated so production bundles DCE the
 * `__1907TestAuth` marker (assert-firebase-build forbids shipping it).
 */
function readMyRegistration(opportunityId: string, uid: string): Promise<VolunteerRegistrationDoc | null> {
  if (FIREBASE_USE_EMULATORS) {
    const hook = window.__1907TestAuth?.getMyRegistration;
    if (hook) return hook(opportunityId, uid);
  }
  return getMyRegistration(opportunityId, uid);
}

function readOpportunity(opportunityId: string): Promise<VolunteerOpportunityDoc | null> {
  if (FIREBASE_USE_EMULATORS) {
    const hook = window.__1907TestAuth?.getVolunteerOpportunity;
    if (hook) return hook(opportunityId);
  }
  return getVolunteerOpportunity(opportunityId);
}

export async function initVolunteerOpportunityPage(root: HTMLElement) {
  const loading = query(root, '[data-opp-loading]');
  const missing = query(root, '[data-opp-missing]');
  const ready = query(root, '[data-opp-ready]');
  const id = new URLSearchParams(location.search).get('id');

  const showMissing = (reason?: string) => {
    setHidden(loading, true);
    setHidden(ready, true);
    setHidden(missing, false);
    if (reason) setText(root, '[data-opp-missing-reason]', reason);
  };

  if (!id) {
    showMissing('No opportunity was specified. Choose one from the volunteer board.');
    return;
  }
  if (!isFirebaseConfigured()) {
    showMissing('Live volunteer opportunities load when Firebase is configured for this build.');
    return;
  }

  let opportunity: VolunteerOpportunityDoc | null;
  try {
    opportunity = await readOpportunity(id);
  } catch {
    showMissing('This opportunity could not be loaded. Try again in a moment.');
    return;
  }
  if (!opportunity || opportunity.status === 'draft' || opportunity.status === 'archived') {
    showMissing();
    return;
  }

  let current: VolunteerOpportunityDoc = opportunity;
  let seriesShownFor: string | null = null;

  /** Published dates of the same schedule, each linking to its own sign-up. Counts only. */
  const renderSeries = async (item: VolunteerOpportunityDoc) => {
    const section = query(root, '[data-opp-series]');
    const list = query(root, '[data-opp-series-list]');
    if (!section || !list) return;
    if (!item.seriesId) {
      section.hidden = true;
      return;
    }
    const key = `${item.id}:${item.updatedAt ? timestampMillis(item.updatedAt) : ''}`;
    if (seriesShownFor === key) return;
    seriesShownFor = key;
    let dates: VolunteerOpportunityDoc[];
    try {
      dates = await listPublicSeriesOccurrences(item.seriesId);
    } catch {
      setText(root, '[data-opp-series-summary]', 'Other dates could not be loaded. See the volunteer board.');
      list.replaceChildren();
      section.hidden = false;
      return;
    }
    if (seriesShownFor !== key) return;
    const others = dates.filter((date) => date.id !== item.id && !isOpportunityOver(date) && date.status !== 'completed');
    if (!others.length) {
      section.hidden = true;
      return;
    }
    setText(root, '[data-opp-series-summary]', seriesSummary(dates.map((date) => date.startDate)));
    list.replaceChildren(
      ...others.map((date) => {
        const li = h('li', 'flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-xl border border-line p-3 dark:border-line-dark');
        li.setAttribute('data-opp-series-date', date.id);
        const link = h('a', 'font-bold', formatDateWithWeekday(date.startDate));
        link.href = opportunityDetailHref(date.id);
        li.appendChild(link);
        const remaining = Math.max(0, date.volunteersRequested - date.confirmedCount);
        li.appendChild(
          h(
            'span',
            'text-sm',
            date.status === 'open'
              ? `${opportunityTimes(date)} · ${remaining} of ${date.volunteersRequested} ${date.volunteersRequested === 1 ? 'place' : 'places'} left`
              : `${opportunityTimes(date)} · ${statusLabel(date.status)}`,
          ),
        );
        return li;
      }),
    );
    section.hidden = false;
  };

  const renderDetails = () => {
    const item = current;
    document.title = `${item.title} · Volunteer opportunity`;
    setText(
      root,
      '[data-opp-meta]',
      `${kindLabel(item.kind)}${originNote(item.origin)}${item.status === 'cancelled' ? ' · cancelled' : ''}`,
    );
    setText(root, '[data-opp-title]', item.title);
    setText(root, '[data-opp-when]', opportunityWhen(item));
    setText(root, '[data-opp-location]', item.location ?? '');
    setText(root, '[data-opp-description]', item.description);

    const saveHost = query(root, '[data-opp-save]');
    const saveButton = saveHost?.querySelector<HTMLButtonElement>('[data-save-control]');
    if (saveHost && saveButton) {
      saveButton.dataset.saveSource = item.id;
      saveHost.hidden = false;
      document.dispatchEvent(new CustomEvent('1907:saved-controls-refresh'));
    }
    setText(root, '[data-opp-status]', `${statusLabel(item.status)}. ${statusNote(item.status, false)}`);
    setText(
      root,
      '[data-opp-capacity]',
      `${capacitySummary(item.volunteersRequested, item.confirmedCount, false)} ${remainingLabel(
        item.volunteersRequested,
        item.confirmedCount,
      )}.`,
    );

    const cancelled = query(root, '[data-opp-cancelled]');
    if (cancelled) {
      cancelled.hidden = item.status !== 'cancelled';
      cancelled.textContent = item.cancellationNotice || 'This opportunity has been cancelled.';
    }

    const skillsRow = query(root, '[data-opp-skills-row]');
    setHidden(skillsRow, !item.skills);
    setText(root, '[data-opp-skills]', item.skills ?? '');

    setHidden(query(root, '[data-opp-scope-row]'), !item.serviceScope);
    setText(root, '[data-opp-scope]', item.serviceScope ? volunteerServiceScopeLabels[item.serviceScope] : '');

    const roles = opportunityRoles(item);
    const namedRoles = hasNamedRoles(item);
    const rolesHost = query(root, '[data-opp-roles]');
    setHidden(query(root, '[data-opp-roles-row]'), !namedRoles);
    setText(root, '[data-opp-roles-label]', roles.length > 1 ? 'Roles' : 'Role');
    if (rolesHost) {
      const list = h('ul', 'grid gap-2');
      list.setAttribute('data-role-list', '');
      if (namedRoles) {
        for (const role of roles) {
          const entry = h('li');
          entry.setAttribute('data-role', role.id);
          entry.setAttribute('data-role-remaining', String(role.remaining));
          entry.appendChild(h('span', 'font-bold', role.name));
          entry.appendChild(document.createTextNode(` — ${roleAvailability(role)}`));
          if (role.description) entry.appendChild(h('span', 'block text-sm text-muted dark:text-mist', role.description));
          list.appendChild(entry);
        }
      }
      rolesHost.replaceChildren(list);
    }

    const detailsList = query(root, '[data-opp-details-list]');
    let detailCount = 0;
    if (detailsList) {
      detailsList.replaceChildren();
      for (const key of volunteerDetailKeys) {
        const value = item.details?.[key];
        if (!value) continue;
        detailCount += 1;
        const row = h('div');
        row.setAttribute('data-opp-detail', key);
        row.append(h('dt', 'font-bold', volunteerDetailLabels[key]), h('dd', 'whitespace-pre-line', value));
        detailsList.appendChild(row);
      }
    }
    setHidden(query(root, '[data-opp-details]'), detailCount === 0);

    const sponsorRow = query(root, '[data-opp-sponsor-row]');
    setHidden(sponsorRow, true);
    void resolveSponsor(item.groupId).then((sponsor) => {
      const link = query<HTMLAnchorElement>(root, '[data-opp-sponsor-link]');
      if (!sponsor || !link || current.groupId !== item.groupId) return;
      link.textContent = sponsor.name;
      link.href = sponsor.href;
      setHidden(sponsorRow, false);
    });

    const contact = publicContact(item.contactVisibility, item.contactLabel ?? undefined);
    setText(
      root,
      '[data-opp-contact]',
      contact ??
        (item.contactVisibility === 'organizers-only'
          ? 'A contact note exists for organizers and is not shown on this page.'
          : 'No contact details are published.'),
    );

    const sourceHref = safeSourceHref(item.sourceUrl);
    const sourceRow = query(root, '[data-opp-source-row]');
    const sourceLink = query<HTMLAnchorElement>(root, '[data-opp-source-link]');
    if (sourceRow && sourceLink) {
      sourceRow.hidden = !sourceHref;
      if (sourceHref) {
        sourceLink.href = sourceHref;
        sourceLink.rel = 'noopener noreferrer';
      }
    }

    const relatedRow = query(root, '[data-opp-related-row]');
    const relatedLink = query<HTMLAnchorElement>(root, '[data-opp-related-link]');
    if (relatedRow && relatedLink) {
      relatedRow.hidden = !item.relatedCalendarEventId;
      if (item.relatedCalendarEventId) relatedLink.href = eventDetailHref(item.relatedCalendarEventId);
    }

    void renderSeries(item);

    const verified = item.verificationStatus === 'verified' && item.origin === 'lodge-official';
    setText(
      root,
      '[data-opp-verification]',
      verified
        ? `Verified official information · ${item.verifiedDate ?? ''} · Zone ${item.timezone}`
        : `Verification: ${item.verificationStatus}${item.verifiedDate ? ` · ${item.verifiedDate}` : ''} · Zone ${item.timezone}`,
    );
  };

  // --- Registration UI -----------------------------------------------------------------------
  const message = query(root, '[data-opp-reg-message]');
  const signInButton = query<HTMLButtonElement>(root, '[data-opp-sign-in]');
  const volunteerButton = query<HTMLButtonElement>(root, '[data-opp-volunteer]');
  const cancelButton = query<HTMLButtonElement>(root, '[data-opp-cancel-registration]');

  /** Set while this account's sign-up or cancellation runs; the page renders once it finishes. */
  let renderPending = false;
  const scope = createAccountScope(
    {
      signIn: { button: signInButton, busy: 'Signing in…' },
      volunteer: { button: volunteerButton, busy: 'Signing you up…' },
      cancel: { button: cancelButton, busy: 'Cancelling…' },
    },
    {
      onBusy: (busy) => {
        if (busy || !renderPending) return;
        renderPending = false;
        renderRegistration();
      },
    },
  );

  /**
   * The ready account's registration: `loading` until its read finishes, `failed` when the read
   * failed (never taken to mean “not signed up”), and `loaded` with `myRegistration` (null: none).
   */
  let registrationState: 'loading' | 'loaded' | 'failed' = 'loading';
  let registrationError = '';
  let myRegistration: VolunteerRegistrationDoc | null = null;
  let latestSession: AuthSession | null = null;

  const setMessage = (text: string, isError = false) => {
    if (!message) return;
    message.textContent = text;
    message.classList.toggle('text-red-800', isError);
    message.classList.toggle('dark:text-red-200', isError);
  };

  const roleChoice = query(root, '[data-opp-role-choice]');
  const roleOptions = query(root, '[data-opp-role-options]');
  const roleNote = query(root, '[data-opp-role-note]');
  let chosenRoleId: string | null = null;
  /** A role suggested by an invitation link. It is only a starting choice: the member still picks and confirms. */
  const rawSuggested = new URLSearchParams(location.search).get('role');
  const suggestedRoleId = rawSuggested && VOLUNTEER_ROLE_ID_PATTERN.test(rawSuggested) ? rawSuggested : null;

  const paintRoleNote = (visible: boolean) => {
    if (!roleNote) return;
    const state = suggestedRoleState(current, suggestedRoleId);
    if (!visible || state.kind === 'none' || !hasNamedRoles(current)) {
      roleNote.hidden = true;
      roleNote.textContent = '';
      return;
    }
    roleNote.textContent =
      state.kind === 'open'
        ? `Your invitation suggested ${state.role.name}. It is selected below; you can choose another role.`
        : state.kind === 'full'
          ? `Your invitation suggested ${state.role.name}, but that role is now full. You can choose another role with places left, or leave this opportunity.`
          : 'The role your invitation suggested is no longer offered. You can choose one of the roles below, or leave this opportunity.';
    roleNote.hidden = false;
  };

  /** Radio choice of role, shown only beside the Volunteer button on a multi-role opportunity. */
  const showRoleChoice = () => {
    const roles = opportunityRoles(current);
    paintRoleNote(true);
    if (roles.length < 2 || !roleOptions) {
      setHidden(roleChoice, true);
      return;
    }
    if (chosenRoleId === null && suggestedRoleId && roles.some((role) => role.id === suggestedRoleId && !role.full)) {
      chosenRoleId = suggestedRoleId;
    }
    if (chosenRoleId && !roles.some((role) => role.id === chosenRoleId && !role.full)) chosenRoleId = null;
    roleOptions.replaceChildren();
    for (const role of roles) {
      const label = h(
        'label',
        `flex min-h-12 items-center gap-3 rounded-xl border border-line p-3 dark:border-line-dark ${role.full ? 'opacity-70' : 'cursor-pointer'}`,
      );
      const input = h('input', 'h-5 w-5 shrink-0');
      input.type = 'radio';
      input.name = 'opp-role';
      input.value = role.id;
      input.disabled = role.full;
      input.checked = role.id === chosenRoleId;
      input.setAttribute('data-opp-role-option', role.id);
      const text = h('span');
      text.appendChild(h('span', 'font-bold', role.name));
      text.appendChild(document.createTextNode(` — ${roleAvailability(role)}`));
      if (role.description) text.appendChild(h('span', 'block text-sm text-muted dark:text-mist', role.description));
      label.append(input, text);
      roleOptions.appendChild(label);
    }
    setHidden(roleChoice, false);
  };

  roleOptions?.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.name === 'opp-role') chosenRoleId = target.value;
  });

  /** “ as Cook” on an opportunity with named roles; empty for the general role. */
  const asRole = (roleId: string | null | undefined): string => {
    if (!hasNamedRoles(current)) return '';
    const name = roleNameFor(current, registrationRoleId({ roleId }));
    return name ? ` as ${name}` : '';
  };

  /** Everything the member is agreeing to, for exactly one date and one role. */
  const signUpConfirmText = (item: VolunteerOpportunityDoc, roleId: string): string => {
    const lines = [`Volunteer${asRole(roleId)} for “${item.title}”?`, '', `When: ${opportunityWhen(item)}`];
    if (item.location) lines.push(`Where: ${item.location}`);
    const role = opportunityRoles(item).find((entry) => entry.id === roleId);
    if (hasNamedRoles(item) && role) lines.push(`Role: ${role.name}${role.description ? ` — ${role.description}` : ''}`);
    if (item.details?.instructions) lines.push(`Instructions: ${item.details.instructions}`);
    if (item.seriesId) lines.push('', 'This signs you up for this date only. Other dates in the schedule need their own sign-up.');
    lines.push('', 'Choose OK to create your registration, or Cancel to leave without writing anything.');
    return lines.join('\n');
  };

  const hideButtons = () => {
    setHidden(signInButton, true);
    setHidden(volunteerButton, true);
    setHidden(cancelButton, true);
    setHidden(roleChoice, true);
    paintRoleNote(false);
  };

  const findBlock = query(root, '[data-opp-find]');
  const findLink = query<HTMLAnchorElement>(root, '[data-opp-find-link]');
  let finderToken = 0;

  /**
   * A Find Volunteers link for holders of a find-volunteers grant for the sponsoring group. Only a
   * convenience: the search page and the rules check the grant again.
   */
  const attendanceBlock = query(root, '[data-opp-attendance]');
  const attendanceLink = query<HTMLAnchorElement>(root, '[data-opp-attendance-link]');
  let attendanceToken = 0;

  /**
   * A Record attendance link, once the date has started, for volunteer organizers and holders of a
   * record-attendance grant for the sponsoring group. Only a convenience: the page and the rules check
   * access again.
   */
  const paintAttendanceLink = async (uid: string | null) => {
    const token = ++attendanceToken;
    setHidden(attendanceBlock, true);
    if (!uid || !attendanceOpen(current)) return;
    const show = () => {
      if (attendanceLink) attendanceLink.href = attendanceHref(id);
      setHidden(attendanceBlock, false);
    };
    if (canManageVolunteers((latestSession?.profile?.role ?? null) as SiteRole | null)) {
      show();
      return;
    }
    if (!current.groupId || !organizationPersistenceAvailable()) return;
    try {
      const { listOwnGrants, organizationClientDb } = await import('../lib/firebase/organization');
      const page = await listOwnGrants(organizationClientDb(), uid);
      if (token !== attendanceToken || scope.uid !== uid) return;
      if (recordAttendanceGroupIds(page.items, Date.now()).includes(current.groupId)) show();
    } catch {
      // No link; the page itself explains access.
    }
  };

  const paintFinderLink = async (uid: string | null) => {
    const token = ++finderToken;
    setHidden(findBlock, true);
    if (!uid || !current.groupId || current.status !== 'open' || !organizationPersistenceAvailable()) return;
    if (latestSession?.role === 'administrator') {
      if (findLink) findLink.href = `/account/find-volunteers/?id=${encodeURIComponent(id)}`;
      setHidden(findBlock, false);
      return;
    }
    try {
      const [{ listOwnGrants, organizationClientDb }, { findVolunteersGroupIds }] = await Promise.all([
        import('../lib/firebase/organization'),
        import('../lib/organization/operations/admin-access'),
      ]);
      const page = await listOwnGrants(organizationClientDb(), uid);
      if (token !== finderToken || scope.uid !== uid) return;
      if (!findVolunteersGroupIds(page.items, Date.now()).includes(current.groupId)) return;
      if (findLink) findLink.href = `/account/find-volunteers/?id=${encodeURIComponent(id)}`;
      setHidden(findBlock, false);
    } catch {
      // No link; the page itself explains access.
    }
  };

  const renderRegistration = () => {
    hideButtons();
    const session = latestSession;
    if (!session || session.status === 'initializing' || session.status === 'idle') {
      setMessage('Checking your account…');
      return;
    }
    if (!session.configured) {
      setMessage('Sign-up is unavailable because Firebase is not configured for this build.');
      return;
    }
    if (!session.user) {
      if (current.status === 'cancelled' || current.status === 'completed') {
        setMessage(`This opportunity is ${statusLabel(current.status).toLowerCase()}. Sign-up is closed.`);
        return;
      }
      setMessage('Sign in with Google to volunteer. You can browse without signing in.');
      setHidden(signInButton, false);
      return;
    }
    if (!scope.uid) {
      setMessage(session.error || 'Your profile could not be loaded. Sign out and sign in again.', true);
      return;
    }
    if (!operationalMutationsAllowed()) {
      setMessage('Sign-up is disabled on Hosting preview domains. It works on the live site and the emulators.');
      return;
    }
    if (registrationState === 'loading') {
      setMessage('Checking your registration…');
      return;
    }
    if (registrationState === 'failed') {
      setMessage(
        `Your registration could not be checked (${registrationError}). Reload the page before signing up or cancelling.`,
        true,
      );
      return;
    }

    const confirmed = myRegistration?.status === 'confirmed';
    const closed = current.status === 'cancelled' || current.status === 'completed';
    if (confirmed) {
      setMessage(`You're signed up${asRole(myRegistration?.roleId)} for this opportunity.`);
      if (!closed) setHidden(cancelButton, false);
      return;
    }
    if (myRegistration?.status === 'cancelled') {
      // A cancelled registration may be reactivated while places remain.
      if (current.status === 'open' && !isOpportunityOver(current)) {
        setMessage('You cancelled your earlier registration. You can sign up again.');
        setHidden(volunteerButton, false);
        showRoleChoice();
      } else {
        setMessage('You cancelled your registration.');
      }
      return;
    }
    if (closed) {
      setMessage(`This opportunity is ${statusLabel(current.status).toLowerCase()}. Sign-up is closed.`);
      return;
    }
    if (current.status === 'filled') {
      setMessage('This opportunity is filled. All requested places are confirmed.');
      return;
    }
    if (isOpportunityOver(current)) {
      setMessage('This opportunity has already ended.');
      return;
    }
    setMessage(
      opportunityRoles(current).length > 1
        ? 'You are not signed up yet. Choose a role, then select Volunteer.'
        : 'You are not signed up yet.',
    );
    setHidden(volunteerButton, false);
    showRoleChoice();
  };

  const requestRender = () => {
    if (scope.lock.isBusy) {
      renderPending = true;
      return;
    }
    renderRegistration();
  };

  const loadRegistration = async (epoch: number, uid: string) => {
    try {
      const registration = await readMyRegistration(id, uid);
      await interestTestPause('volunteer-load');
      if (!scope.current(epoch, uid)) return;
      myRegistration = registration;
      registrationState = 'loaded';
    } catch (error) {
      if (!scope.current(epoch, uid)) return;
      myRegistration = null;
      registrationState = 'failed';
      registrationError = humanizeError(error);
    }
    requestRender();
  };

  /**
   * Re-reads the opportunity and the registration of the account that made a change. `committed` is
   * the registration the write returned: a failed or empty re-read keeps it. Without it, a failed read
   * leaves the registration unknown, never absent. Work for an earlier account refreshes only the
   * public details.
   */
  const reload = async (
    epoch: number,
    uid: string,
    committed?: VolunteerRegistrationDoc,
  ): Promise<{ refreshError?: string }> => {
    let refreshError: string | undefined;
    const [fresh, mine] = await Promise.all([
      readOpportunity(id).catch((error: unknown) => {
        refreshError = humanizeError(error);
        return null;
      }),
      readMyRegistration(id, uid).then(
        (registration) => ({ ok: true as const, registration }),
        (error: unknown) => ({ ok: false as const, error: humanizeError(error) }),
      ),
    ]);
    if (fresh) current = fresh;
    renderDetails();
    if (!scope.current(epoch, uid)) {
      requestRender();
      return {};
    }
    if (mine.ok && mine.registration) {
      myRegistration = mine.registration;
      registrationState = 'loaded';
    } else if (committed) {
      myRegistration = committed;
      registrationState = 'loaded';
      refreshError ||= mine.ok ? 'Could not re-read your registration after the write succeeded.' : mine.error;
    } else if (mine.ok) {
      myRegistration = null;
      registrationState = 'loaded';
    } else {
      myRegistration = null;
      registrationState = 'failed';
      registrationError = mine.error;
      refreshError ||= mine.error;
    }
    renderRegistration();
    return refreshError ? { refreshError } : {};
  };

  signInButton?.addEventListener('click', () => {
    const token = scope.epoch;
    void scope.action('signIn')?.run(async () => {
      rememberReturnPath();
      try {
        await signInWithGoogle();
        const back = consumeReturnPath();
        if (back && back !== `${location.pathname}${location.search}`) location.assign(back);
      } catch (error) {
        if (token !== scope.epoch || scope.uid) return;
        const text = humanizeError(error);
        setMessage(text, true);
        notify(text, 'error');
      }
    });
  });

  volunteerButton?.addEventListener('click', () => {
    const uid = scope.uid;
    const epoch = scope.epoch;
    const session = latestSession;
    if (!uid || registrationState !== 'loaded' || scope.lock.isBusy) return;
    const roles = opportunityRoles(current);
    const multiRole = roles.length > 1;
    if (multiRole && !chosenRoleId) {
      setMessage('Choose a role first.', true);
      roleOptions?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
      return;
    }
    // The role the member reviews in the confirmation. If it is removed before the write, the
    // transaction refuses the sign-up instead of counting it in another role.
    const roleId = multiRole ? chosenRoleId : (roles[0]?.id ?? null);
    if (!roleId) return;
    if (!window.confirm(signUpConfirmText(current, roleId))) {
      return;
    }
    if (!scope.current(epoch, uid)) return;
    const name = session?.profile?.displayName || session?.user?.displayName || 'Member';
    void scope.action('volunteer')?.run(async () => {
      try {
        let result: Awaited<ReturnType<typeof registerForOpportunity>>;
        try {
          result = await registerForOpportunity(id, uid, name, roleId);
        } finally {
          await interestTestPause('volunteer-register');
        }
        if (!scope.current(epoch, uid)) return;
        myRegistration = result.value;
        registrationState = 'loaded';
        renderRegistration();
        const done = `You're signed up${asRole(result.value.roleId)} for this opportunity.`;
        notify(done, 'success');
        setMessage(done);
        const followUp = await reload(epoch, uid, result.value);
        if (!scope.current(epoch, uid)) return;
        const refreshError = followUp.refreshError || result.refreshError;
        if (refreshError) {
          myRegistration = result.value;
          registrationState = 'loaded';
          renderRegistration();
          setMessage(
            `You're signed up. Details could not refresh (${refreshError}). Do not volunteer again.`,
            true,
          );
          notify("You're signed up, but the page could not refresh. Do not duplicate the registration.", 'error');
        }
      } catch (error) {
        if (!scope.current(epoch, uid)) return;
        const text = humanizeError(error);
        notify(text, 'error');
        await reload(epoch, uid);
        if (!scope.current(epoch, uid)) return;
        setMessage(
          registrationState === 'failed'
            ? `${text} Your registration could not be checked afterwards. Reload the page before trying again.`
            : text,
          true,
        );
      }
    });
  });

  cancelButton?.addEventListener('click', () => {
    const uid = scope.uid;
    const epoch = scope.epoch;
    if (!uid || registrationState !== 'loaded' || scope.lock.isBusy) return;
    if (
      !window.confirm(
        `Cancel your registration${asRole(myRegistration?.roleId)} for “${current.title}” on ${opportunityWhen(current)}?\n\n${
          current.seriesId ? 'Only this date is cancelled. Your sign-ups for other dates stay as they are.\n\n' : ''
        }Choose OK to release your place, or Cancel to keep your registration.`,
      )
    ) {
      return;
    }
    if (!scope.current(epoch, uid)) return;
    void scope.action('cancel')?.run(async () => {
      try {
        let result: Awaited<ReturnType<typeof cancelOpportunityRegistration>>;
        try {
          result = await cancelOpportunityRegistration(id, uid);
        } finally {
          await interestTestPause('volunteer-cancel');
        }
        if (!scope.current(epoch, uid)) return;
        myRegistration = result.value;
        registrationState = 'loaded';
        renderRegistration();
        notify('Your registration was cancelled.', 'success');
        setMessage('Your registration was cancelled.');
        const followUp = await reload(epoch, uid, result.value);
        if (!scope.current(epoch, uid)) return;
        const refreshError = followUp.refreshError || result.refreshError;
        if (refreshError) {
          myRegistration = result.value;
          registrationState = 'loaded';
          renderRegistration();
          setMessage(
            `Your registration was cancelled. Details could not refresh (${refreshError}). Do not cancel again.`,
            true,
          );
          notify('Cancelled, but the page could not refresh.', 'error');
        }
      } catch (error) {
        if (!scope.current(epoch, uid)) return;
        const text = humanizeError(error);
        setMessage(text, true);
        notify(text, 'error');
      }
    });
  });

  renderDetails();
  setHidden(loading, true);
  setHidden(missing, true);
  setHidden(ready, false);

  subscribeToAuthSession((session) => {
    latestSession = session;
    if (scope.update(session)) {
      // Another account, none, or a profile that failed or is reloading: forget everything private
      // at once, even while an earlier account's work is still running.
      renderPending = false;
      myRegistration = null;
      registrationState = 'loading';
      registrationError = '';
      chosenRoleId = null;
      const uid = scope.uid;
      if (uid) void loadRegistration(scope.epoch, uid);
      void paintFinderLink(uid);
      void paintAttendanceLink(uid);
    }
    requestRender();
  });
}

const page = document.querySelector('[data-volunteer-opportunity]');
if (page instanceof HTMLElement) {
  installInterestTestDelay();
  void initVolunteerOpportunityPage(page);
}
