export const savedItemTypes = ['article', 'calendar', 'volunteer', 'announcement'] as const;

export type SavedItemType = (typeof savedItemTypes)[number];

export interface SavedItemRecord {
  type: SavedItemType;
  sourceId: string;
  savedAt: unknown;
  /** Calendar occurrence date (YYYY-MM-DD) when the bookmark is occurrence-specific. */
  occurrenceId?: string | null;
}

export type SavedItemDoc = SavedItemRecord & { id: string };

export const SAVED_ITEM_PAGE_SIZE = 40;

const SOURCE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;
const OCCURRENCE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isSavedItemType(value: unknown): value is SavedItemType {
  return typeof value === 'string' && (savedItemTypes as readonly string[]).includes(value);
}

export function isValidSavedSourceId(value: unknown): value is string {
  return typeof value === 'string' && SOURCE_ID_PATTERN.test(value);
}

export function isValidOccurrenceId(value: unknown): value is string {
  return typeof value === 'string' && OCCURRENCE_PATTERN.test(value);
}

/** Deterministic document id — prevents duplicate bookmarks for the same target. */
export function savedItemDocumentId(
  type: SavedItemType,
  sourceId: string,
  occurrenceId?: string | null,
): string {
  if (!isValidSavedSourceId(sourceId)) {
    throw new Error('Invalid saved item identifier.');
  }
  if (occurrenceId) {
    if (!isValidOccurrenceId(occurrenceId)) {
      throw new Error('Invalid occurrence date.');
    }
    return `${type}_${sourceId}_${occurrenceId}`;
  }
  return `${type}_${sourceId}`;
}

export interface ArticleCatalogEntry {
  slug: string;
  title: string;
  href: string;
  section: string;
}

export interface ResolvedSavedItem {
  id: string;
  type: SavedItemType;
  sourceId: string;
  occurrenceId: string | null;
  savedAt: unknown;
  available: boolean;
  title: string;
  href: string | null;
  detail: string | null;
  unavailableReason: string | null;
}
