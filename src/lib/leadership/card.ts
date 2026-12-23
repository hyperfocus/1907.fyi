import { leaderBioFields, leaderBioLabels, type LeaderBio } from './model';

/** Classes shared by LeaderCard.astro and the browser renderer below, so both produce the same card. */
export const leaderCardClasses = {
  card: 'flex flex-col gap-4 rounded-2xl border border-line bg-cream p-4 sm:flex-row dark:border-line-dark dark:bg-night-2',
  portrait: 'aspect-[4/5] w-28 shrink-0 rounded-xl object-cover sm:w-32',
  name: 'font-sans text-lg font-bold text-navy-900 dark:text-fog',
  bio: 'mt-2 grid gap-2 text-base',
  term: 'font-bold',
  detail: 'm-0',
} as const;

export interface LeaderCardData extends LeaderBio {
  slot: string;
  displayName: string;
  portraitUrl: string | null;
  portraitAlt: string | null;
}

export function bioEntries(bio: LeaderBio): { field: string; label: string; text: string }[] {
  return leaderBioFields.flatMap((field) => {
    const text = bio[field];
    return text ? [{ field, label: leaderBioLabels[field], text }] : [];
  });
}

/**
 * Builds a person card with DOM APIs only (no HTML strings), so names and biography are always text.
 * The portrait appears only when there is a URL and a description; otherwise the card is name only.
 */
export function renderLeaderCard(doc: Document, data: LeaderCardData): HTMLElement {
  const card = doc.createElement('div');
  card.className = leaderCardClasses.card;
  card.dataset.leaderCard = data.slot;

  if (data.portraitUrl && data.portraitAlt) {
    const img = doc.createElement('img');
    img.className = leaderCardClasses.portrait;
    img.src = data.portraitUrl;
    img.alt = data.portraitAlt;
    img.width = 480;
    img.height = 600;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.dataset.leaderPortrait = '';
    img.addEventListener('error', () => img.remove(), { once: true });
    card.append(img);
  }

  const body = doc.createElement('div');
  const name = doc.createElement('h4');
  name.className = leaderCardClasses.name;
  name.dataset.leaderName = '';
  name.textContent = data.displayName;
  body.append(name);

  const entries = bioEntries(data);
  if (entries.length) {
    const list = doc.createElement('dl');
    list.className = leaderCardClasses.bio;
    list.dataset.leaderBio = '';
    for (const entry of entries) {
      const row = doc.createElement('div');
      row.dataset.leaderBioField = entry.field;
      const term = doc.createElement('dt');
      term.className = leaderCardClasses.term;
      term.textContent = entry.label;
      const detail = doc.createElement('dd');
      detail.className = leaderCardClasses.detail;
      detail.textContent = entry.text;
      row.append(term, detail);
      list.append(row);
    }
    body.append(list);
  }
  card.append(body);
  return card;
}
