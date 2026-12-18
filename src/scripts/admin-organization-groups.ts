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
import type { OrganizationGroupRecord } from '../lib/organization/operations/types';
import type { StandingCommitteeId } from '../lib/organization/types';
import { OperationLock } from '../lib/ui/operation-lock';
import { humanizeError } from '../lib/ui/errors';
import { notify } from '../lib/ui/notify';
import {
  controlBannerText,
  groupDetailHref,
  readStandingLabels,
  setOrganizationStatus,
  subscribeOrganizationPage,
  type OrganizationRuntimeState,
} from './admin-organization-shared';

type GroupDoc = OrganizationGroupRecord & { id: string };

const opLock = new OperationLock();
let runtime: OrganizationRuntimeState | null = null;
let standingRows: OrganizationDirectoryRow[] = [];
let localRows: OrganizationDirectoryRow[] = [];
let localCursor: import('firebase/firestore').QueryDocumentSnapshot | null = null;
let authGeneration = 0;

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

async function refreshGroups(appendLocal = false): Promise<void> {
  if (!runtime) return;
  const generation = authGeneration;
  const {
    organizationClientDb,
    listOrganizationGroups,
    getOrganizationGroupsByIds,
  } = await import('../lib/firebase/organization');

  if (!runtime.persistenceAvailable) {
    standingRows = standingDirectoryRows(
      readStandingLabels() as { id: StandingCommitteeId; name: string }[],
      new Map(),
      runtime.role === 'administrator' ? null : new Set(runtime.grants.map((g) => g.groupId)),
    );
    localRows = [];
    localCursor = null;
    renderList();
    setOrganizationStatus(el('organization-admin-status'), 'Standing definitions only — organization persistence is off in this build.');
    return;
  }

  const db = organizationClientDb();
  const allowed =
    runtime.role === 'administrator' ? null : new Set(runtime.grants.map((grant) => grant.groupId));

  if (runtime.role === 'administrator') {
    const standingIds = readStandingLabels().map((item) => item.id);
    const overlays = await getOrganizationGroupsByIds(db, standingIds);
    if (generation !== authGeneration) return;
    const overlayMap = new Map(overlays.map((row) => [row.groupId, row]));
    standingRows = standingDirectoryRows(
      readStandingLabels() as { id: StandingCommitteeId; name: string }[],
      overlayMap,
      null,
    );

    const page = await listOrganizationGroups(db, {}, appendLocal ? localCursor : null);
    if (generation !== authGeneration) return;
    const locals = page.items.filter((item) => item.classification !== 'standing-committee') as GroupDoc[];
    const mapped = localDirectoryRows(locals, null);
    localRows = appendLocal ? [...localRows, ...mapped] : mapped;
    // Keep paging while the server page may still contain standing overlays already shown above.
    localCursor = page.nextCursor;
  } else {
    if (!runtime.operationsEnabled) {
      standingRows = [];
      localRows = [];
      localCursor = null;
      renderList();
      setOrganizationStatus(
        el('organization-admin-status'),
        'Delegated organization reads are unavailable while operations are switched off.',
        'warning',
      );
      return;
    }
    const ids = [...(allowed ?? [])];
    const records = await getOrganizationGroupsByIds(db, ids);
    if (generation !== authGeneration) return;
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
    void opLock.run(async () => {
      try {
        await refreshGroups(false);
      } catch (error) {
        setOrganizationStatus(el('organization-admin-status'), humanizeError(error), 'error');
        notify(humanizeError(error), 'error');
      }
    });
  });
  el('org-group-load-more').addEventListener('click', () => {
    void opLock.run(async () => {
      try {
        await refreshGroups(true);
      } catch (error) {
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
  let loadedUid: string | null = null;
  subscribeOrganizationPage((state, error) => {
    document.querySelectorAll('[data-org-admin-only]').forEach((node) => {
      if (node instanceof HTMLElement) node.hidden = state?.role !== 'administrator';
    });
    const banner = el<HTMLElement>('organization-control-banner');
    if (error) {
      authGeneration += 1;
      loadedUid = null;
      runtime = null;
      setOrganizationStatus(el('organization-admin-status'), error, 'error');
      banner.hidden = true;
      return;
    }
    if (!state) {
      authGeneration += 1;
      loadedUid = null;
      runtime = null;
      standingRows = [];
      localRows = [];
      renderList();
      setOrganizationStatus(el('organization-admin-status'), 'Waiting for administrative access…');
      banner.hidden = true;
      return;
    }
    // Auth can re-emit for the same account; skip a full reload when groups are already loaded.
    if (state.uid === loadedUid && runtime?.uid === state.uid) {
      runtime = state;
      banner.hidden = false;
      banner.textContent = controlBannerText(state);
      return;
    }
    const generation = ++authGeneration;
    runtime = state;
    banner.hidden = false;
    banner.textContent = controlBannerText(state);
    void opLock.run(async () => {
      if (generation !== authGeneration) return;
      try {
        await refreshGroups(false);
        if (generation !== authGeneration) return;
        loadedUid = state.uid;
      } catch (loadError) {
        if (generation !== authGeneration) return;
        setOrganizationStatus(el('organization-admin-status'), humanizeError(loadError), 'error');
      }
    });
  });
}
