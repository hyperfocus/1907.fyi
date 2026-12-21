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

/**
 * Administrator-only interest review (milestone 1A). Read-only: administrators see each request's
 * account, preference, dates and status for one group. Rules refuse these reads for everyone else,
 * including grant holders. Every access change clears the table before anything is shown again.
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
  if (!review || !select || !table || !rows || !reviewStatus) return;

  let snapshot: OrganizationAccessSnapshot | null = null;
  let loadToken = 0;

  const clearRows = () => {
    loadToken += 1;
    rows.replaceChildren();
    table.hidden = true;
    reviewStatus.textContent = '';
  };

  const clearAll = () => {
    clearRows();
    snapshot = null;
    review.hidden = true;
    if (denied) denied.hidden = true;
    select.replaceChildren(new Option('Choose a group', ''));
  };

  const fillGroups = async (access: OrganizationAccessSnapshot) => {
    const options = readStandingLabels().map((item) => new Option(`${item.name} (standing)`, item.id));
    try {
      const { listOrganizationGroups, organizationClientDb } = await import('../lib/firebase/organization');
      const page = await listOrganizationGroups(organizationClientDb());
      if (!accessSnapshotMatches(access)) return;
      for (const group of page.items) {
        if (isLocalGroupId(group.groupId)) options.push(new Option(`${group.name ?? group.groupId} (local)`, group.groupId));
      }
    } catch {
      // Standing committees still list; local groups appear once records can be read.
    }
    if (!accessSnapshotMatches(access)) return;
    const previous = select.value;
    select.replaceChildren(new Option('Choose a group', ''), ...options);
    if (options.some((option) => option.value === previous)) select.value = previous;
  };

  const loadGroup = async (groupId: string) => {
    clearRows();
    const access = snapshot;
    if (!groupId || !access) return;
    const token = loadToken;
    reviewStatus.textContent = 'Loading requests…';
    try {
      const [{ listGroupInterests }, { organizationClientDb }, { getManagedUser }] = await Promise.all([
        import('../lib/firebase/organization-interest'),
        import('../lib/firebase/organization'),
        import('../lib/firebase/users'),
      ]);
      const interests = await listGroupInterests(organizationClientDb(), groupId);
      const accounts = await Promise.all(interests.map((row) => getManagedUser(row.uid).catch(() => null)));
      if (token !== loadToken || !accessSnapshotMatches(access)) return;
      rows.replaceChildren(
        ...interests.map((interest, index) => {
          const account = accounts[index];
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
        }),
      );
      table.hidden = interests.length === 0;
      reviewStatus.textContent =
        interests.length === 0 ? 'No expressions of interest for this group.' : `${interests.length} request${interests.length === 1 ? '' : 's'}.`;
    } catch (error) {
      if (token !== loadToken) return;
      reviewStatus.textContent = humanizeError(error);
    }
  };

  select.addEventListener('change', () => void loadGroup(select.value));

  subscribeOrganizationPage((state: OrganizationRuntimeState | null, meta) => {
    if (meta?.pending) {
      review.hidden = true;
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
    const sameAccess = Boolean(meta?.sameAccess) && snapshot !== null;
    if (!sameAccess) clearAll();
    snapshot = snapshotAccess(state);
    if (denied) denied.hidden = true;
    review.hidden = false;
    setOrganizationStatus(status, 'Interest review ready.');
    if (!sameAccess) void fillGroups(snapshot);
  });
}
