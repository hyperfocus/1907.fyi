import { capacitySummary, publicContact, remainingLabel, statusNote } from '../lib/coordination';
import { FIREBASE_USE_EMULATORS, isFirebaseConfigured } from '../lib/firebase/config';
import { eventDetailHref } from '../lib/firebase/calendar-events';
import { subscribeToAuthSession, signInWithGoogle, type AuthSession } from '../lib/firebase/session';
import {
  cancelOpportunityRegistration,
  getMyRegistration,
  getVolunteerOpportunity,
  registerForOpportunity,
} from '../lib/firebase/volunteer-opportunities';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { createAsyncAction } from '../lib/ui/async-action';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';
import { volunteerDetailLabels, volunteerServiceScopeLabels } from '../lib/site';
import { safeSourceHref } from '../lib/volunteers/validate';
import {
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
  opportunityWhen,
  rememberReturnPath,
  roleAvailability,
  setHidden,
  statusLabel,
} from './volunteer-ui';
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
  let myRegistration: VolunteerRegistrationDoc | null = null;
  /** The account `myRegistration` belongs to; null when signed out. */
  let registrationOwner: string | null = null;
  /** Changes with every account change, so work started for another account is ignored. */
  let registrationEpoch = 0;
  let registrationLoaded = false;
  let latestSession: AuthSession | null = null;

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
  const lock = new OperationLock();
  const signInAction = signInButton ? createAsyncAction(signInButton, { busy: 'Signing in…' }, lock) : null;
  const volunteerAction = volunteerButton ? createAsyncAction(volunteerButton, { busy: 'Signing you up…' }, lock) : null;
  const cancelAction = cancelButton ? createAsyncAction(cancelButton, { busy: 'Cancelling…' }, lock) : null;

  const setMessage = (text: string, isError = false) => {
    if (!message) return;
    message.textContent = text;
    message.classList.toggle('text-red-800', isError);
    message.classList.toggle('dark:text-red-200', isError);
  };

  const roleChoice = query(root, '[data-opp-role-choice]');
  const roleOptions = query(root, '[data-opp-role-options]');
  let chosenRoleId: string | null = null;

  /** Radio choice of role, shown only beside the Volunteer button on a multi-role opportunity. */
  const showRoleChoice = () => {
    const roles = opportunityRoles(current);
    if (roles.length < 2 || !roleOptions) {
      setHidden(roleChoice, true);
      return;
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

  const hideButtons = () => {
    setHidden(signInButton, true);
    setHidden(volunteerButton, true);
    setHidden(cancelButton, true);
    setHidden(roleChoice, true);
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
    if (session.status === 'error' || !session.profile) {
      setMessage(session.error || 'Your profile could not be loaded. Sign out and sign in again.', true);
      return;
    }
    if (!operationalMutationsAllowed()) {
      setMessage('Sign-up is disabled on Hosting preview domains. It works on the live site and the emulators.');
      return;
    }
    if (session.user.uid !== registrationOwner || !registrationLoaded) {
      setMessage('Checking your registration…');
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

  const ownsRegistration = (epoch: number) => epoch === registrationEpoch;

  /** Renders now, or once the running sign-up or cancellation has finished. */
  let renderPending = false;
  const requestRender = () => {
    if (lock.isBusy) {
      renderPending = true;
      return;
    }
    renderRegistration();
  };
  lock.subscribe((busy) => {
    if (busy || !renderPending) return;
    renderPending = false;
    renderRegistration();
  });

  /**
   * Refresh opportunity + registration for the account that started the work (`epoch`). When
   * `preserveRegistration` is set, a failed or empty registration read keeps that committed value
   * instead of clearing the UI. After an account change only the public details are refreshed.
   */
  const reload = async (
    uid: string,
    epoch: number,
    options: { preserveRegistration?: VolunteerRegistrationDoc } = {},
  ): Promise<{ refreshError?: string }> => {
    let refreshError: string | undefined;
    const fallback = options.preserveRegistration ?? myRegistration;
    let nextRegistration: VolunteerRegistrationDoc | null = myRegistration;

    const freshPromise = readOpportunity(id).catch((error: unknown) => {
      refreshError = humanizeError(error);
      return null;
    });

    const minePromise = readMyRegistration(id, uid)
      .then((registration) => {
        if (registration) {
          nextRegistration = registration;
          return;
        }
        if (options.preserveRegistration) {
          nextRegistration = options.preserveRegistration;
          refreshError = refreshError || 'Could not re-read your registration after the write succeeded.';
        } else {
          nextRegistration = null;
        }
      })
      .catch((error: unknown) => {
        nextRegistration = fallback;
        refreshError = humanizeError(error);
      });

    const fresh = await freshPromise;
    await minePromise;
    if (fresh) current = fresh;
    renderDetails();
    if (!ownsRegistration(epoch)) {
      requestRender();
      return {};
    }
    myRegistration = nextRegistration;
    registrationLoaded = true;
    renderRegistration();
    return refreshError ? { refreshError } : {};
  };

  signInButton?.addEventListener('click', () => {
    void signInAction?.run(async () => {
      rememberReturnPath();
      try {
        await signInWithGoogle();
        const back = consumeReturnPath();
        if (back && back !== `${location.pathname}${location.search}`) location.assign(back);
      } catch (error) {
        setMessage(humanizeError(error), true);
        notify(humanizeError(error), 'error');
      }
    });
  });

  volunteerButton?.addEventListener('click', () => {
    const session = latestSession;
    const user = session?.user;
    if (!user || !current || user.uid !== registrationOwner || !registrationLoaded) return;
    const epoch = registrationEpoch;
    const roles = opportunityRoles(current);
    const multiRole = roles.length > 1;
    if (multiRole && !chosenRoleId) {
      setMessage('Choose a role first.', true);
      roleOptions?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
      return;
    }
    const roleId = multiRole ? chosenRoleId : null;
    const when = opportunityWhen(current);
    if (
      !window.confirm(
        `Volunteer${asRole(roleId ?? roles[0]?.id)} for “${current.title}” on ${when}?\n\nChoose OK to create your registration, or Cancel to leave without writing anything.`,
      )
    ) {
      return;
    }
    void volunteerAction?.run(async () => {
      try {
        const name = session?.profile?.displayName || user.displayName || 'Member';
        const result = await registerForOpportunity(id, user.uid, name, roleId ?? undefined);
        if (!ownsRegistration(epoch)) return;
        myRegistration = result.value;
        renderRegistration();
        const done = `You're signed up${asRole(result.value.roleId)} for this opportunity.`;
        notify(done, 'success');
        setMessage(done);
        const followUp = await reload(user.uid, epoch, { preserveRegistration: result.value });
        if (!ownsRegistration(epoch)) return;
        const refreshError = followUp.refreshError || result.refreshError;
        if (refreshError) {
          myRegistration = result.value;
          renderRegistration();
          setMessage(
            `You're signed up. Details could not refresh (${refreshError}). Do not volunteer again.`,
            true,
          );
          notify("You're signed up, but the page could not refresh. Do not duplicate the registration.", 'error');
        }
      } catch (error) {
        if (!ownsRegistration(epoch)) return;
        const text = humanizeError(error);
        setMessage(text, true);
        notify(text, 'error');
        await reload(user.uid, epoch).catch(() => undefined);
        if (!ownsRegistration(epoch)) return;
        setMessage(text, true);
      }
    });
  });

  cancelButton?.addEventListener('click', () => {
    const user = latestSession?.user;
    if (!user || !current || user.uid !== registrationOwner || !registrationLoaded) return;
    const epoch = registrationEpoch;
    if (
      !window.confirm(
        `Cancel your registration for “${current.title}” on ${opportunityWhen(current)}?\n\nChoose OK to release your place, or Cancel to keep your registration.`,
      )
    ) {
      return;
    }
    void cancelAction?.run(async () => {
      try {
        const result = await cancelOpportunityRegistration(id, user.uid);
        if (!ownsRegistration(epoch)) return;
        myRegistration = result.value;
        renderRegistration();
        notify('Your registration was cancelled.', 'success');
        setMessage('Your registration was cancelled.');
        const followUp = await reload(user.uid, epoch, { preserveRegistration: result.value });
        if (!ownsRegistration(epoch)) return;
        const refreshError = followUp.refreshError || result.refreshError;
        if (refreshError) {
          myRegistration = result.value;
          renderRegistration();
          setMessage(
            `Your registration was cancelled. Details could not refresh (${refreshError}). Do not cancel again.`,
            true,
          );
          notify('Cancelled, but the page could not refresh.', 'error');
        }
      } catch (error) {
        if (!ownsRegistration(epoch)) return;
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

  let loadingEpoch = -1;
  subscribeToAuthSession((session) => {
    latestSession = session;
    const uid = session.user?.uid ?? null;
    if (uid !== registrationOwner) {
      // A different account (or none): forget everything shown for the previous one at once.
      registrationOwner = uid;
      registrationEpoch += 1;
      registrationLoaded = false;
      myRegistration = null;
      chosenRoleId = null;
    }
    if (uid && session.status === 'ready' && session.profile && !registrationLoaded && loadingEpoch !== registrationEpoch) {
      const epoch = registrationEpoch;
      loadingEpoch = epoch;
      void readMyRegistration(id, uid)
        .catch(() => null)
        .then((registration) => {
          if (!ownsRegistration(epoch) || registrationLoaded) return;
          myRegistration = registration;
          registrationLoaded = true;
          requestRender();
        });
    }
    requestRender();
  });
}

const page = document.querySelector('[data-volunteer-opportunity]');
if (page instanceof HTMLElement) {
  void initVolunteerOpportunityPage(page);
}
