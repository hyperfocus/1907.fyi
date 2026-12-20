import {
  localDirectoryRows,
  standingDirectoryRows,
  type OrganizationDirectoryRow,
} from '../lib/organization/operations/directory';
import {
  groupClassificationLabels,
  operatingStatusLabels,
  publicationStatusLabels,
  recognitionStateLabels,
  recruitmentStatusLabels,
  verificationStatusLabels,
} from '../lib/organization/operations/labels';
import { configReadableGroupIds } from '../lib/organization/operations/admin-access';
import type { OrganizationGroupRecord } from '../lib/organization/operations/types';
import type { StandingCommitteeId } from '../lib/organization/types';
import { OperationLock } from '../lib/ui/operation-lock';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import {
  accessSnapshotMatches,
  controlBannerText,
  createLatestRefreshQueue,
  groupDetailHref,
  readStandingLabels,
  setOrganizationStatus,
  snapshotAccess,
  subscribeOrganizationPage,
  type OrganizationAccessSnapshot,
  type OrganizationRuntimeState,
} from './admin-organization-shared';

type GroupDoc = OrganizationGroupRecord & { id: string };

const opLock = new OperationLock();
const refreshQueue = createLatestRefreshQueue();
let runtime: OrganizationRuntimeState | null = null;
let standingRows: OrganizationDirectoryRow[] = [];
let localRows: OrganizationDirectoryRow[] = [];
let localCursor: import('firebase/firestore').QueryDocumentSnapshot | null = null;
/** Fingerprint of the last *successful* list load — not set until refreshGroups completes. */
let lastCompletedAccessKey: string | null = null;
let loadInFlight = false;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function filters() {
  return {
    search: el<HTMLInputElement>('org-group-search').value.trim().toLowerCase(),
    classification: el<HTMLSelectElement>('org-group-filter-classification').value,
    status: el<HTMLSelectElement>('org-group-filter-status').value,
  };
}

function matches(row: OrganizationDirectoryRow): boolean {
  const { search, classification, status } = filters();
  if (classification && row.classification !== classification) return false;
  if (status === 'unconfigured' && row.hasLocalConfiguration) return false;
  if (status && status !== 'unconfigured' && row.operatingStatus !== status) return false;
  if (!search) return true;
  return (
    row.name.toLowerCase().includes(search) ||
    row.groupId.toLowerCase().includes(search) ||
    (row.localSummary ?? '').toLowerCase().includes(search)
  );
}

function renderList(): void {
  const list = el<HTMLElement>('organization-group-list');
  const note = el<HTMLElement>('org-group-list-note');
  const rows = [...standingRows, ...localRows].filter(matches);
  list.replaceChildren();

  if (!runtime) {
    note.textContent = '';
    return;
  }

  note.textContent =
    runtime.role === 'administrator'
      ? `Showing ${rows.length} group row${rows.length === 1 ? '' : 's'} from standing definitions and loaded local records. Filters apply to loaded rows only.`
      : `Showing ${rows.length} permitted group row${rows.length === 1 ? '' : 's'}. Scoped grants never reveal unrelated private groups.`;

  if (rows.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'text-muted dark:text-mist';
    empty.textContent = 'No groups match these filters.';
    list.append(empty);
    return;
  }

  for (const row of rows) {
    const button = document.createElement('a');
    button.href = groupDetailHref(row.groupId);
    button.className =
      'block rounded-xl border border-line bg-cream p-4 no-underline transition hover:border-navy-700 dark:border-line-dark dark:bg-night-2 dark:hover:border-fog';
    button.setAttribute('role', 'listitem');
    button.setAttribute('data-group-id', row.groupId);

    const title = document.createElement('p');
    title.className = 'font-bold text-navy-900 dark:text-fog';
    title.textContent = row.name;

    const meta = document.createElement('p');
    meta.className = 'mt-1 text-sm text-muted dark:text-mist';
    const bits = [
      groupClassificationLabels[row.classification as keyof typeof groupClassificationLabels] ?? row.classification,
      row.hasLocalConfiguration ? 'Local configuration on file' : 'No local configuration',
      recognitionStateLabels[row.recognition as keyof typeof recognitionStateLabels] ?? row.recognition,
      row.operatingStatus === 'unconfigured'
        ? 'Unconfigured'
        : operatingStatusLabels[row.operatingStatus as keyof typeof operatingStatusLabels] ?? row.operatingStatus,
      verificationStatusLabels[row.verificationStatus as keyof typeof verificationStatusLabels] ?? row.verificationStatus,
      publicationStatusLabels[row.publication as keyof typeof publicationStatusLabels] ?? row.publication,
      `Recruitment: ${recruitmentStatusLabels[row.recruitmentStatus as keyof typeof recruitmentStatusLabels] ?? row.recruitmentStatus}`,
    ];
    meta.textContent = bits.join(' · ');

    button.append(title, meta);
    list.append(button);
  }
}

