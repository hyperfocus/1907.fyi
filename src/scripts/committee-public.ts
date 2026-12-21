import { organizationPersistenceAvailable } from '../lib/access';
import {
  groupProfileHref,
  interestAvailability,
  interestAvailabilityMessages,
  interestHref,
  interestModeLabels,
  publicClassificationLabels,
  publicGroupCurrent,
  publicRecognitionNote,
} from '../lib/organization/operations/interest';
import { isLocalGroupId, type OrganizationPublicGroupRecord } from '../lib/organization/operations/types';

/**
 * Public committee pages read only `organizationPublicGroups`: approved, verified group summaries and
 * recruitment. Nothing here reads private group records, evidence, audits, assignments or accounts.
 * When organization records are off in a build, every page keeps its educational content unchanged.
 */

let displays: Promise<OrganizationPublicGroupRecord[] | null> | null = null;

export function loadPublicGroups(): Promise<OrganizationPublicGroupRecord[] | null> {
  if (!organizationPersistenceAvailable()) return Promise.resolve(null);
  displays ??= (async () => {
    const { listPublicGroups, organizationClientDb } = await import('../lib/firebase/organization');
    const rows = await listPublicGroups(organizationClientDb());
    const now = new Date();
    return rows.filter((row) => publicGroupCurrent(row, now));
  })().catch(() => null);
  return displays;
}

