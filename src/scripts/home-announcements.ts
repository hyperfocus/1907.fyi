import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { mergePublicAnnouncementPage } from '../lib/announcements/paging';
import type { AnnouncementDoc } from '../lib/announcements/types';
import { isFirebaseConfigured } from '../lib/firebase/config';
import { humanizeError } from '../lib/ui/errors';
import { buildAnnouncementCard, h } from './announcement-ui';

/** Pinned live announcements below the homepage guides. Hidden when there are none. */
export async function initHomeAnnouncements(root: HTMLElement) {
  if (!isFirebaseConfigured()) return;
  const list = root.querySelector('[data-home-pinned-list]');
  const loadMore = root.querySelector('[data-home-pinned-load-more]');
  const status = root.querySelector('[data-home-pinned-status]');
  if (!(list instanceof HTMLElement)) return;

  const { announcementDetailHref, listPinnedPublicAnnouncementsPage } = await import('../lib/firebase/announcements');

  let items: AnnouncementDoc[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  const paint = () => {
    list.replaceChildren();
    for (const item of items) {
      const li = h('li');
      li.appendChild(buildAnnouncementCard(item, announcementDetailHref(item.id)));
      list.appendChild(li);
    }
    root.hidden = items.length === 0;
    if (loadMore instanceof HTMLButtonElement) {
      loadMore.hidden = !cursor;
      loadMore.disabled = false;
      loadMore.textContent = 'Load more pinned announcements';
    }
  };

  const load = async (append: boolean) => {
    const page = await listPinnedPublicAnnouncementsPage(undefined, append ? cursor : null);
    items = mergePublicAnnouncementPage(append ? items : [], page.items);
    cursor = page.nextCursor;
    paint();
  };

  root.setAttribute('aria-busy', 'true');
  try {
    await load(false);
  } catch {
    // The homepage stays usable; pinned notices are also listed on /updates/.
    root.hidden = true;
    return;
  } finally {
    root.setAttribute('aria-busy', 'false');
  }

  if (loadMore instanceof HTMLButtonElement) {
    loadMore.addEventListener('click', () => {
      loadMore.disabled = true;
      loadMore.textContent = 'Loading…';
      void load(true).catch((error: unknown) => {
        if (status instanceof HTMLElement) {
          status.hidden = false;
          status.textContent = `Could not load more pinned announcements (${humanizeError(error)}).`;
        }
        loadMore.disabled = false;
        loadMore.textContent = 'Load more pinned announcements';
      });
    });
  }
}

const root = document.querySelector('[data-home-announcements]');
if (root instanceof HTMLElement) {
  void initHomeAnnouncements(root);
}
