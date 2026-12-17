/** Merge paged Firestore rows by document id without duplicates (later pages win). */
export function mergeById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  const map = new Map(existing.map((item) => [item.id, item]));
  for (const item of incoming) map.set(item.id, item);
  return [...map.values()];
}

/**
 * When a list is cursor-paginated, tell organizers that dashboard figures cover only
 * the rows already loaded — not the full Firestore collection.
 */
export function loadedRecordsStatsNote(loadedCount: number, hasMore: boolean): string | null {
  if (!hasMore) return null;
  const noun = loadedCount === 1 ? 'opportunity' : 'opportunities';
  return `Statistics cover the ${loadedCount} loaded ${noun}. Load more to include additional records.`;
}
