import { isFirebaseConfigured } from '../lib/firebase/config';
import { signInWithGoogle, subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { getVolunteerOpportunity, opportunityDetailHref } from '../lib/firebase/volunteer-opportunities';
import { declineVolunteerInvitation, listMyInvitations } from '../lib/firebase/volunteer-invitations';
import { operationalMutationsAllowed } from '../lib/firebase/write-env';
import { createAccountScope } from '../lib/ui/account-scope';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import {
  invitationDisplayStatus,
  invitationSponsorCurrent,
  invitationStatusLabels,
  suggestedRoleState,
  type VolunteerInvitationDoc,
} from '../lib/volunteers/invitations';
import { hasNamedRoles, type VolunteerOpportunityDoc } from '../lib/volunteers/types';
import { h, opportunityWhen, setHidden } from './volunteer-ui';

type Step = 'checking' | 'signed-out' | 'error' | 'ready';
type Entry = { invitation: VolunteerInvitationDoc; opportunity: VolunteerOpportunityDoc | null };

let initialized = false;

/** The member's own invitations: pending ones to review, and a history. Responding is always optional. */
export function initMyInvitations(): void {
  const root = document.querySelector<HTMLElement>('[data-my-invitations]');
  if (!root || !isFirebaseConfigured() || initialized) return;
  initialized = true;

  const q = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const status = q('[data-invitations-status]');
  const steps = [...root.querySelectorAll<HTMLElement>('[data-invitations-step]')];
  const pendingList = q('[data-invitations-pending]')!;
  const historyList = q('[data-invitations-history]')!;
  const errorDetail = q('[data-invitations-error-detail]');

  const scope = createAccountScope({
    retry: { button: q<HTMLButtonElement>('[data-invitations-retry]'), busy: 'Loading…' },
    signIn: { button: q<HTMLButtonElement>('[data-invitations-sign-in]'), busy: 'Signing in…' },
  });

  const setStatus = (text: string, isError = false) => {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('text-red-800', isError);
    status.classList.toggle('dark:text-red-200', isError);
  };

  const show = (step: Step) => {
    for (const node of steps) node.hidden = node.dataset.invitationsStep !== step;
  };

  const clearPrivate = () => {
    loadToken += 1;
    pendingList.replaceChildren();
    historyList.replaceChildren();
    if (errorDetail) errorDetail.textContent = '';
    setStatus('');
  };

  const roleText = (entry: Entry): string | null => {
    const { invitation, opportunity } = entry;
    if (!opportunity || !hasNamedRoles(opportunity)) return null;
    const state = suggestedRoleState(opportunity, invitation.roleId);
    if (state.kind === 'none') return null;
    if (state.kind === 'removed') return 'Suggested role: no longer offered. You can choose another role when you sign up.';
    if (state.kind === 'full') return `Suggested role: ${state.role.name} (now full). You can choose another role with places left.`;
    return `Suggested role: ${state.role.name}`;
  };

  const itemFor = (mine: number, uid: string, entry: Entry, now: number): HTMLLIElement => {
    const { invitation, opportunity } = entry;
    const shown = invitationDisplayStatus(invitation, opportunity, now);
    const li = h('li', 'rounded-xl border border-line p-4 dark:border-line-dark');
    li.setAttribute('data-invitation', invitation.opportunityId);
    li.setAttribute('data-invitation-status', shown);
    li.appendChild(h('p', 'font-bold', opportunity?.title ?? 'Volunteer opportunity'));
    if (opportunity) li.appendChild(h('p', 'text-sm', opportunityWhen(opportunity)));
    const role = roleText(entry);
    if (role) li.appendChild(h('p', 'text-sm', role));
    if (invitation.message) li.appendChild(h('p', 'mt-2 text-sm italic', `Note from the organizer: ${invitation.message}`));
    li.appendChild(h('p', 'mt-2 text-sm font-bold', invitationStatusLabels[shown]));
    if (shown === 'unavailable') {
      const text = invitationSponsorCurrent(invitation, opportunity)
        ? 'This opportunity is no longer taking sign-ups. Nothing is needed from you.'
        : 'Another group now runs this opportunity, so this invitation has ended. Nothing is needed from you; you can still sign up from the opportunity if it is open.';
      li.appendChild(h('p', 'text-sm text-muted dark:text-mist', text));
    }
    if (shown === 'pending') {
      const actions = h('p', 'mt-3 flex flex-wrap gap-2');
      const review = h('a', 'btn btn-primary', 'Review and sign up');
      const state = opportunity ? suggestedRoleState(opportunity, invitation.roleId) : { kind: 'none' as const };
      review.href = `${opportunityDetailHref(invitation.opportunityId)}${state.kind === 'none' ? '' : `&role=${encodeURIComponent(invitation.roleId!)}`}`;
      review.setAttribute('data-invitation-review', invitation.opportunityId);
      const decline = h('button', 'btn btn-secondary', 'Decline');
      decline.type = 'button';
      decline.setAttribute('data-invitation-decline', invitation.opportunityId);
      decline.addEventListener('click', () => declineOne(mine, uid, invitation, decline));
      actions.append(review, decline);
      li.appendChild(actions);
    } else if (opportunity && opportunity.status !== 'draft' && opportunity.status !== 'archived') {
      const link = h('a', 'mt-2 inline-block text-sm font-bold underline underline-offset-4', 'View opportunity');
      link.href = opportunityDetailHref(invitation.opportunityId);
      li.appendChild(link);
    }
    return li;
  };

  const paint = (mine: number, uid: string, entries: Entry[]) => {
    const now = Date.now();
    const pending = entries.filter((entry) => invitationDisplayStatus(entry.invitation, entry.opportunity, now) === 'pending');
    const history = entries.filter((entry) => !pending.includes(entry));
    pendingList.replaceChildren(...pending.map((entry) => itemFor(mine, uid, entry, now)));
    historyList.replaceChildren(...history.map((entry) => itemFor(mine, uid, entry, now)));
    setHidden(q('[data-invitations-pending-empty]'), pending.length > 0);
    setHidden(q('[data-invitations-history-empty]'), history.length > 0);
  };

  /** Only the latest load paints: a slower earlier one (before a decline, say) never overwrites it. */
  let loadToken = 0;

  const load = async (mine: number, uid: string) => {
    const token = ++loadToken;
    show('checking');
    try {
      const invitations = await listMyInvitations(uid);
      const opportunities = await Promise.all(
        invitations.map((invitation) => getVolunteerOpportunity(invitation.opportunityId).catch(() => null)),
      );
      if (!scope.current(mine, uid) || token !== loadToken) return;
      paint(mine, uid, invitations.map((invitation, index) => ({ invitation, opportunity: opportunities[index] ?? null })));
      show('ready');
    } catch (error) {
      if (!scope.current(mine, uid) || token !== loadToken) return;
      // The hidden lists would otherwise keep the last good answer.
      pendingList.replaceChildren();
      historyList.replaceChildren();
      if (errorDetail) errorDetail.textContent = humanizeError(error);
      show('error');
    }
  };

  const declineOne = (mine: number, uid: string, invitation: VolunteerInvitationDoc, button: HTMLButtonElement) => {
    if (!scope.current(mine, uid) || scope.lock.isBusy) return;
    if (!operationalMutationsAllowed()) {
      setStatus('Responding is turned off on preview sites. Nothing was changed.', true);
      return;
    }
    button.disabled = true;
    button.textContent = 'Declining…';
    void scope.lock.run(async () => {
      try {
        await declineVolunteerInvitation(uid, invitation.id);
        if (!scope.current(mine, uid)) return;
        const text = 'Declined. The organizer sees only that you declined; nothing else is recorded.';
        setStatus(text);
        notify(text, 'success');
      } catch (error) {
        if (!scope.current(mine, uid)) return;
        setStatus(`Nothing was changed. ${humanizeError(error)}`, true);
      }
      await load(mine, uid);
    });
  };

  q('[data-invitations-retry]')?.addEventListener('click', () => {
    const uid = scope.uid;
    const mine = scope.epoch;
    if (uid) void scope.action('retry')?.run(() => load(mine, uid));
  });
  q('[data-invitations-sign-in]')?.addEventListener('click', () => {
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
    clearPrivate();
    const uid = scope.uid;
    if (!uid) {
      showWithoutAccount(session);
      return;
    }
    void load(scope.epoch, uid);
  });
}
