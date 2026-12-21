import { isFirebaseConfigured } from '../lib/firebase/config';
import {
  listPastPublicVolunteerOpportunitiesPage,
  listUpcomingPublicVolunteerOpportunitiesPage,
  opportunityDetailHref,
  type VolunteerPage,
} from '../lib/firebase/volunteer-opportunities';
import { volunteerKinds } from '../lib/schemas';
import { humanizeError } from '../lib/ui/errors';
import { mergeById } from '../lib/volunteers/paging';
import type { VolunteerOpportunityDoc } from '../lib/volunteers/types';
import { volunteerServiceScopeLabels } from '../lib/site';
import { capacityLine, h, isOpportunityOver, kindLabel, opportunityWhen, rolesList, statusLabel } from './volunteer-ui';
import { resolveSponsor } from './volunteer-sponsor';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';

function sortChronological(items: VolunteerOpportunityDoc[]): VolunteerOpportunityDoc[] {
  return [...items].sort(
    (a, b) =>
      a.startDate.localeCompare(b.startDate) ||
      (a.startTime ?? '').localeCompare(b.startTime ?? '') ||
      a.title.localeCompare(b.title),
  );
}

function buildCard(item: VolunteerOpportunityDoc): HTMLElement {
  const article = h(
    'article',
    'rounded-2xl border border-l-4 border-line bg-cream p-4 cat-volunteer dark:border-line-dark dark:bg-night-2',
  );
  article.style.borderLeftColor = 'var(--cat)';
  article.setAttribute('data-volunteer-card', '');
  article.setAttribute('data-kind', item.kind);

  const meta = h('div', 'flex flex-wrap items-center gap-x-3 gap-y-1');
  meta.appendChild(h('span', 'text-sm font-bold', kindLabel(item.kind)));
  meta.appendChild(h('span', 'text-sm font-bold', statusLabel(item.status)));
  if (item.serviceScope) meta.appendChild(h('span', 'text-sm', volunteerServiceScopeLabels[item.serviceScope]));
  article.appendChild(meta);

  const heading = h('h3', 'mt-2 font-sans text-2xl text-navy-900 dark:text-fog');
  const link = h('a', 'no-underline', item.title);
  link.href = opportunityDetailHref(item.id);
  heading.appendChild(link);
  article.appendChild(heading);

  article.appendChild(h('p', 'mt-1', opportunityWhen(item)));
  if (item.location) article.appendChild(h('p', 'mt-1 text-muted dark:text-mist', item.location));
  if (item.groupId) {
    const sponsor = h('p', 'mt-1 text-sm');
    sponsor.setAttribute('data-volunteer-sponsor', '');
    sponsor.hidden = true;
    article.appendChild(sponsor);
    void resolveSponsor(item.groupId).then((found) => {
      if (!found) return;
      const sponsorLink = h('a', undefined, found.name);
      sponsorLink.href = found.href;
      sponsor.replaceChildren(document.createTextNode('Sponsored by '), sponsorLink);
      sponsor.hidden = false;
    });
  }
  article.appendChild(h('p', 'mt-2', capacityLine(item)));
  const roles = item.status === 'open' || item.status === 'filled' ? rolesList(item, 'mt-2 grid gap-1 text-sm') : null;
  if (roles) article.appendChild(roles);
  if (item.status === 'cancelled' && item.cancellationNotice) {
    article.appendChild(h('p', 'mt-2 font-bold', item.cancellationNotice));
  }

  const details = h('p', 'mt-2 text-sm');
  const detailsLink = h('a', undefined, item.status === 'open' ? 'Details and sign-up' : 'Details');
  detailsLink.href = opportunityDetailHref(item.id);
  details.appendChild(detailsLink);
  article.appendChild(details);
  return article;
}

