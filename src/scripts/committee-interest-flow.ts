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
  type InterestAvailabilityResult,
} from '../lib/organization/operations/interest';
import type { InterestMode, OrganizationPublicGroupRecord } from '../lib/organization/operations/types';
import { createAsyncAction } from '../lib/ui/async-action';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import { OperationLock } from '../lib/ui/operation-lock';
import { consumeReturnPath, rememberReturnPath } from './volunteer-ui';

type Step = 'unavailable' | 'signin' | 'already' | 'choose' | 'review' | 'done';

function standingNames(): Map<string, string> {
  const node = document.getElementById('committee-names');
  try {
    const rows = JSON.parse(node?.textContent ?? '[]') as { id: string; name: string }[];
    return new Map(rows.map((row) => [row.id, row.name]));
  } catch {
    return new Map();
  }
}

export async function initInterestFlow(root: HTMLElement): Promise<void> {
  const q = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const message = q('[data-interest-message]');
  const steps = [...root.querySelectorAll<HTMLElement>('[data-interest-step]')];
  const form = q<HTMLFormElement>('form[data-interest-step="choose"]');
  const modesHost = q('[data-interest-modes]');
  const chooseError = q('[data-interest-choose-error]');
  const submitButton = q<HTMLButtonElement>('[data-interest-submit]');
  const editButton = q<HTMLButtonElement>('[data-interest-edit]');
  const signInButton = q<HTMLButtonElement>('[data-interest-sign-in]');

  const lock = new OperationLock();
  const submitAction = submitButton ? createAsyncAction(submitButton, { busy: 'Submitting…' }, lock) : null;
  const signInAction = signInButton ? createAsyncAction(signInButton, { busy: 'Signing in…' }, lock) : null;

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
    const { getPublicGroup, organizationClientDb } = await import('../lib/firebase/organization');
    display = await getPublicGroup(organizationClientDb(), groupId);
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

  const availability: InterestAvailabilityResult = interestAvailability(display, new Date());
  if (availability.state !== 'open' || !name) {
    unavailable(interestAvailabilityMessages[availability.state]);
    return;
  }

  let session: AuthSession | null = null;
  let uid: string | null = null;
  let loadedFor: string | null = null;
  let generation = 0;
  let chosen: InterestMode | null = null;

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
    form?.reset();
    for (const selector of ['[data-interest-review-account]', '[data-interest-review-mode]', '[data-interest-done-summary]']) {
      const node = q(selector);
      if (node) node.textContent = '';
    }
  };

  const loadForUser = async (current: AuthSession) => {
    const user = current.user!;
    const token = ++generation;
    setMessage('Checking for an earlier request…');
    try {
      const { getMyInterest } = await import('../lib/firebase/organization-interest');
      const { organizationClientDb } = await import('../lib/firebase/organization');
      const mine = await getMyInterest(organizationClientDb(), user.uid, groupId);
      if (token !== generation) return;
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
      if (token !== generation) return;
      setMessage(humanizeError(error), true);
    }
  };

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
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
    const account = [session?.profile?.displayName || session?.user?.displayName, session?.profile?.email || session?.user?.email]
      .filter(Boolean)
      .join(' · ');
    set('[data-interest-review-account]', account);
    show('review');
    submitButton?.focus();
  });

  editButton?.addEventListener('click', () => {
    renderModes();
    show('choose');
  });

  submitButton?.addEventListener('click', () => {
    const user = session?.user;
    const mode = chosen;
    if (!user || !mode) return;
    const token = generation;
    void submitAction?.run(async () => {
      try {
        const [{ submitInterest }, { organizationDb }] = await Promise.all([
          import('../lib/firebase/organization-interest'),
          import('../lib/firebase/organization'),
        ]);
        const result = await submitInterest(organizationDb(), user.uid, groupId, mode);
        if (token !== generation) return;
        if (result.outcome === 'already-submitted') {
          setMessage('');
          show('already');
          return;
        }
        const summary = q('[data-interest-done-summary]');
        if (summary) summary.textContent = `${name}: ${interestModeLabels[mode]}.`;
        setMessage('');
        show('done', true);
        notify('Your interest was submitted.', 'success');
      } catch (error) {
        if (token !== generation) return;
        const text = humanizeError(error);
        setMessage(text, true);
        notify(text, 'error');
      }
    });
  });

  signInButton?.addEventListener('click', () => {
    void signInAction?.run(async () => {
      rememberReturnPath();
      try {
        await signInWithGoogle();
        const back = consumeReturnPath();
        if (back && back !== `${location.pathname}${location.search}`) location.assign(back);
      } catch (error) {
        setMessage(humanizeError(error), true);
      }
    });
  });

  subscribeToAuthSession((next) => {
    session = next;
    if (next.status === 'initializing' || next.status === 'idle') {
      setMessage('Checking your account…');
      return;
    }
    if (!next.configured) {
      unavailable('Sign-in is not configured in this build.');
      return;
    }
    const nextUid = next.user?.uid ?? null;
    if (nextUid !== uid) {
      generation += 1;
      uid = nextUid;
      loadedFor = null;
      resetPrivate();
    }
    if (!next.user) {
      setMessage('Sign in to express interest. You can browse committees without signing in.');
      show('signin');
      return;
    }
    if (next.status === 'error' || !next.profile) {
      setMessage(next.error || 'Your profile could not be loaded. Sign out and sign in again.', true);
      show('unavailable');
      return;
    }
    if (loadedFor === next.user.uid || lock.isBusy) return;
    loadedFor = next.user.uid;
    void loadForUser(next);
  });
}

const flow = document.querySelector('[data-interest-flow]');
if (flow instanceof HTMLElement) void initInterestFlow(flow);
