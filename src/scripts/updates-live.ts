import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { mergePublicAnnouncementPage } from '../lib/announcements/paging';
import type { AnnouncementDoc } from '../lib/announcements/types';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { announcementCategories, type AnnouncementCategory } from '../lib/schemas';
import { humanizeError } from '../lib/ui/errors';
import { buildAnnouncementCard, h } from './announcement-ui';

type Section = {
  category: AnnouncementCategory;
  list: HTMLElement;
  loadMore: HTMLButtonElement | null;
  staticEmpty: HTMLElement | null;
  items: AnnouncementDoc[];
  cursor: QueryDocumentSnapshot<DocumentData> | null;
};

/**
 * Live Firestore announcements merge into the matching Markdown category on /updates/.
 * Each category pages independently (100 per request) and only loads more on request.
 * Markdown updates render at build time and are never replaced.
 */
export async function initUpdatesLive(root: HTMLElement) {
  const status = root.querySelector('[data-updates-live-status]');
  const setStatus = (text: string) => {
    if (status instanceof HTMLElement) {
      status.hidden = !text;
      status.textContent = text;
    }
  };

  if (!isFirebaseConfigured()) return;

  const sections: Section[] = [];
  for (const category of announcementCategories) {
    const host = root.querySelector(`[data-live-section="${category}"]`);
    if (!(host instanceof HTMLElement)) continue;
    const list = host.querySelector('[data-live-list]');
    if (!(list instanceof HTMLElement)) continue;
    const loadMore = host.querySelector('[data-live-load-more]');
    const staticEmpty = host.querySelector('[data-static-empty]');
    sections.push({
      category,
      list,
      loadMore: loadMore instanceof HTMLButtonElement ? loadMore : null,
      staticEmpty: staticEmpty instanceof HTMLElement ? staticEmpty : null,
      items: [],
      cursor: null,
    });
  }
  if (sections.length === 0) return;

  const { announcementDetailHref, listPublicAnnouncementsByCategoryPage } = await import(
    '../lib/firebase/announcements'
  );

  const paint = (section: Section) => {
    section.list.replaceChildren();
    for (const item of section.items) {
      const li = h('li');
      li.appendChild(buildAnnouncementCard(item, announcementDetailHref(item.id)));
      section.list.appendChild(li);
    }
    section.list.hidden = section.items.length === 0;
    if (section.staticEmpty) section.staticEmpty.hidden = section.items.length > 0;
    if (section.loadMore) {
      section.loadMore.hidden = !section.cursor;
      section.loadMore.disabled = false;
      section.loadMore.textContent = 'Load more announcements';
    }
  };

  const load = async (section: Section, append: boolean) => {
    const page = await listPublicAnnouncementsByCategoryPage(section.category, undefined, append ? section.cursor : null);
    section.items = mergePublicAnnouncementPage(append ? section.items : [], page.items);
    section.cursor = page.nextCursor;
    paint(section);
  };

  setStatus('Loading live announcements…');
  const results = await Promise.allSettled(sections.map((section) => load(section, false)));
  const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failed) {
    setStatus(`Some live announcements could not load (${humanizeError(failed.reason)}). Source-controlled updates are shown below.`);
  } else {
    setStatus('');
  }

  for (const section of sections) {
    section.loadMore?.addEventListener('click', () => {
      const button = section.loadMore!;
      button.disabled = true;
      button.textContent = 'Loading…';
      void load(section, true).catch((error: unknown) => {
        setStatus(`Could not load more announcements (${humanizeError(error)}).`);
        button.disabled = false;
        button.textContent = 'Load more announcements';
      });
    });
  }
}

const root = document.querySelector('[data-updates-live]');
if (root instanceof HTMLElement) {
  void initUpdatesLive(root);
}