export async function initVolunteerBoard(root: HTMLElement) {
  const status = root.querySelector('[data-board-status]');
  const filters = root.querySelector('[data-board-filters]');
  const list = root.querySelector('[data-board-list]');
  const empty = root.querySelector('[data-board-empty]');
  const pastToggle = root.querySelector('[data-board-show-past]');
  const loadMore = root.querySelector('[data-board-load-more]');
  if (!(list instanceof HTMLElement) || !(filters instanceof HTMLElement)) return;

  const setStatus = (text: string) => {
    if (status instanceof HTMLElement) {
      status.hidden = !text;
      status.textContent = text;
    }
  };
  const setEmpty = (visible: boolean) => {
    if (empty instanceof HTMLElement) empty.hidden = !visible;
  };
  const setLoadMoreVisible = (visible: boolean) => {
    if (loadMore instanceof HTMLButtonElement) {
      loadMore.hidden = !visible;
      loadMore.disabled = false;
      loadMore.textContent = 'Load more opportunities';
    }
  };

  if (!isFirebaseConfigured()) {
    setStatus('Live opportunities load when Firebase is configured for this build. Demonstration listings below are samples.');
    setEmpty(false);
    setLoadMoreVisible(false);
    return;
  }

  let upcoming: VolunteerOpportunityDoc[] = [];
  let past: VolunteerOpportunityDoc[] = [];
  let upcomingCursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let pastCursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let upcomingHasMore = false;
  let pastHasMore = false;
  const selectedKinds = new Set<string>();

  const items = () => {
    const showPast = pastToggle instanceof HTMLInputElement && pastToggle.checked;
    return showPast ? [...upcoming, ...past] : upcoming;
  };

  const syncLoadMore = () => {
    const showPast = pastToggle instanceof HTMLInputElement && pastToggle.checked;
    setLoadMoreVisible(showPast ? upcomingHasMore || pastHasMore : upcomingHasMore);
  };

  const render = () => {
    const showPast = pastToggle instanceof HTMLInputElement && pastToggle.checked;
    const visible = sortChronological(items()).filter(
      (item) =>
        (showPast || (!isOpportunityOver(item) && item.status !== 'completed')) &&
        (selectedKinds.size === 0 || selectedKinds.has(item.kind)),
    );
    list.replaceChildren();
    for (const item of visible) {
      const li = h('li');
      li.appendChild(buildCard(item));
      list.appendChild(li);
    }
    setEmpty(visible.length === 0);
    if (visible.length === 0) {
      const none = items().length === 0;
      if (empty instanceof HTMLElement) {
        empty.textContent = none
          ? 'No live volunteer opportunities are posted right now. Check back soon, or ask at the lodge.'
          : 'No live opportunities match these filters.';
      }
    }
    syncLoadMore();
  };

  const buildFilters = () => {
    filters.replaceChildren();
    const kinds = volunteerKinds.filter((kind) => items().some((item) => item.kind === kind));
    if (kinds.length < 2) return;
    const label = h('span', 'text-sm font-bold', 'Filter by kind of help:');
    filters.appendChild(label);
    for (const kind of kinds) {
      const chip = h('button', 'btn btn-secondary text-sm', kindLabel(kind));
      chip.type = 'button';
      chip.setAttribute('aria-pressed', String(selectedKinds.has(kind)));
      chip.setAttribute('data-kind-filter', kind);
      chip.addEventListener('click', () => {
        if (selectedKinds.has(kind)) selectedKinds.delete(kind);
        else selectedKinds.add(kind);
        chip.setAttribute('aria-pressed', String(selectedKinds.has(kind)));
        render();
      });
      filters.appendChild(chip);
    }
  };

  const applyUpcomingPage = (page: VolunteerPage<VolunteerOpportunityDoc>, append: boolean) => {
    upcoming = append ? mergeById(upcoming, page.items) : page.items;
    upcomingCursor = page.nextCursor;
    upcomingHasMore = Boolean(page.nextCursor);
  };

  const applyPastPage = (page: VolunteerPage<VolunteerOpportunityDoc>, append: boolean) => {
    past = append ? mergeById(past, page.items) : page.items;
    pastCursor = page.nextCursor;
    pastHasMore = Boolean(page.nextCursor);
  };

  const loadInitial = async () => {
    const includePast = pastToggle instanceof HTMLInputElement && pastToggle.checked;
    setStatus('Loading live opportunities…');
    setLoadMoreVisible(false);
    try {
      const upcomingPage = await listUpcomingPublicVolunteerOpportunitiesPage();
      applyUpcomingPage(upcomingPage, false);
      if (includePast) {
        const pastPage = await listPastPublicVolunteerOpportunitiesPage();
        applyPastPage(pastPage, false);
      } else {
        past = [];
        pastCursor = null;
        pastHasMore = false;
      }
      const total = items().length;
      setStatus(
        total === 0
          ? ''
          : `Showing ${total} live opportunit${total === 1 ? 'y' : 'ies'} in the live list. Drafts stay private.`,
      );
      buildFilters();
      render();
    } catch (error) {
      setStatus(`Could not load live opportunities (${humanizeError(error)}).`);
      setEmpty(false);
      setLoadMoreVisible(false);
    }
  };

  const loadMorePage = async () => {
    if (!(loadMore instanceof HTMLButtonElement)) return;
    loadMore.disabled = true;
    loadMore.textContent = 'Loading…';
    try {
      const showPast = pastToggle instanceof HTMLInputElement && pastToggle.checked;
      if (upcomingHasMore) {
        const page = await listUpcomingPublicVolunteerOpportunitiesPage(undefined, upcomingCursor);
        applyUpcomingPage(page, true);
      } else if (showPast && pastHasMore) {
        const page = await listPastPublicVolunteerOpportunitiesPage(undefined, pastCursor);
        applyPastPage(page, true);
      }
      const total = items().length;
      setStatus(`Showing ${total} live opportunit${total === 1 ? 'y' : 'ies'} in the live list. Drafts stay private.`);
      buildFilters();
      render();
    } catch (error) {
      setStatus(`Could not load more opportunities (${humanizeError(error)}).`);
      syncLoadMore();
      if (loadMore instanceof HTMLButtonElement) {
        loadMore.disabled = false;
        loadMore.textContent = 'Load more opportunities';
      }
    }
  };

  pastToggle?.addEventListener('change', () => {
    void loadInitial();
  });
  loadMore?.addEventListener('click', () => {
    void loadMorePage();
  });

  await loadInitial();
}

const board = document.querySelector('[data-volunteer-board]');
if (board instanceof HTMLElement) {
  void initVolunteerBoard(board);
}