function setListVisible(visible: boolean): void {
  el<HTMLElement>('organization-group-list').hidden = !visible;
  el<HTMLElement>('org-group-list-note').hidden = !visible;
}

function clearPrivateGroupList(): void {
  standingRows = [];
  localRows = [];
  localCursor = null;
  lastCompletedAccessKey = null;
  loadInFlight = false;
  runtime = null;
  renderList();
  setListVisible(false);
  el<HTMLButtonElement>('org-group-load-more').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
}

/** Hide loaded rows while an access check is in flight. Do not empty them or mark the load complete. */
function hidePrivateGroupList(): void {
  setListVisible(false);
  el<HTMLButtonElement>('org-group-load-more').hidden = true;
  el<HTMLElement>('organization-control-banner').hidden = true;
}

function restoreLoadedGroupList(state: OrganizationRuntimeState): void {
  runtime = state;
  setListVisible(true);
  const banner = el<HTMLElement>('organization-control-banner');
  banner.hidden = false;
  banner.textContent = controlBannerText(state);
  el<HTMLButtonElement>('org-group-load-more').hidden = !(state.role === 'administrator' && localCursor);
  renderList();
}

async function refreshGroups(access: OrganizationAccessSnapshot, appendLocal = false): Promise<void> {
  if (!runtime || !accessSnapshotMatches(access)) return;
  const {
    organizationClientDb,
    listOrganizationGroups,
    getOrganizationGroupsByIds,
  } = await import('../lib/firebase/organization');

  if (!runtime.persistenceAvailable) {
    standingRows = standingDirectoryRows(
      readStandingLabels() as { id: StandingCommitteeId; name: string }[],
      new Map(),
      runtime.role === 'administrator' ? null : new Set(configReadableGroupIds(runtime.grants, Date.now())),
    );
    localRows = [];
    localCursor = null;
    if (!accessSnapshotMatches(access)) return;
    lastCompletedAccessKey = access.accessKey;
    loadInFlight = false;
    setListVisible(true);
    renderList();
    setOrganizationStatus(el('organization-admin-status'), 'Standing definitions only — organization persistence is off in this build.');
    return;
  }

  const db = organizationClientDb();
  const allowed =
    runtime.role === 'administrator' ? null : new Set(configReadableGroupIds(runtime.grants, Date.now()));

  if (runtime.role === 'administrator') {
    const standingIds = readStandingLabels().map((item) => item.id);
    const overlays = await getOrganizationGroupsByIds(db, standingIds);
    if (!accessSnapshotMatches(access)) return;
    const overlayMap = new Map(overlays.map((row) => [row.groupId, row]));
    standingRows = standingDirectoryRows(
      readStandingLabels() as { id: StandingCommitteeId; name: string }[],
      overlayMap,
      null,
    );

    const page = await listOrganizationGroups(db, {}, appendLocal ? localCursor : null);
    if (!accessSnapshotMatches(access)) return;
    const locals = page.items.filter((item) => item.classification !== 'standing-committee') as GroupDoc[];
    const mapped = localDirectoryRows(locals, null);
    localRows = appendLocal ? [...localRows, ...mapped] : mapped;
    localCursor = page.nextCursor;
  } else {
    if (!runtime.operationsEnabled) {
      standingRows = [];
      localRows = [];
      localCursor = null;
      if (!accessSnapshotMatches(access)) return;
      lastCompletedAccessKey = access.accessKey;
      loadInFlight = false;
      setListVisible(true);
      renderList();
      setOrganizationStatus(
        el('organization-admin-status'),
        'Delegated organization reads are unavailable while operations are switched off.',
        'warning',
      );
      return;
    }
    const ids = [...(allowed ?? [])];
    if (ids.length === 0) {
      standingRows = [];
      localRows = [];
      localCursor = null;
      if (!accessSnapshotMatches(access)) return;
      lastCompletedAccessKey = access.accessKey;
      loadInFlight = false;
      setListVisible(true);
      renderList();
      setOrganizationStatus(el('organization-admin-status'), 'Loaded 0 group rows.');
      return;
    }
    const records = await getOrganizationGroupsByIds(db, ids);
    if (!accessSnapshotMatches(access)) return;
    const overlayMap = new Map(
      records.filter((row) => row.classification === 'standing-committee').map((row) => [row.groupId, row]),
    );
    standingRows = standingDirectoryRows(
      readStandingLabels() as { id: StandingCommitteeId; name: string }[],
      overlayMap,
      allowed,
    );
    localRows = localDirectoryRows(
      records.filter((row) => row.classification !== 'standing-committee'),
      allowed,
    );
    localCursor = null;
  }

  if (!accessSnapshotMatches(access)) return;
  lastCompletedAccessKey = access.accessKey;
  loadInFlight = false;
  setListVisible(true);
  el<HTMLButtonElement>('org-group-load-more').hidden = !(runtime.role === 'administrator' && localCursor);
  renderList();
  setOrganizationStatus(el('organization-admin-status'), `Loaded ${standingRows.length + localRows.length} group rows.`);
}

