/**
 * Governing sources for the organization and committee guides, and the printed pages each cited
 * General Laws section occupies. Page ranges were checked against the official PDFs; see
 * docs/ORGANIZATION.md ("Source review"). Schema validation rejects a citation outside these ranges,
 * so a typo cannot reach a published page.
 */

export const citationSourceIds = ['general-laws-2025', 'handbook-2023'] as const;
export type CitationSourceId = (typeof citationSourceIds)[number];

export interface CitationSource {
  title: string;
  shortTitle: string;
  publisher: string;
  url: string;
  edition: string;
  /** How the source ranks when two documents differ. */
  role: string;
}

export const citationSources: Record<CitationSourceId, CitationSource> = {
  'general-laws-2025': {
    title: 'The General Laws, effective August 1, 2025',
    shortTitle: 'General Laws',
    publisher: 'Moose International',
    url: 'https://www.mooseintl.org/wp-content/uploads/2025/07/Aug-2025-General-Laws.pdf',
    edition: 'Effective August 1, 2025',
    role: 'Governing law. Controls where other guidance differs.',
  },
  // The id keeps "2023" from the publisher's filename; the document itself is the 2021 edition.
  'handbook-2023': {
    title: 'Officers’ & Committeemen’s Handbook (2021 copyright; official 2023 filename)',
    shortTitle: 'Handbook',
    publisher: 'Moose International',
    url: 'https://www.mooseintl.org/wp-content/uploads/2021/06/2023-Officer-Committeemen-Handbook.pdf',
    edition: '2021 copyright, revised through May 2021, “Committees and Activities”',
    role: 'Operational guidance. Yields to the General Laws.',
  },
};

/** Printed page range of each cited General Laws section (August 2025 edition). */
export const generalLawsSectionPages: Record<string, readonly [number, number]> = {
  '28.3': [47, 47],
  '28.4': [47, 47],
  '33.1': [51, 52],
  '34.1': [57, 58],
  '34.2': [58, 58],
  '34.3': [58, 58],
  '35.1': [58, 58],
  '35.2': [58, 58],
  '35.4': [59, 59],
  '35.5': [59, 59],
  '35.7': [60, 60],
  '36.1': [63, 63],
  '36.3': [64, 64],
  '36.10': [66, 67],
  '37.1': [67, 67],
  '38.1': [68, 68],
  '39.1': [68, 69],
  '39.2': [69, 69],
  '40.1': [69, 69],
  '40.2': [69, 69],
  '40.3': [70, 70],
  '41.1': [70, 70],
  '41.2': [70, 70],
  '41.3': [70, 70],
  '41.4': [70, 70],
  '41.5': [70, 70],
  '42.1': [71, 71],
  '42.2': [71, 72],
  '43.3': [75, 75],
  '46.11': [83, 83],
  '46.12': [83, 84],
};

/** Printed pages of the handbook's "Committees and Activities" chapter used here. */
export const handbookPageRange = [25, 39] as const;

export interface Citation {
  source: CitationSourceId;
  /** General Laws section such as "35.7". Omitted for handbook pages. */
  section?: string;
  /** Printed page or range, for example "60" or "68–69". */
  pages: string;
}

export function parsePages(pages: string): [number, number] | null {
  const match = /^(\d+)(?:–(\d+))?$/.exec(pages);
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  return end >= start ? [start, end] : null;
}

/** Returns a problem description, or null when the citation matches the verified page map. */
export function citationProblem(citation: Citation): string | null {
  const pages = parsePages(citation.pages);
  if (!pages) return `Pages "${citation.pages}" must be a number or an en-dash range such as 68–69.`;
  if (citation.source === 'general-laws-2025') {
    if (!citation.section) return 'A General Laws citation needs a section.';
    const verified = generalLawsSectionPages[citation.section];
    if (!verified) return `§${citation.section} is not in the verified page map (src/lib/organization/sources.ts).`;
    if (pages[0] < verified[0] || pages[1] > verified[1]) {
      return `§${citation.section} is on printed pages ${formatRange(verified)}, not ${citation.pages}.`;
    }
    return null;
  }
  if (citation.section) return 'Handbook citations use pages, not sections.';
  if (pages[0] < handbookPageRange[0] || pages[1] > handbookPageRange[1]) {
    return `Handbook pages must fall within ${formatRange(handbookPageRange)}.`;
  }
  return null;
}

function formatRange([start, end]: readonly [number, number]): string {
  return start === end ? String(start) : `${start}–${end}`;
}

/** "General Laws §35.7, p. 60" or "Handbook pp. 29–30". */
export function formatCitation(citation: Citation): string {
  const source = citationSources[citation.source].shortTitle;
  const pageLabel = citation.pages.includes('–') ? 'pp.' : 'p.';
  const section = citation.section ? ` §${citation.section},` : '';
  return `${source}${section} ${pageLabel} ${citation.pages}`;
}
