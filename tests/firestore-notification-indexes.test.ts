import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

type IndexField = { fieldPath: string; order?: string; arrayConfig?: string };
type CompositeIndex = {
  collectionGroup: string;
  queryScope: string;
  fields: IndexField[];
};
type FieldOverride = {
  collectionGroup: string;
  fieldPath: string;
  indexes: Array<{ order?: string; arrayConfig?: string; queryScope: string }>;
};

function loadIndexFile(): { indexes: CompositeIndex[]; fieldOverrides: FieldOverride[] } {
  const raw = JSON.parse(readFileSync(resolve(process.cwd(), 'firestore.indexes.json'), 'utf8')) as {
    indexes: CompositeIndex[];
    fieldOverrides?: FieldOverride[];
  };
  return { indexes: raw.indexes, fieldOverrides: raw.fieldOverrides ?? [] };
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

function override(overrides: FieldOverride[], collectionGroup: string, fieldPath: string): FieldOverride | undefined {
  return overrides.find((entry) => entry.collectionGroup === collectionGroup && entry.fieldPath === fieldPath);
}

function hasSingleField(
  overrides: FieldOverride[],
  collectionGroup: string,
  fieldPath: string,
  queryScope: string,
  order: string,
): boolean {
  return Boolean(
    override(overrides, collectionGroup, fieldPath)?.indexes.some(
      (index) => index.queryScope === queryScope && index.order === order,
    ),
  );
}

describe('notification processor Firestore indexes', () => {
  const { indexes, fieldOverrides } = loadIndexFile();

  it('serves the registrations high-water, fresh-row, and repair scans from collection-group single-field indexes', () => {
    // orderBy(updatedAt).orderBy(__name__) over the collection group, ascending; newest rows descending.
    expect(hasSingleField(fieldOverrides, 'registrations', 'updatedAt', 'COLLECTION_GROUP', 'ASCENDING')).toBe(true);
    expect(hasSingleField(fieldOverrides, 'registrations', 'updatedAt', 'COLLECTION_GROUP', 'DESCENDING')).toBe(true);
    // An override replaces the automatic indexes, so collection scope must stay listed.
    expect(hasSingleField(fieldOverrides, 'registrations', 'updatedAt', 'COLLECTION', 'ASCENDING')).toBe(true);
    expect(hasSingleField(fieldOverrides, 'registrations', 'updatedAt', 'COLLECTION', 'DESCENDING')).toBe(true);
  });

  it('serves the preference-change watermark and per-member registration lookup', () => {
    expect(hasSingleField(fieldOverrides, 'notificationPreferences', 'updatedAt', 'COLLECTION_GROUP', 'ASCENDING')).toBe(true);
    expect(hasSingleField(fieldOverrides, 'registrations', 'uid', 'COLLECTION_GROUP', 'ASCENDING')).toBe(true);
    expect(hasSingleField(fieldOverrides, 'registrations', 'uid', 'COLLECTION', 'ASCENDING')).toBe(true);
  });

  it('covers saved calendar high-water, fresh-row, and source fan-out queries (collection group)', () => {
    expect(
      hasIndex(indexes, 'savedItems', 'COLLECTION_GROUP', [
        ['type', 'ASCENDING'],
        ['savedAt', 'ASCENDING'],
        ['__name__', 'ASCENDING'],
      ]),
    ).toBe(true);
    expect(
      hasIndex(indexes, 'savedItems', 'COLLECTION_GROUP', [
        ['type', 'ASCENDING'],
        ['savedAt', 'DESCENDING'],
      ]),
    ).toBe(true);
    expect(
      hasIndex(indexes, 'savedItems', 'COLLECTION_GROUP', [
        ['type', 'ASCENDING'],
        ['sourceId', 'ASCENDING'],
      ]),
    ).toBe(true);
  });

  it('leaves automatic single-field updatedAt indexes on calendarEvents and volunteerOpportunities', () => {
    // The source-change watermarks order these collections by updatedAt with collection scope.
    expect(override(fieldOverrides, 'calendarEvents', 'updatedAt')).toBeUndefined();
    expect(override(fieldOverrides, 'volunteerOpportunities', 'updatedAt')).toBeUndefined();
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

  it('covers pinned announcement enqueue and dispatch lease recovery', () => {
    expect(
      hasIndex(indexes, 'announcements', 'COLLECTION', [
        ['pinned', 'ASCENDING'],
        ['publishAt', 'ASCENDING'],
        ['__name__', 'ASCENDING'],
      ]),
    ).toBe(true);
    // status == paging ordered by __name__ uses the automatic single-field index on status.
    expect(override(fieldOverrides, 'announcementDispatch', 'status')).toBeUndefined();
    expect(
      hasIndex(indexes, 'announcementDispatch', 'COLLECTION', [
        ['status', 'ASCENDING'],
        ['leaseExpiresAt', 'ASCENDING'],
      ]),
    ).toBe(true);
  });

  it('has no composite that is one field plus __name__ (Firestore rejects those as single-field indexes)', () => {
    const singleField = indexes.filter(
      (index) => index.fields.filter((field) => field.fieldPath !== '__name__').length < 2,
    );
    expect(singleField).toEqual([]);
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
