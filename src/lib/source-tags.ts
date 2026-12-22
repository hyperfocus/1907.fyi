/**
 * Paragraph source labels (for example **General Laws.**) explained by `SourceKey.astro`.
 * Only these labels are tagged, and only when they open a paragraph, so other bold text is untouched.
 */
export const sourceTagLabels = [
  'General Laws.',
  'Official guidance (Handbook).',
  'Official guidance (Administrator’s Manual).',
  'Suggested practice.',
  'Hypothetical examples.',
  'Editorial example.',
] as const;

const labels = new Set<string>(sourceTagLabels);

const entities: Record<string, string> = { amp: '&', apos: "'", quot: '"', rsquo: '’', lsquo: '‘' };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] !== '#') return entities[code.toLowerCase()] ?? match;
    const value = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(value) ? String.fromCodePoint(value) : match;
  });
}

/** Adds the `source-tag` class to a known label that opens a paragraph in rendered article HTML. */
export function tagSourceLabels(html: string): string {
  return html.replace(/<p>(\s*)<strong>([^<]+)<\/strong>/g, (match, space: string, text: string) =>
    labels.has(decode(text).trim()) ? `<p>${space}<strong class="source-tag">${text}</strong>` : match,
  );
}
