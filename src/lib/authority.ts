import type { AuthorityLevel } from './schemas';

export interface AuthorityInfo {
  label: string;
  shortLabel: string;
  description: string;
}

export const authorityInfo: Record<AuthorityLevel, AuthorityInfo> = {
  'moose-international': {
    label: 'Moose International requirement',
    shortLabel: 'General Laws',
    description:
      'A requirement taken from the current General Laws or another official Moose International document. This site links to the document instead of restating it.',
  },
  parliamentary: {
    label: 'Parliamentary procedure',
    shortLabel: 'Parliamentary',
    description:
      'A meeting procedure from the parliamentary authority the organization has adopted. Confirm that authority in the current General Laws before you rely on it.',
  },
  'new-jersey-law': {
    label: 'New Jersey law',
    shortLabel: 'New Jersey law',
    description:
      'A point drawn from New Jersey statutes or official state guidance. Whether it applies depends on the lodge’s legal form and the facts.',
  },
  'recommended-practice': {
    label: 'Recommended practice',
    shortLabel: 'Recommendation',
    description: 'A practical suggestion from the editors. It is not a rule unless an official source says so.',
  },
  'lodge-bylaws': {
    label: 'Local lodge decision',
    shortLabel: 'Local decision',
    description:
      'A point the lodge decides for itself within the General Laws, through its Board of Officers, its membership or, where a lodge has them, its bylaws.',
  },
  'site-editorial': {
    label: 'About this website',
    shortLabel: 'This website',
    description: 'Explains how 1907.fyi works. It is not a lodge rule and it is not a Moose International requirement.',
  },
};

export function authorityList(primary: AuthorityLevel, notes: { level: AuthorityLevel; summary: string }[]) {
  const seen = new Set<AuthorityLevel>([primary]);
  const items = [{ level: primary, summary: authorityInfo[primary].description }];
  for (const note of notes) {
    if (seen.has(note.level)) continue;
    seen.add(note.level);
    items.push(note);
  }
  return items;
}
