import type { InterestCursor, InterestWithId } from '../lib/firebase/organization-interest';
import { subscribeToAuthSession } from '../lib/firebase/session';
import { coordinatorReviewGroupIds } from '../lib/organization/operations/admin-access';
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
 * Interest review (milestones 1A and 1B). Read-only.
 *
 * - Administrators choose any group and see each request's account, preference, dates, status and
 *   whether it is shared with coordinators.
 * - A website coordinator (an active `review-interest` grant) chooses among their own groups and sees
 *   only submitted requests the member chose to share: the shared name and email, the preference and
 *   the submission date. Rules refuse every other read.
 *
 * Lifecycle: a pending access check hides the review and cancels any read in flight. If the check
 * settles with unchanged access, interrupted reads start again; any other outcome, or a different
 * signed-in account, purges every row first. Changing group or refreshing cancels earlier reads.
 */

type ReviewMode = 'administrator' | 'coordinator';

function dateOf(value: unknown): string {
  const stamp = value as { toDate?: () => Date } | null;
  const date = stamp && typeof stamp.toDate === 'function' ? stamp.toDate() : null;
  return date ? date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

function mailtoHref(email: string, groupName: string): string {
  const address = encodeURIComponent(email).replace(/%40/g, '@');
  return `mailto:${address}?subject=${encodeURIComponent(`Your interest in the ${groupName}`)}`;
}

const headers: Record<ReviewMode, string[]> = {
  administrator: ['Account', 'Preference', 'Status', 'Submitted', 'Withdrawn', 'Shared with coordinators'],
  coordinator: ['Member', 'Preference', 'Submitted'],
};

const intros: Record<ReviewMode, string> = {
  administrator:
    'As a website administrator you see every request for the group you choose, including ones not shared with coordinators.',
  coordinator:
    'You see active requests that members chose to share with this group’s website coordinators: the name and email they shared, how they would like to help and when they submitted. Contact them from your own email. Withdrawn or unshared requests do not appear.',
};

export function initOrganizationInterestPage(): void {
  const root = document.querySelector<HTMLElement>('[data-organization-surface="interest"]');
  if (!root) return;
  const status = document.getElementById('organization-admin-status');
  const banner = document.getElementById('organization-control-banner');
  const denied = root.querySelector<HTMLElement>('[data-interest-denied]');
  const unavailable = root.querySelector<HTMLElement>('[data-interest-unavailable]');
  const unavailableReason = root.querySelector<HTMLElement>('[data-interest-unavailable-reason]');
  const review = root.querySelector<HTMLElement>('[data-interest-review]');
  const intro = root.querySelector<HTMLElement>('[data-interest-intro]');
  const select = root.querySelector<HTMLSelectElement>('[data-interest-group]');
  const table = root.querySelector<HTMLTableElement>('[data-interest-table]');
  const head = root.querySelector<HTMLElement>('[data-interest-head]');
  const rows = root.querySelector<HTMLElement>('[data-interest-rows]');
  const reviewStatus = root.querySelector<HTMLElement>('[data-interest-review-status]');
  const more = root.querySelector<HTMLButtonElement>('[data-interest-more]');
  const refresh = root.querySelector<HTMLButtonElement>('[data-interest-refresh]');
  const adminLinks = [...root.querySelectorAll<HTMLElement>('[data-interest-admin-link]')];
  if (!review || !select || !table || !rows || !reviewStatus || !head) return;
  installInterestTestDelay();

  let snapshot: OrganizationAccessSnapshot | null = null;
  let mode: ReviewMode | null = null;
  let readToken = 0;
  let groupsLoaded = false;
  let groupsToken = 0;
  /**
   * Rows that were removed without being confirmed (by an access check or a failed read), to be read
   * again for this group at this depth. Resumed when access settles unchanged, or by Refresh.
   */
  let owed: { groupId: string; depth: number } | null = null;
  /** `depth` is how many rows the read was meant to cover, so a resumed read keeps the pages shown. */
  let inFlight: { groupId: string; depth: number } | null = null;
  let loadedGroup: string | null = null;
  let loadedCount = 0;
  let cursor: InterestCursor | null = null;

  const modeFor = (access: OrganizationAccessSnapshot): ReviewMode | null => {
    if (access.role === 'administrator') return 'administrator';
    if (!access.operationsEnabled) return null;
    return coordinatorReviewGroupIds(access.grants, Date.now()).length > 0 ? 'coordinator' : null;
  };

  /** Whether this snapshot is still the settled access and may read `groupId` (or any group). */
  const authorized = (access: OrganizationAccessSnapshot, groupId?: string) => {
    if (snapshot !== access || !accessSnapshotMatches(access)) return false;
    const current = modeFor(access);
    if (!current || current !== mode) return false;
    if (current === 'administrator' || groupId === undefined) return true;
    return coordinatorReviewGroupIds(access.grants, Date.now()).includes(groupId);
  };

  const setMore = (visible: boolean, busy = false) => {
    if (!more) return;
    more.hidden = !visible;
    more.disabled = busy;
    more.textContent = busy ? 'Loading…' : 'Load more requests';
    more.setAttribute('aria-busy', busy ? 'true' : 'false');
  };

  const setRefresh = (visible: boolean, busy = false) => {
    if (!refresh) return;
    refresh.hidden = !visible;
    refresh.disabled = busy;
    refresh.setAttribute('aria-busy', busy ? 'true' : 'false');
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
    setRefresh(false);
  };

  const clearAll = () => {
    clearRows();
    owed = null;
    snapshot = null;
    mode = null;
    groupsLoaded = false;
    groupsToken += 1;
    review.hidden = true;
    if (denied) denied.hidden = true;
    if (unavailable) unavailable.hidden = true;
    if (unavailableReason) unavailableReason.textContent = '';
    if (intro) intro.textContent = '';
    head.replaceChildren();
    select.replaceChildren(new Option('Choose a group', ''));
    for (const link of adminLinks) link.hidden = true;
  };

  const showUnavailable = (text: string) => {
    if (unavailableReason) unavailableReason.textContent = text;
    if (unavailable) unavailable.hidden = false;
  };

  const setHeaders = (current: ReviewMode) => {
    head.replaceChildren(
      ...headers[current].map((text) => {
        const th = document.createElement('th');
        th.scope = 'col';
        th.className = 'py-2 pr-3';
        th.textContent = text;
        return th;
      }),
    );
    table.classList.toggle('min-w-[36rem]', current === 'administrator');
  };

  const groupName = (groupId: string) => {
    const option = [...select.options].find((item) => item.value === groupId);
    return option?.dataset.groupName || groupId;
  };

  const option = (label: string, groupId: string, name: string) => {
    const item = new Option(label, groupId);
    item.dataset.groupName = name;
    return item;
  };

  const fillGroups = async (access: OrganizationAccessSnapshot) => {
    const token = ++groupsToken;
    const fresh = () => token === groupsToken && authorized(access);
    const standing = new Map(readStandingLabels().map((item) => [item.id, item.name]));
    const options: HTMLOptionElement[] = [];
    if (mode === 'administrator') {
      for (const [id, name] of standing) options.push(option(`${name} (standing)`, id, name));
      try {
        const { listOrganizationGroups, organizationClientDb } = await import('../lib/firebase/organization');
        const page = await listOrganizationGroups(organizationClientDb());
        if (!fresh()) return;
        for (const group of page.items) {
          if (isLocalGroupId(group.groupId)) {
            const name = group.name ?? group.groupId;
            options.push(option(`${name} (local)`, group.groupId, name));
          }
        }
      } catch {
        // Standing committees still list; local groups appear once records can be read.
      }
    } else {
      // Coordinators cannot read group records. Names come from the static profiles or the public display.
      const ids = coordinatorReviewGroupIds(access.grants, Date.now());
      let publicNames = new Map<string, string>();
      if (ids.some((id) => !standing.has(id))) {
        try {
          const { listPublicGroups, organizationClientDb } = await import('../lib/firebase/organization');
          const displays = await listPublicGroups(organizationClientDb());
          publicNames = new Map(displays.flatMap((display) => (display.name ? [[display.groupId, display.name]] : [])));
        } catch {
          // Fall back to the group id below.
        }
        if (!fresh()) return;
      }
      for (const id of ids) {
        const name = standing.get(id) ?? publicNames.get(id) ?? id;
        options.push(option(name, id, name));
      }
    }
    if (!fresh()) return;
    const previous = select.value;
    select.replaceChildren(new Option('Choose a group', ''), ...options);
    if (options.some((item) => item.value === previous)) select.value = previous;
    else if (mode === 'coordinator' && options.length === 1) select.value = options[0]!.value;
    groupsLoaded = true;
    if (select.value && select.value !== previous && !inFlight && !loadedGroup) void readRows(select.value, 'first');
  };

  const cell = (content: string | Node) => {
    const td = document.createElement('td');
    td.className = 'py-2 pr-3';
    td.append(content);
    return td;
  };

  const preference = (interest: InterestWithId) => {
    const badge = document.createElement('span');
    badge.className = 'font-bold';
    badge.dataset.interestMode = interest.mode;
    badge.textContent = interestModeLabels[interest.mode];
    return badge;
  };

  const adminRow = (interest: InterestWithId, account: { displayName?: string | null; email?: string | null } | null) => {
    const tr = document.createElement('tr');
    tr.className = 'border-b border-line align-top dark:border-line-dark';
    tr.dataset.interestRow = interest.uid;
    tr.append(
      cell(account ? [account.displayName, account.email].filter(Boolean).join(' · ') : 'Account not found'),
      cell(preference(interest)),
      cell(interestStatusLabels[interest.status]),
      cell(dateOf(interest.submittedAt)),
      cell(interest.status === 'withdrawn' ? dateOf(interest.withdrawnAt) : '—'),
      cell(interest.coordinatorSharing === true && interest.status === 'submitted' ? 'Yes' : 'No'),
    );
    return tr;
  };

  const coordinatorRow = (interest: InterestWithId, groupId: string) => {
    const tr = document.createElement('tr');
    tr.className = 'border-b border-line align-top dark:border-line-dark';
    tr.dataset.interestRow = interest.uid;
    const member = document.createElement('div');
    const name = document.createElement('p');
    name.className = 'font-bold';
    name.textContent = interest.contactName ?? '';
    member.append(name);
    if (interest.contactEmail) {
      const link = document.createElement('a');
      link.className = 'break-all underline underline-offset-4';
      link.href = mailtoHref(interest.contactEmail, groupName(groupId));
      link.textContent = interest.contactEmail;
      link.dataset.interestContact = '';
      const line = document.createElement('p');
      line.append(link);
      member.append(line);
    }
    tr.append(cell(member), cell(preference(interest)), cell(dateOf(interest.submittedAt)));
    return tr;
  };

  /**
   * Reads a group's requests from the server.
   *
   * - `first`: a newly chosen group.
   * - `more`: the next page after the rows shown. Refused while any other read is in flight.
   * - `reconcile`: reads again, from the first page, at least `depth` rows (as many as were shown).
   *   Refresh, resumed reads and each unchanged access check use it, so a request that was withdrawn or
   *   is no longer shared, and its contact details, leave the screen without a manual refresh.
   *
   * `first` and `reconcile` remove every row at once: nothing is shown again until the server confirms
   * it. Load more and Refresh stay unavailable until the read finishes. If it fails, the group and
   * depth are kept in `owed` so Refresh, or the next unchanged access check, can try again.
   *
   * Every read cancels the ones before it, so a late response can never put back removed rows.
   */
  const readRows = async (groupId: string, kind: 'first' | 'more' | 'reconcile', depth = 1) => {
    const access = snapshot;
    const current = mode;
    if (!groupId || !access || !current || !authorized(access, groupId)) return;
    if (kind === 'more' && (inFlight || loadedGroup !== groupId || !cursor)) return;
    const from = kind === 'more' ? cursor : null;
    const target = kind === 'more' ? 1 : Math.max(1, depth);
    if (kind === 'more') {
      readToken += 1;
      inFlight = { groupId, depth: loadedCount + 1 };
      setMore(true, true);
    } else {
      clearRows();
      owed = null;
      inFlight = { groupId, depth: target };
      reviewStatus.textContent = kind === 'first' ? 'Loading requests…' : 'Checking which requests are current…';
    }
    const token = readToken;
    setRefresh(true, true);
    const fresh = () => token === readToken && authorized(access, groupId) && mode === current && select.value === groupId;
    try {
      const [interests, { organizationClientDb }] = await Promise.all([
        import('../lib/firebase/organization-interest'),
        import('../lib/firebase/organization'),
      ]);
      const db = organizationClientDb();
      const items: InterestWithId[] = [];
      let next: InterestCursor | null = from;
      do {
        if (!fresh()) return;
        const page =
          current === 'administrator'
            ? await interests.listGroupInterests(db, groupId, next)
            : await interests.listCoordinatorInterests(db, groupId, next);
        items.push(...page.items);
        next = page.nextCursor;
      } while (next && items.length < target);
      let built: HTMLTableRowElement[];
      if (current === 'administrator') {
        const { getManagedUser } = await import('../lib/firebase/users');
        const accounts = await Promise.all(items.map((row) => getManagedUser(row.uid).catch(() => null)));
        built = items.map((interest, index) => adminRow(interest, accounts[index] ?? null));
      } else {
        built = items.map((interest) => coordinatorRow(interest, groupId));
      }
      await interestTestPause('admin-review');
      if (!fresh()) return;
      inFlight = null;
      loadedGroup = groupId;
      cursor = next;
      if (kind === 'more') {
        loadedCount += items.length;
        rows.append(...built);
      } else {
        loadedCount = items.length;
        rows.replaceChildren(...built);
      }
      table.hidden = loadedCount === 0;
      setMore(Boolean(next));
      setRefresh(true);
      const empty =
        current === 'administrator'
          ? 'No expressions of interest for this group.'
          : 'No shared expressions of interest for this group right now.';
      reviewStatus.textContent =
        loadedCount === 0
          ? empty
          : `${loadedCount} request${loadedCount === 1 ? '' : 's'} shown${next ? '. More are available.' : '.'}`;
    } catch (error) {
      if (!fresh()) return;
      inFlight = null;
      if (kind === 'more') {
        setMore(Boolean(cursor) && loadedGroup === groupId);
        setRefresh(true);
        reviewStatus.textContent = humanizeError(error);
      } else {
        // Fail closed: nothing unconfirmed is shown. Refresh retries at the same depth.
        clearRows();
        owed = { groupId, depth: target };
        setRefresh(true);
        reviewStatus.textContent = `${humanizeError(error)} Use Refresh to try again.`;
      }
    }
  };

  select.addEventListener('change', () => {
    owed = null;
    if (!select.value) {
      clearRows();
      return;
    }
    void readRows(select.value, 'first');
  });

  more?.addEventListener('click', () => {
    if (inFlight || !loadedGroup || loadedGroup !== select.value || !cursor) return;
    void readRows(loadedGroup, 'more');
  });

  refresh?.addEventListener('click', () => {
    if (inFlight || !select.value) return;
    const depth =
      owed?.groupId === select.value ? owed.depth : loadedGroup === select.value ? Math.max(1, loadedCount) : null;
    if (depth === null) void readRows(select.value, 'first');
    else void readRows(select.value, 'reconcile', depth);
  });

  // A different signed-in account purges the table at once, before the access check settles.
  subscribeToAuthSession((session) => {
    if (snapshot && session.user?.uid !== snapshot.uid) clearAll();
  });

  subscribeOrganizationPage((state: OrganizationRuntimeState | null, meta) => {
    if (meta?.pending) {
      review.hidden = true;
      if (unavailable) unavailable.hidden = true;
      // Rows read before this check are no longer confirmed: remove them, and owe a read of the same
      // group at the same depth, run only if access settles unchanged.
      if (inFlight || loadedGroup) {
        const groupId = inFlight?.groupId ?? loadedGroup!;
        owed = { groupId, depth: Math.max(1, inFlight?.depth ?? 0, loadedCount) };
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
    if (!state.persistenceAvailable) {
      clearAll();
      setOrganizationStatus(status, 'Organization records are not enabled in this build.', 'warning');
      return;
    }
    const next = snapshotAccess(state);
    const nextMode = modeFor(next);
    if (!nextMode) {
      clearAll();
      const coordinator = state.role !== 'administrator' && coordinatorReviewGroupIds(state.grants, Date.now()).length > 0;
      if (coordinator) {
        showUnavailable('Organization operations are switched off, so coordinator access to expressions of interest is paused.');
        setOrganizationStatus(status, 'Interest review is unavailable.', 'warning');
      } else {
        if (denied) denied.hidden = false;
        setOrganizationStatus(status, 'This account does not have interest review access.', 'warning');
      }
      return;
    }
    const sameAccess = Boolean(meta?.sameAccess) && snapshot !== null && snapshot.uid === state.uid && mode === nextMode;
    if (!sameAccess) clearAll();
    snapshot = next;
    mode = nextMode;
    if (denied) denied.hidden = true;
    if (unavailable) unavailable.hidden = true;
    for (const link of adminLinks) link.hidden = nextMode !== 'administrator';
    if (intro) intro.textContent = intros[nextMode];
    setHeaders(nextMode);
    if (!groupsLoaded) void fillGroups(next);
    // Reconcile before the review is shown, so it never shows rows this check has not confirmed.
    if (owed && owed.groupId === select.value && !inFlight) {
      void readRows(owed.groupId, 'reconcile', owed.depth);
    } else if (sameAccess && loadedGroup && loadedGroup === select.value && !inFlight) {
      void readRows(loadedGroup, 'reconcile', loadedCount);
    }
    review.hidden = false;
    setOrganizationStatus(status, 'Interest review ready.');
  });
}
