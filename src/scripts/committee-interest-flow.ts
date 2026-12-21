import { organizationPersistenceAvailable } from '../lib/access';
import { subscribeToAuthSession, signInWithGoogle, type AuthSession } from '../lib/firebase/session';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import {
  groupProfileHref,
  interestAvailability,
  interestAvailabilityMessages,
  interestGroupIdFromQuery,
  interestModeDescriptions,
  interestModeLabels,
  interestSharingStatus,
  type InterestAvailabilityResult,
} from '../lib/organization/operations/interest';
import type { InterestContact, InterestMode, OrganizationPublicGroupRecord } from '../lib/organization/operations/types';
import { createAsyncAction, type AsyncActionHandle } from '../lib/ui/async-action';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';
import { installInterestTestDelay, interestTestPause } from './interest-test-delay';
import { consumeReturnPath, rememberReturnPath } from './volunteer-ui';

type Step = 'unavailable' | 'signin' | 'checking' | 'already' | 'choose' | 'review' | 'done';

function standingNames(): Map<string, string> {
  const node = document.getElementById('committee-names');
  try {
    const rows = JSON.parse(node?.textContent ?? '[]') as { id: string; name: string }[];
    return new Map(rows.map((row) => [row.id, row.name]));
  } catch {
    return new Map();
  }
}

async function readDisplay(groupId: string): Promise<OrganizationPublicGroupRecord | null> {
  const { getPublicGroup, organizationClientDb } = await import('../lib/firebase/organization');
  return getPublicGroup(organizationClientDb(), groupId);
}

/** The account whose private state the page may show: signed in, with a loaded profile. */
function readyUid(session: AuthSession): string | null {
  return session.status === 'ready' && session.user && session.profile ? session.user.uid : null;
}

