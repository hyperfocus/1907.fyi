/**
 * Minimal, safe Markdown subset for announcement bodies. Produces a plain data tree that
 * callers turn into DOM with createElement/textContent — never innerHTML.
 *
 * Supported: `#`/`##`/`###` headings, `-`/`*` bullet lists, `1.` numbered lists, blank-line
 * paragraphs, `**bold**`, and `[label](https://…)` links. Everything else stays literal text.
 */

export type AnnouncementInline =
  | { type: 'text'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'link'; text: string; href: string };

export type AnnouncementBlock =
  | { type: 'heading'; level: 2 | 3 | 4; inlines: AnnouncementInline[] }
  | { type: 'paragraph'; inlines: AnnouncementInline[] }
  | { type: 'list'; ordered: boolean; items: AnnouncementInline[][] };

export function safeLinkHref(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

const INLINE = /\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*/g;

export function parseInlines(text: string): AnnouncementInline[] {
  const out: AnnouncementInline[] = [];
  let last = 0;
  const pushText = (value: string) => {
    if (!value) return;
    const prev = out[out.length - 1];
    if (prev?.type === 'text') prev.text += value;
    else out.push({ type: 'text', text: value });
  };
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    pushText(text.slice(last, index));
    if (match[1] !== undefined && match[2] !== undefined) {
      const href = safeLinkHref(match[2]);
      if (href) out.push({ type: 'link', text: match[1], href });
      else pushText(match[0]);
    } else if (match[3] !== undefined) {
      out.push({ type: 'strong', text: match[3] });
    }
    last = index + match[0].length;
  }
  pushText(text.slice(last));
  return out;
}

const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^(#{1,3})\s+(.*)$/;

export function parseAnnouncementBody(body: string): AnnouncementBlock[] {
  const blocks: AnnouncementBlock[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', inlines: parseInlines(paragraph.join('\n')) });
    paragraph = [];
  };
  const flushList = () => {
    if (list) blocks.push({ type: 'list', ordered: list.ordered, items: list.items.map(parseInlines) });
    list = null;
  };

  for (const rawLine of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      const level = (heading[1]!.length + 1) as 2 | 3 | 4;
      blocks.push({ type: 'heading', level, inlines: parseInlines(heading[2]!.trim()) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      flushParagraph();
      const ordered = Boolean(numbered);
      if (list && list.ordered !== ordered) flushList();
      if (!list) list = { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!.trim());
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushParagraph();
  flushList();
  return blocks;
}
