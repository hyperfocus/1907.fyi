import { parseAnnouncementBody, type AnnouncementInline } from '../lib/announcements/render';
import type { AnnouncementDoc } from '../lib/announcements/types';
import { formatAnnouncementInstant, originLabel } from '../lib/announcements/visibility';
import { announcementCategoryLabels } from '../lib/site';

/** Tiny DOM helper. All text goes through textContent, never innerHTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function categoryLabel(category: string): string {
  return (announcementCategoryLabels as Record<string, string>)[category] ?? category;
}

function appendInlines(parent: HTMLElement, inlines: AnnouncementInline[]) {
  for (const inline of inlines) {
    if (inline.type === 'text') parent.appendChild(document.createTextNode(inline.text));
    else if (inline.type === 'strong') parent.appendChild(h('strong', undefined, inline.text));
    else {
      const link = h('a', undefined, inline.text);
      link.href = inline.href;
      link.rel = 'noopener noreferrer';
      parent.appendChild(link);
    }
  }
}

/** Render the safe Markdown subset into `container` using DOM APIs only. */
export function renderAnnouncementBody(container: HTMLElement, body: string): void {
  container.replaceChildren();
  for (const block of parseAnnouncementBody(body)) {
    if (block.type === 'heading') {
      const node = h(`h${block.level}` as 'h2' | 'h3' | 'h4', 'mt-6 font-sans text-navy-900 dark:text-fog');
      appendInlines(node, block.inlines);
      container.appendChild(node);
    } else if (block.type === 'paragraph') {
      const node = h('p', 'mt-4 whitespace-pre-line');
      appendInlines(node, block.inlines);
      container.appendChild(node);
    } else {
      const list = h(block.ordered ? 'ol' : 'ul', `mt-4 ${block.ordered ? 'list-decimal' : 'list-disc'} pl-6`);
      for (const item of block.items) {
        const li = h('li', 'mt-1');
        appendInlines(li, item);
        list.appendChild(li);
      }
      container.appendChild(list);
    }
  }
}

/** Card used on /updates/ and the homepage. Mirrors the Markdown update cards. */
export function buildAnnouncementCard(item: AnnouncementDoc, href: string): HTMLAnchorElement {
  const card = h(
    'a',
    'block rounded-2xl border border-line bg-cream p-4 no-underline dark:border-line-dark dark:bg-night-2',
  );
  card.href = href;
  card.setAttribute('data-live-announcement', item.id);
  const kicker = [originLabel(item.origin), categoryLabel(item.category)];
  if (item.pinned) kicker.unshift('Pinned');
  card.appendChild(h('span', 'text-sm font-bold tracking-wide text-copper uppercase', kicker.join(' · ')));
  card.appendChild(h('span', 'mt-1 block font-sans text-2xl text-navy-900 dark:text-fog', item.title));
  card.appendChild(h('span', 'mt-1 block text-muted dark:text-mist', item.summary));
  card.appendChild(h('span', 'mt-2 block text-sm', `Posted ${formatAnnouncementInstant(item.publishAt)}`));
  return card;
}