function bindFilters(): void {
  for (const id of ['org-group-search', 'org-group-filter-classification', 'org-group-filter-status']) {
    el(id).addEventListener('input', () => renderList());
    el(id).addEventListener('change', () => renderList());
  }
  el('org-group-refresh').addEventListener('click', () => {
    if (!runtime) return;
    const access = snapshotAccess(runtime);
    refreshQueue.schedule(async () => {
      try {
        await refreshGroups(access, false);
      } catch (error) {
        if (!accessSnapshotMatches(access)) return;
        setOrganizationStatus(el('organization-admin-status'), humanizeError(error), 'error');
        notify(humanizeError(error), 'error');
      }
    });
  });
  el('org-group-load-more').addEventListener('click', () => {
    if (!runtime) return;
    const access = snapshotAccess(runtime);
    void opLock.run(async () => {
      try {
        await refreshGroups(access, true);
      } catch (error) {
        if (!accessSnapshotMatches(access)) return;
        setOrganizationStatus(el('organization-admin-status'), humanizeError(error), 'error');
        notify(humanizeError(error), 'error');
      }
    });
  });
  el('org-group-new').addEventListener('click', () => {
    window.location.href = '/admin/organization/group/?new=1';
  });
}

export function initOrganizationGroupsPage(): void {
  if (!document.querySelector('[data-organization-surface="groups"]')) return;
  bindFilters();
  subscribeOrganizationPage((state, meta) => {
    document.querySelectorAll('[data-org-admin-only]').forEach((node) => {
      if (node instanceof HTMLElement) node.hidden = state?.role !== 'administrator';
    });
    const banner = el<HTMLElement>('organization-control-banner');

    if (meta?.pending) {
      hidePrivateGroupList();
      setOrganizationStatus(el('organization-admin-status'), 'Checking organization access…');
      return;
    }

    if (meta?.error || !state) {
      clearPrivateGroupList();
      setOrganizationStatus(
        el('organization-admin-status'),
        meta?.error || 'Waiting for administrative access…',
        meta?.error ? 'error' : 'info',
      );
      banner.hidden = true;
      return;
    }

    runtime = state;
    banner.hidden = false;
    banner.textContent = controlBannerText(state);

    // Same fingerprint already loaded successfully — restore hidden rows; do not treat an emptied list as complete.
    if (
      meta?.sameAccess &&
      state.accessKey === lastCompletedAccessKey &&
      !loadInFlight &&
      standingRows.length + localRows.length > 0
    ) {
      restoreLoadedGroupList(state);
      return;
    }

    // Need a list load: access changed, first load never completed, or rows were cleared.
    const access = snapshotAccess(state);
    if (meta?.accessChanged || state.accessKey !== lastCompletedAccessKey) {
      standingRows = [];
      localRows = [];
      renderList();
    }
    loadInFlight = true;
    refreshQueue.schedule(async () => {
      if (!accessSnapshotMatches(access)) return;
      try {
        await refreshGroups(access, false);
      } catch (loadError) {
        if (!accessSnapshotMatches(access)) return;
        clearPrivateGroupList();
        setOrganizationStatus(el('organization-admin-status'), humanizeError(loadError), 'error');
      }
    });
  });
}
