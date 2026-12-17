import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

type IndexField = { fieldPath: string; order?: string; arrayConfig?: string };
type CompositeIndex = {
  collectionGroup: string;
  queryScope: string;
  fields: IndexField[];
};

function loadIndexes(): CompositeIndex[] {
  const raw = JSON.parse(readFileSync(resolve(process.cwd(), 'firestore.indexes.json'), 'utf8')) as {
    indexes: CompositeIndex[];
  };
  return raw.indexes;
}

function hasIndex(
  indexes: CompositeIndex[],
  collectionGroup: string,
  queryScope: string,
  fields: Array<[string, string]>,
): boolean {
  return indexes.some((index) => {
    if (index.collectionGroup !== collectionGroup || index.queryScope !== queryScope) return false;
    if (index.fields.length !== fields.length) return false;
    return fields.every(([path, order], i) => {
      const field = index.fields[i];
      return field?.fieldPath === path && field.order === order;
    });
  });
}

describe('notification processor Firestore indexes', () => {
  const indexes = loadIndexes();

  it('covers registration reconcile (updatedAt ASC + __name__ ASC, collection group)', () => {
    expect(
      hasIndex(indexes, 'registrations', 'COLLECTION_GROUP', [
        ['updatedAt', 'ASCENDING'],
        ['__name__', 'ASCENDING'],
      ]),
    ).toBe(true);
  });

  it('covers saved calendar reconcile (type + savedAt ASC + __name__ ASC, collection group)', () => {
    expect(
      hasIndex(indexes, 'savedItems', 'COLLECTION_GROUP', [
        ['type', 'ASCENDING'],
        ['savedAt', 'ASCENDING'],
        ['__name__', 'ASCENDING'],
      ]),
    ).toBe(true);
  });

  it('covers due reminder work and lease recovery', () => {
    expect(
      hasIndex(indexes, 'reminderWork', 'COLLECTION', [
        ['status', 'ASCENDING'],
        ['dueAt', 'ASCENDING'],
      ]),
    ).toBe(true);
    expect(
      hasIndex(indexes, 'reminderWork', 'COLLECTION', [
        ['status', 'ASCENDING'],
        ['leaseExpiresAt', 'ASCENDING'],
      ]),
    ).toBe(true);
  });

  it('covers pinned announcement enqueue and dispatch paging / lease recovery', () => {
    expect(
      hasIndex(indexes, 'announcements', 'COLLECTION', [
        ['pinned', 'ASCENDING'],
        ['publishAt', 'ASCENDING'],
        ['__name__', 'ASCENDING'],
      ]),
    ).toBe(true);
    expect(
      hasIndex(indexes, 'announcementDispatch', 'COLLECTION', [
        ['status', 'ASCENDING'],
        ['__name__', 'ASCENDING'],
      ]),
    ).toBe(true);
    expect(
      hasIndex(indexes, 'announcementDispatch', 'COLLECTION', [
        ['status', 'ASCENDING'],
        ['leaseExpiresAt', 'ASCENDING'],
      ]),
    ).toBe(true);
  });

  it('preserves existing application indexes for member-facing savedItems DESC', () => {
    expect(
      hasIndex(indexes, 'savedItems', 'COLLECTION_GROUP', [
        ['type', 'ASCENDING'],
        ['savedAt', 'DESCENDING'],
      ]),
    ).toBe(true);
  });
});
