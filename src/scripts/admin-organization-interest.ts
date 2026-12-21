import type { InterestCursor, InterestWithId } from '../lib/firebase/organization-interest';
import { subscribeToAuthSession } from '../lib/firebase/session';
import { interestModeLabels, interestStatusLabels } from '../lib/organization/operations/interest';
import { isLocalGroupId } from '../lib/organization/operations/types';
import { humanizeError } from '../lib/ui/errors';
import {
  accessSnapshotMatches,
  controlBannerText,
  readStandingLabels,
  setOrganizationStatus,
  snapshotAccess,
  subscribeOrganizationPage,
  type OrganizationAccessSnapshot,
  type OrganizationRuntimeState,
} from './admin-organization-shared';
import { installInterestTestDelay, interestTestPause } from './interest-test-delay';

/**
 * Administrator-only interest review (milestone 1A). Read-only: administrators see each request's
 * account, preference, dates and status for one group. Rules refuse these reads for everyone else,
 * including grant holders.
 *
 * Lifecycle: a pending access check hides the review and cancels any read in flight. If the check
 * settles with unchanged administrator access, interrupted reads start again; any other outcome, or a
 * different signed-in account, purges every row first.
 */

function dateOf(value: unknown): string {
  const stamp = value as { toDate?: () => Date } | null;
  const date = stamp && typeof stamp.toDate === 'function' ? stamp.toDate() : null;
  return date ? date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

export function initOrganizationInterestPage(): void {
  const root = document.querySelector<HTMLElement>('[data-organization-surface="interest"]');
  if (!root) return;
  const status = document.getElementById('organization-admin-status');
  const banner = document.getElementById('organization-control-banner');
  const denied = root.querySelector<HTMLElement>('[data-interest-denied]');
  const review = root.querySelector<HTMLElement>('[data-interest-review]');
  const select = root.querySelector<HTMLSelectElement>('[data-interest-group]');
  const table = root.querySelector<HTMLTableElement>('[data-interest-table]');
  const rows = root.querySelector<HTMLElement>('[data-interest-rows]');
  const reviewStatus = root.querySelector<HTMLElement>('[data-interest-review-status]');
  const more = root.querySelector<HTMLButtonElement>('[data-interest-more]');
  if (!review || !select || !table || !rows || !reviewStatus) return;
  installInterestTestDelay();

  let snapshot: OrganizationAccessSnapshot | null = null;
  let readToken = 0;
  let groupsLoaded = false;
  let groupsToken = 0;
  /** The read a pending access check interrupted, resumed only if access settles unchanged. */
  let interrupted: { groupId: string } | null = null;
  let inFlight: { groupId: string } | null = null;
  let loadedGroup: string | null = null;
  let loadedCount = 0;
  let cursor: InterestCursor | null = null;

  const authorized = (access: OrganizationAccessSnapshot) =>
    access.role === 'administrator' && snapshot === access && accessSnapshotMatches(access);

  const setMore = (visible: boolean, busy = false) => {
    if (!more) return;
    more.hidden = !visible;
    more.disabled = busy;
    more.textContent = busy ? 'Loading…' : 'Load more requests';
    more.setAttribute('aria-busy', busy ? 'true' : 'false');
  };

  /** Cancels every outstanding read and removes every row. */
  const clearRows = () => {
    readToken += 1;
    inFlight = null;
    loadedGroup = null;
    loadedCount = 0;
    cursor = null;
    rows.replaceChildren();
    table.hidden = true;
    reviewStatus.textContent = '';
    setMore(false);
  };

  const clearAll = () => {
    clearRows();
    interrupted = null;
    snapshot = null;
    groupsLoaded = false;
    groupsToken += 1;
    review.hidden = true;
    if (denied) denied.hidden = true;
    select.replaceChildren(new Option('Choose a group', ''));
  };

  const fillGroups = async (access: OrganizationAccessSnapshot) => {
    const token = ++groupsToken;
    const fresh = () => token === groupsToken && authorized(access);
    const options = readStandingLabels().map((item) => new Option(`${item.name} (standing)`, item.id));
    try {
      const { listOrganizationGroups, organizationClientDb } = await import('../lib/firebase/organization');
      const page = await listOrganizationGroups(organizationClientDb());
      if (!fresh()) return;
      for (const group of page.items) {
        if (isLocalGroupId(group.groupId)) options.push(new Option(`${group.name ?? group.groupId} (local)`, group.groupId));
      }
    } catch {
      // Standing committees still list; local groups appear once records can be read.
    }
    if (!fresh()) return;
    const previous = select.value;
    select.replaceChildren(new Option('Choose a group', ''), ...options);
    if (options.some((option) => option.value === previous)) select.value = previous;
    groupsLoaded = true;
  };

  const rowFor = (interest: InterestWithId, account: { displayName?: string | null; email?: string | null } | null) => {
    const tr = document.createElement('tr');
    tr.className = 'border-b border-line align-top dark:border-line-dark';
    tr.dataset.interestRow = interest.uid;
    const cells = [
      account ? [account.displayName, account.email].filter(Boolean).join(' · ') : 'Account not found',
      interestModeLabels[interest.mode],
      interestStatusLabels[interest.status],
      dateOf(interest.submittedAt),
      interest.status === 'withdrawn' ? dateOf(interest.withdrawnAt) : '—',
    ];
    for (const text of cells) {
      const td = document.createElement('td');
      td.className = 'py-2 pr-3';
      td.textContent = text;
      tr.append(td);
    }
    return tr;
  };

  /** Reads the first page for a group, or the next page of the group already shown. */
  const readPage = async (groupId: string, append: boolean) => {
    const access = snapshot;
    if (!groupId || !access || !authorized(access)) return;
    if (!append) clearRows();
    else readToken += 1;
    const token = readToken;
    const from = append ? cursor : null;
    inFlight = { groupId };
    if (append) setMore(true, true);
    else reviewStatus.textContent = 'Loading requests…';
    const fresh = () => token === readToken && authorized(access) && select.value === groupId;
    try {
      const [{ listGroupInterests }, { organizationClientDb }, { getManagedUser }] = await Promise.all([
        import('../lib/firebase/organization-interest'),
        import('../lib/firebase/organization'),
        import('../lib/firebase/users'),
      ]);
      const page = await listGroupInterests(organizationClientDb(), groupId, from);
      const accounts = await Promise.all(page.items.map((row) => getManagedUser(row.uid).catch(() => null)));
      await interestTestPause('admin-review');
      if (!fresh()) return;
      inFlight = null;
      loadedGroup = groupId;
      cursor = page.nextCursor;
      loadedCount += page.items.length;
      rows.append(...page.items.map((interest, index) => rowFor(interest, accounts[index] ?? null)));
      table.hidden = loadedCount === 0;
      setMore(Boolean(page.nextCursor));
      reviewStatus.textContent =
        loadedCount === 0
          ? 'No expressions of interest for this group.'
          : `${loadedCount} request${loadedCount === 1 ? '' : 's'} shown${page.nextCursor ? '. More are available.' : '.'}`;
    } catch (error) {
      if (!fresh()) return;
      inFlight = null;
      setMore(Boolean(cursor) && loadedGroup === groupId);
      reviewStatus.textContent = humanizeError(error);
    }
  };

  select.addEventListener('change', () => {
    interrupted = null;
    if (!select.value) {
      clearRows();
      return;
    }
    void readPage(select.value, false);
  });

  more?.addEventListener('click', () => {
    if (loadedGroup && loadedGroup === select.value && cursor) void readPage(loadedGroup, true);
  });

  // A different signed-in account purges the table at once, before the access check settles.
  subscribeToAuthSession((session) => {
    if (snapshot && session.user?.uid !== snapshot.uid) clearAll();
  });

  subscribeOrganizationPage((state: OrganizationRuntimeState | null, meta) => {
    if (meta?.pending) {
      review.hidden = true;
      if (inFlight) {
        // Restart from the first page on resume so the rows shown always come from one access check.
        interrupted = { groupId: inFlight.groupId };
        clearRows();
      }
      if (banner) banner.hidden = true;
      setOrganizationStatus(status, 'Checking organization access…');
      return;
    }
    if (!state) {
      clearAll();
      if (banner) banner.hidden = true;
      setOrganizationStatus(status, meta?.error || 'Waiting for administrative access…', meta?.error ? 'error' : 'info');
      return;
    }
    if (banner) {
      banner.hidden = false;
      banner.textContent = controlBannerText(state);
    }
    if (state.role !== 'administrator') {
      clearAll();
      if (denied) denied.hidden = false;
      setOrganizationStatus(status, 'Interest review is for website administrators only.', 'warning');
      return;
    }
    if (!state.persistenceAvailable) {
      clearAll();
      setOrganizationStatus(status, 'Organization records are not enabled in this build.', 'warning');
      return;
    }
    const sameAccess = Boolean(meta?.sameAccess) && snapshot !== null && snapshot.uid === state.uid;
    if (!sameAccess) clearAll();
    snapshot = snapshotAccess(state);
    if (denied) denied.hidden = true;
    review.hidden = false;
    setOrganizationStatus(status, 'Interest review ready.');
    if (!groupsLoaded) void fillGroups(snapshot);
    const resume = interrupted;
    interrupted = null;
    if (resume && resume.groupId === select.value) void readPage(resume.groupId, false);
  });
}