export function groupDisplayName(display: Pick<OrganizationPublicGroupRecord, 'name'> | null, fallback: string): string {
  return display?.name || fallback;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function availabilityText(display: OrganizationPublicGroupRecord | null): { open: boolean; text: string; modes: string } {
  const result = interestAvailability(display, new Date());
  const modes = result.modes.map((mode) => interestModeLabels[mode]).join(' or ');
  return { open: result.state === 'open', text: interestAvailabilityMessages[result.state], modes };
}

/** The interest box on a standing committee profile, plus the approved local summary. */
function renderProfile(root: HTMLElement, display: OrganizationPublicGroupRecord | null): void {
  const groupId = root.dataset.groupId ?? '';
  const status = root.querySelector<HTMLElement>('[data-interest-status]');
  const action = root.querySelector<HTMLAnchorElement>('[data-interest-action]');
  const { open, text, modes } = availabilityText(display);
  if (status) status.textContent = open ? `${text} Ways to help: ${modes}.` : text;
  if (action) {
    action.hidden = !open;
    action.href = interestHref(groupId);
  }
  root.dataset.interestState = open ? 'open' : 'closed';

  const summary = document.querySelector<HTMLElement>('[data-committee-local-summary]');
  if (summary && display?.localSummary) {
    summary.replaceChildren(
      el('p', 'text-sm font-bold text-muted dark:text-mist', 'Approved local information'),
      el('p', 'mt-1', display.localSummary),
      el('p', 'mt-1 text-sm text-muted dark:text-mist', `Due for review by ${display.visibleUntil}.`),
    );
    if (display.operatingStatus === 'paused') summary.append(el('p', 'mt-1 font-bold', 'This committee is paused.'));
    summary.hidden = false;
  }
}

function localCard(display: OrganizationPublicGroupRecord): HTMLLIElement {
  const item = el('li', 'flex flex-col rounded-2xl border border-line bg-cream p-5 dark:border-line-dark dark:bg-night-2');
  item.dataset.localGroupCard = display.groupId;
  const heading = el('h3', 'font-sans text-xl text-navy-900 dark:text-fog');
  const link = el('a', 'underline decoration-copper/40 underline-offset-4 hover:decoration-copper', display.name ?? display.groupId);
  link.href = groupProfileHref(display.groupId);
  heading.append(link);
  item.append(
    heading,
    el('p', 'mt-2 text-sm font-bold text-muted dark:text-mist', publicClassificationLabels[display.classification]),
    el('p', 'mt-1 text-sm text-muted dark:text-mist', publicRecognitionNote(display.classification, display.recognition)),
  );
  if (display.localSummary) item.append(el('p', 'mt-2', display.localSummary));
  if (interestAvailability(display, new Date()).state === 'open') item.append(acceptingBadge());
  return item;
}

function acceptingBadge(): HTMLElement {
  const badge = el(
    'p',
    'mt-3 inline-flex min-h-7 w-fit items-center rounded-full border border-navy-800 px-2.5 text-xs font-bold text-navy-900 dark:border-sand dark:text-fog',
    'Accepting interest',
  );
  badge.dataset.acceptingInterest = '';
  return badge;
}

/** Badges on standing committee cards and the approved local group list. */
function renderDirectory(root: HTMLElement, rows: OrganizationPublicGroupRecord[]): void {
  const byId = new Map(rows.map((row) => [row.groupId, row]));
  root.querySelectorAll<HTMLElement>('[data-committee-card]').forEach((card) => {
    card.querySelector('[data-accepting-interest]')?.remove();
    const display = byId.get(card.dataset.committeeCard ?? '');
    if (display && interestAvailability(display, new Date()).state === 'open') card.append(acceptingBadge());
  });

  const section = document.querySelector<HTMLElement>('[data-local-groups]');
  const list = section?.querySelector<HTMLElement>('[data-local-groups-list]');
  if (!section || !list) return;
  const local = rows.filter((row) => isLocalGroupId(row.groupId));
  list.replaceChildren(...local.map(localCard));
  section.hidden = local.length === 0;
}

/** The page for one approved local committee or member-led initiative. */
function renderLocalGroup(root: HTMLElement, display: OrganizationPublicGroupRecord | null): void {
  const loading = root.querySelector<HTMLElement>('[data-local-group-loading]');
  const missing = root.querySelector<HTMLElement>('[data-local-group-missing]');
  const ready = root.querySelector<HTMLElement>('[data-local-group-ready]');
  if (loading) loading.hidden = true;
  if (!display) {
    if (missing) missing.hidden = false;
    if (ready) ready.hidden = true;
    return;
  }
  const name = display.name ?? display.groupId;
  document.title = `${name} · Committees`;
  const set = (selector: string, text: string) => {
    const node = root.querySelector<HTMLElement>(selector);
    if (node) node.textContent = text;
  };
  set('[data-local-group-name]', name);
  set('[data-local-group-kind]', publicClassificationLabels[display.classification]);
  set('[data-local-group-recognition]', publicRecognitionNote(display.classification, display.recognition));
  set('[data-local-group-summary]', display.localSummary ?? 'No local summary has been approved for this group.');
  set('[data-local-group-review]', `Approved local information. Due for review by ${display.visibleUntil}.`);
  set('[data-local-group-operating]', display.operatingStatus === 'paused' ? 'This group is paused.' : '');
  const box = root.querySelector<HTMLElement>('[data-committee-interest]');
  if (box) {
    box.dataset.groupId = display.groupId;
    renderProfile(box, display);
  }
  if (missing) missing.hidden = true;
  if (ready) ready.hidden = false;
}

async function init(): Promise<void> {
  const profile = document.querySelector<HTMLElement>('[data-committee-profile-interest]');
  const directory = document.querySelector<HTMLElement>('[data-committee-directory]');
  const localPage = document.querySelector<HTMLElement>('[data-local-group-page]');
  if (!profile && !directory && !localPage) return;

  if (localPage) {
    const id = new URLSearchParams(location.search).get('id') ?? '';
    if (!organizationPersistenceAvailable() || !isLocalGroupId(id)) {
      renderLocalGroup(localPage, null);
    } else {
      const rows = await loadPublicGroups();
      renderLocalGroup(localPage, rows?.find((row) => row.groupId === id) ?? null);
    }
  }

  if (!profile && !directory) return;
  const rows = await loadPublicGroups();
  if (profile) {
    const groupId = profile.dataset.groupId ?? '';
    renderProfile(profile, rows?.find((row) => row.groupId === groupId) ?? null);
  }
  if (directory && rows) renderDirectory(directory, rows);
}

void init();
