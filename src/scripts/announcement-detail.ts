import type { AnnouncementDoc } from '../lib/announcements/types';
import { safeLinkHref } from '../lib/announcements/render';
import {
  announcementVisibility,
  announcementVisibilityLabels,
  formatAnnouncementInstant,
  isNeverExpires,
  isPubliclyVisible,
  originLabel,
} from '../lib/announcements/visibility';
import { FIREBASE_USE_EMULATORS, isFirebaseConfigured } from '../lib/firebase/config';
import { categoryLabel, renderAnnouncementBody } from './announcement-ui';
import { resolveSponsor } from './volunteer-sponsor';

function setHidden(node: Element | null, hidden: boolean) {
  if (node instanceof HTMLElement) node.hidden = hidden;
}

function setText(root: ParentNode, selector: string, text: string) {
  const node = root.querySelector(selector);
  if (node) node.textContent = text;
}

async function readAnnouncement(id: string): Promise<AnnouncementDoc | null> {
  if (FIREBASE_USE_EMULATORS) {
    const hook = window.__1907TestAuth?.getAnnouncement;
    if (hook) return hook(id);
  }
  const { getAnnouncement } = await import('../lib/firebase/announcements');
  return getAnnouncement(id);
}

export async function initAnnouncementDetail(root: HTMLElement) {
  const loading = root.querySelector('[data-ann-loading]');
  const missing = root.querySelector('[data-ann-missing]');
  const ready = root.querySelector('[data-ann-ready]');
  const id = new URLSearchParams(location.search).get('id');

  const showMissing = (reason?: string) => {
    setHidden(loading, true);
    setHidden(ready, true);
    setHidden(missing, false);
    if (reason) setText(root, '[data-ann-missing-reason]', reason);
  };

  if (!id) {
    showMissing('No announcement was specified. Choose one from the Announcements page.');
    return;
  }
  if (!isFirebaseConfigured()) {
    showMissing('Live announcements load when Firebase is configured for this build.');
    return;
  }

  let item: AnnouncementDoc | null;
  try {
    item = await readAnnouncement(id);
  } catch {
    // Rules deny reads of drafts, scheduled, expired, and archived rows to the public.
    showMissing();
    return;
  }
  if (!item) {
    showMissing();
    return;
  }

  document.title = `${item.title} · Announcements`;
  setText(root, '[data-ann-meta]', `${originLabel(item.origin)} · ${categoryLabel(item.category)}${item.pinned ? ' · Pinned' : ''}`);
  setText(root, '[data-ann-title]', item.title);
  setText(root, '[data-ann-summary]', item.summary);

  const saveHost = root.querySelector('[data-ann-save]');
  const saveButton = saveHost?.querySelector<HTMLButtonElement>('[data-save-control]');
  if (saveHost instanceof HTMLElement && saveButton) {
    saveButton.dataset.saveSource = item.id;
    saveHost.hidden = false;
    document.dispatchEvent(new CustomEvent('1907:saved-controls-refresh'));
  }
  setText(root, '[data-ann-posted]', formatAnnouncementInstant(item.publishAt));
  setText(
    root,
    '[data-ann-expires]',
    isNeverExpires(item.expiresAt) ? 'No expiration' : formatAnnouncementInstant(item.expiresAt),
  );

  const body = root.querySelector('[data-ann-body]');
  if (body instanceof HTMLElement) renderAnnouncementBody(body, item.body);

  void resolveSponsor(item.groupId).then((group) => {
    const link = root.querySelector('[data-ann-group-link]');
    if (!group || !(link instanceof HTMLAnchorElement)) return;
    link.href = group.href;
    link.textContent = group.name;
    setHidden(root.querySelector('[data-ann-group-row]'), false);
  });

  const sourceHref = item.sourceUrl ? safeLinkHref(item.sourceUrl) : null;
  setHidden(root.querySelector('[data-ann-source-row]'), !sourceHref);
  const sourceLink = root.querySelector('[data-ann-source-link]');
  if (sourceHref && sourceLink instanceof HTMLAnchorElement) {
    sourceLink.href = sourceHref;
    sourceLink.textContent = sourceHref;
    sourceLink.rel = 'noopener noreferrer';
  }

  setText(
    root,
    '[data-ann-verification]',
    item.verificationStatus === 'verified' && item.verifiedDate
      ? `Verified ${item.verifiedDate}.${item.origin === 'lodge-official' ? ' Labeled an official lodge announcement because it is tied to the source above.' : ' This is an independent update, not an official lodge announcement.'}`
      : `Verification: ${item.verificationStatus}.`,
  );

  // Only announcement managers can read rows that are not live; tell them the public cannot.
  const notPublic = root.querySelector('[data-ann-not-public]');
  if (!isPubliclyVisible(item)) {
    const state = announcementVisibilityLabels[announcementVisibility(item)];
    setHidden(notPublic, false);
    if (notPublic) {
      notPublic.textContent = `Not public (${state}). You can see this because you manage announcements; visitors cannot.`;
    }
  } else {
    setHidden(notPublic, true);
  }

  setHidden(loading, true);
  setHidden(missing, true);
  setHidden(ready, false);
}

const root = document.querySelector('[data-announcement-detail]');
if (root instanceof HTMLElement) {
  void initAnnouncementDetail(root);
}