export async function initInterestFlow(root: HTMLElement): Promise<void> {
  installInterestTestDelay();
  const q = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const message = q('[data-interest-message]');
  const steps = [...root.querySelectorAll<HTMLElement>('[data-interest-step]')];
  const form = q<HTMLFormElement>('form[data-interest-step="choose"]');
  const modesHost = q('[data-interest-modes]');
  const chooseError = q('[data-interest-choose-error]');
  const submitButton = q<HTMLButtonElement>('[data-interest-submit]');
  const editButton = q<HTMLButtonElement>('[data-interest-edit]');
  const signInButton = q<HTMLButtonElement>('[data-interest-sign-in]');

  /**
   * Operations belong to one account epoch. Each epoch gets its own lock and action handles, so an
   * earlier account's pending submission can neither block the new account nor reset its buttons.
   * While the epoch's lock is held, Back is disabled so the selection cannot change mid-submission.
   */
  type Operations = { lock: OperationLock; submit: AsyncActionHandle | null; signIn: AsyncActionHandle | null };
  let ops: Operations | null = null;
  const createOperations = (): Operations => {
    const lock = new OperationLock();
    const mine: Operations = { lock, submit: null, signIn: null };
    const owns = () => ops === mine;
    mine.submit = submitButton ? createAsyncAction(submitButton, { busy: 'Submitting…' }, lock, { owns }) : null;
    mine.signIn = signInButton ? createAsyncAction(signInButton, { busy: 'Signing in…' }, lock, { owns }) : null;
    lock.subscribe((busy) => {
      if (owns() && editButton) editButton.disabled = busy;
    });
    return mine;
  };
  const renewOperations = () => {
    ops?.submit?.reset();
    ops?.signIn?.reset();
    ops = createOperations();
    if (editButton) editButton.disabled = false;
  };
  renewOperations();
  const currentOps = () => ops!;

  const setMessage = (text: string, isError = false) => {
    if (!message) return;
    message.textContent = text;
    message.classList.toggle('text-red-800', isError);
    message.classList.toggle('dark:text-red-200', isError);
  };

  const show = (step: Step, focus = false) => {
    for (const node of steps) node.hidden = node.dataset.interestStep !== step;
    root.dataset.interestCurrent = step;
    if (focus) steps.find((node) => node.dataset.interestStep === step)?.focus();
  };

  const unavailable = (reason: string) => {
    const node = q('[data-interest-unavailable-reason]');
    if (node) node.textContent = reason;
    setMessage('');
    show('unavailable');
  };

  const groupId = interestGroupIdFromQuery(new URLSearchParams(location.search).get('group'));
  if (!groupId) {
    unavailable('That group is not listed on this site. Choose a committee from the directory.');
    return;
  }
  if (!organizationPersistenceAvailable()) {
    unavailable('Expressions of interest are not enabled on this site yet. Ask the lodge how to help.');
    return;
  }

  let display: OrganizationPublicGroupRecord | null;
  try {
    display = await readDisplay(groupId);
  } catch {
    unavailable('This group could not be loaded. Try again in a moment.');
    return;
  }

  const name = standingNames().get(groupId) ?? display?.name ?? null;
  const profileHref = groupProfileHref(groupId);
  root.querySelectorAll<HTMLAnchorElement>('[data-interest-profile-link], [data-interest-back], [data-interest-cancel]').forEach((link) => {
    if (name) link.href = profileHref;
  });
  const heading = q('[data-interest-group-heading]');
  if (heading && name) heading.textContent = ` in the ${name}`;
  if (name) document.title = `Express interest · ${name}`;

  let availability: InterestAvailabilityResult = interestAvailability(display, new Date());
  if (availability.state !== 'open' || !name) {
    unavailable(interestAvailabilityMessages[availability.state]);
    return;
  }

  /**
   * Every change to the ready account (sign-in, sign-out, switch, a failed or reloading profile) starts
   * a new epoch. Private state is cleared at once, and work begun in an earlier epoch may not touch the
   * page, its confirmations or notifications. Loading never waits on the operation lock, so an earlier
   * account's submission cannot keep the new account from loading.
   */
  let session: AuthSession | null = null;
  let activeUid: string | null = null;
  let epoch = 0;
  let loaded = false;
  let closed = false;
  let chosen: InterestMode | null = null;
  /** The contact snapshot the member agreed to share at review, or null when not sharing. */
  let chosenContact: InterestContact | null = null;
  /** The revision of this account's record when the form was shown (0 for none); consent applies only to it. */
  let reviewedVersion: number | null = null;

  const current = (token: number, uid: string) => token === epoch && activeUid === uid && !closed;

  const renderModes = () => {
    if (!modesHost) return;
    modesHost.replaceChildren(
      ...availability.modes.map((mode) => {
        const label = document.createElement('label');
        label.className =
          'flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border border-line bg-cream p-4 has-[:checked]:border-navy-900 dark:border-line-dark dark:bg-night-2 dark:has-[:checked]:border-fog';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'interest-mode';
        input.value = mode;
        input.className = 'mt-1 h-5 w-5';
        input.checked = chosen === mode;
        const text = document.createElement('span');
        const strong = document.createElement('span');
        strong.className = 'block font-bold';
        strong.textContent = interestModeLabels[mode];
        const detail = document.createElement('span');
        detail.className = 'block text-sm text-muted dark:text-mist';
        detail.textContent = interestModeDescriptions[mode];
        text.append(strong, detail);
        label.append(input, text);
        return label;
      }),
    );
  };

  const resetPrivate = () => {
    chosen = null;
    chosenContact = null;
    reviewedVersion = null;
    form?.reset();
    modesHost?.replaceChildren();
    if (chooseError) chooseError.hidden = true;
    for (const selector of [
      '[data-interest-review-account]',
      '[data-interest-review-mode]',
      '[data-interest-review-sharing]',
      '[data-interest-done-summary]',
    ]) {
      const node = q(selector);
      if (node) node.textContent = '';
    }
  };

  /**
   * Recruitment can close while the page is open; a refusal re-checks the server before explaining.
   * Returns true when the caller must stop: recruitment closed, or the account changed meanwhile.
   */
  const closeIfNoLongerOpen = async (token: number, uid: string): Promise<boolean> => {
    let latest: OrganizationPublicGroupRecord | null;
    try {
      await interestTestPause('submit-recheck');
      latest = await readDisplay(groupId);
    } catch {
      return !current(token, uid);
    }
    if (!current(token, uid)) return true;
    availability = interestAvailability(latest, new Date());
    if (availability.state === 'open') return false;
    closed = true;
    resetPrivate();
    unavailable(interestAvailabilityMessages[availability.state]);
    return true;
  };

  const loadForUser = async (token: number, uid: string) => {
    setMessage('Checking for an earlier request…');
    show('checking');
    try {
      const [{ getMyInterest }, { organizationClientDb }] = await Promise.all([
        import('../lib/firebase/organization-interest'),
        import('../lib/firebase/organization'),
      ]);
      const mine = await getMyInterest(organizationClientDb(), uid, groupId);
      await interestTestPause('member-load');
      if (!current(token, uid)) return;
      reviewedVersion = mine?.version ?? 0;
      if (mine?.status === 'submitted') {
        setMessage('');
        show('already');
        return;
      }
      if (!operationalMutationsAllowed()) {
        unavailable('Submissions are disabled on Hosting preview domains. They work on the live site and the emulators.');
        return;
      }
      setMessage(mine?.status === 'withdrawn' ? 'You withdrew an earlier request. You can express interest again.' : '');
      renderModes();
      show('choose');
    } catch (error) {
      if (!current(token, uid)) return;
      loaded = false;
      setMessage(humanizeError(error), true);
    }
  };

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!activeUid || closed || currentOps().lock.isBusy) return;
    const picked = form.querySelector<HTMLInputElement>('input[name="interest-mode"]:checked');
    if (!picked) {
      if (chooseError) chooseError.hidden = false;
      form.querySelector<HTMLInputElement>('input[name="interest-mode"]')?.focus();
      return;
    }
    if (chooseError) chooseError.hidden = true;
    chosen = picked.value as InterestMode;
    const set = (selector: string, text: string) => {
      const node = q(selector);
      if (node) node.textContent = text;
    };
    set('[data-interest-review-group]', name);
    set('[data-interest-review-mode]', interestModeLabels[chosen]);
    const displayName = session?.profile?.displayName || session?.user?.displayName || '';
    const email = session?.user?.email || '';
    const account = [displayName, session?.profile?.email || email].filter(Boolean).join(' · ');
    set('[data-interest-review-account]', account);
    const share = form.querySelector<HTMLInputElement>('[data-interest-share]')?.checked === true;
    chosenContact = share && email ? { name: displayName || email, email } : null;
    set(
      '[data-interest-review-sharing]',
      chosenContact
        ? `Shared: they will see ${chosenContact.name} · ${chosenContact.email}, how you would like to help and when you submitted.`
        : interestSharingStatus(false),
    );
    show('review');
    submitButton?.focus();
  });

  editButton?.addEventListener('click', () => {
    if (!activeUid || closed || currentOps().lock.isBusy) return;
    renderModes();
    show('choose');
  });

  submitButton?.addEventListener('click', () => {
    const uid = activeUid;
    const mode = chosen;
    const contact = chosenContact;
    const reviewed = reviewedVersion;
    const token = epoch;
    if (!uid || !mode || closed) return;
    void currentOps().submit?.run(async () => {
      try {
        const [{ submitInterest }, { organizationDb }] = await Promise.all([
          import('../lib/firebase/organization-interest'),
          import('../lib/firebase/organization'),
        ]);
        if (!current(token, uid)) return;
        const result = await submitInterest(organizationDb(), uid, groupId, mode, {
          contact,
          reviewedVersion: reviewed ?? undefined,
        });
        await interestTestPause('submit');
        if (!current(token, uid)) return;
        if (result.outcome === 'already-submitted') {
          setMessage('');
          show('already');
          return;
        }
        const summary = q('[data-interest-done-summary]');
        if (summary) summary.textContent = `${name}: ${interestModeLabels[mode]}. ${interestSharingStatus(Boolean(contact))}`;
        setMessage('');
        show('done', true);
        notify('Your interest was submitted.', 'success');
      } catch (error) {
        if (!current(token, uid)) return;
        if (error instanceof Error && error.name === 'InterestRevisionConflictError') {
          // Reload the authoritative record and ask again; consent is never carried over.
          const text = humanizeError(error);
          resetPrivate();
          await loadForUser(token, uid);
          if (!current(token, uid)) return;
          setMessage(text, true);
          notify(text, 'error');
          return;
        }
        if (await closeIfNoLongerOpen(token, uid)) return;
        if (!current(token, uid)) return;
        const text = humanizeError(error);
        setMessage(text, true);
        notify(text, 'error');
      }
    });
  });

  signInButton?.addEventListener('click', () => {
    const token = epoch;
    void currentOps().signIn?.run(async () => {
      rememberReturnPath();
      try {
        await signInWithGoogle();
        const back = consumeReturnPath();
        if (back && back !== `${location.pathname}${location.search}`) location.assign(back);
      } catch (error) {
        if (token !== epoch || activeUid) return;
        setMessage(humanizeError(error), true);
      }
    });
  });

  subscribeToAuthSession((next) => {
    session = next;
    const uid = readyUid(next);
    if (uid !== activeUid || !uid) {
      if (uid !== activeUid) {
        epoch += 1;
        renewOperations();
      }
      activeUid = uid;
      loaded = false;
      resetPrivate();
    }
    if (closed) return;
    if (next.status === 'initializing' || next.status === 'idle') {
      setMessage('Checking your account…');
      show('checking');
      return;
    }
    if (!next.configured) {
      unavailable('Sign-in is not configured in this build.');
      return;
    }
    if (!next.user) {
      setMessage('Sign in to express interest. You can browse committees without signing in.');
      show('signin');
      return;
    }
    if (!uid) {
      const text = next.error || 'Your profile could not be loaded. Sign out and sign in again.';
      unavailable(text);
      setMessage(text, true);
      return;
    }
    if (loaded) return;
    loaded = true;
    void loadForUser(epoch, uid);
  });
}

const flow = document.querySelector('[data-interest-flow]');
if (flow instanceof HTMLElement) void initInterestFlow(flow);
