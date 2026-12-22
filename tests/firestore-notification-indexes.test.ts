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

/**
 * Mirrors firebase-tools@14.12.0 `FirestoreApi.processIndexes`: strip a trailing
 * `__name__` only when its order matches the previous field (implicit default).
 * Keep an explicit DESCENDING `__name__` that differs from that default.
 */
function canonicalFields(fields: IndexField[]): IndexField[] {
  if (fields.length === 0) return fields;
  const last = fields[fields.length - 1];
  if (last?.fieldPath !== '__name__') return fields;
  const previous = fields[fields.length - 2];
  if (last.order && previous?.order && last.order === previous.order) {
    return fields.slice(0, -1);
  }
  return fields;
}

function fieldsMatch(actual: IndexField[], expected: Array<[string, string]>): boolean {
  const canonical = canonicalFields(actual);
  if (canonical.length !== expected.length) return false;
  return expected.every(([path, order], i) => {
    const field = canonical[i];
    return field?.fieldPath === path && field.order === order;
  });
}

function hasIndex(
  indexes: CompositeIndex[],
  collectionGroup: string,
  queryScope: string,
  fields: Array<[string, string]>,
): boolean {
  return indexes.some((index) => {
    if (index.collectionGroup !== collectionGroup || index.queryScope !== queryScope) return false;
    return fieldsMatch(index.fields, fields);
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

  it('serves the attendance high-water and fresh-row scans from collection-group single-field indexes', () => {
    expect(hasSingleField(fieldOverrides, 'attendance', 'updatedAt', 'COLLECTION_GROUP', 'ASCENDING')).toBe(true);
    expect(hasSingleField(fieldOverrides, 'attendance', 'updatedAt', 'COLLECTION_GROUP', 'DESCENDING')).toBe(true);
    expect(hasSingleField(fieldOverrides, 'attendance', 'updatedAt', 'COLLECTION', 'ASCENDING')).toBe(true);
    expect(hasSingleField(fieldOverrides, 'attendance', 'updatedAt', 'COLLECTION', 'DESCENDING')).toBe(true);
  });

  it('serves the preference-change watermark and per-member registration lookup', () => {
    expect(hasSingleField(fieldOverrides, 'notificationPreferences', 'updatedAt', 'COLLECTION_GROUP', 'ASCENDING')).toBe(true);
    expect(hasSingleField(fieldOverrides, 'registrations', 'uid', 'COLLECTION_GROUP', 'ASCENDING')).toBe(true);
    expect(hasSingleField(fieldOverrides, 'registrations', 'uid', 'COLLECTION', 'ASCENDING')).toBe(true);
  });

  it('covers saved calendar high-water, fresh-row, and source fan-out queries (collection group)', () => {
    // Effective coverage: type + savedAt ASC implies default document-name ASC ordering.
    expect(
      hasIndex(indexes, 'savedItems', 'COLLECTION_GROUP', [
        ['type', 'ASCENDING'],
        ['savedAt', 'ASCENDING'],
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
    // Effective coverage: pinned + publishAt ASC implies default document-name ASC ordering.
    expect(
      hasIndex(indexes, 'announcements', 'COLLECTION', [
        ['pinned', 'ASCENDING'],
        ['publishAt', 'ASCENDING'],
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

  it('uses canonical CLI index shapes (no redundant trailing ASC __name__)', () => {
    // firebase-tools@14.12.0 strips these when listing existing indexes; leaving them in the
    // file makes deploy treat them as new creates and hit HTTP 409 on repeat deploy.
    const redundant = indexes.filter((index) => {
      const last = index.fields[index.fields.length - 1];
      const previous = index.fields[index.fields.length - 2];
      return (
        last?.fieldPath === '__name__' &&
        Boolean(last.order) &&
        Boolean(previous?.order) &&
        last.order === previous.order
      );
    });
    expect(redundant).toEqual([]);
  });

  it('treats trailing ASC __name__ as deploy-equivalent to the canonical form (repeat-deploy safe)', () => {
    const withName: IndexField[] = [
      { fieldPath: 'type', order: 'ASCENDING' },
      { fieldPath: 'savedAt', order: 'ASCENDING' },
      { fieldPath: '__name__', order: 'ASCENDING' },
    ];
    const withoutName: IndexField[] = [
      { fieldPath: 'type', order: 'ASCENDING' },
      { fieldPath: 'savedAt', order: 'ASCENDING' },
    ];
    expect(canonicalFields(withName)).toEqual(withoutName);
    expect(canonicalFields(withoutName)).toEqual(withoutName);

    // Explicit DESC __name__ that differs from the prior field is meaningful and kept.
    const descName: IndexField[] = [
      { fieldPath: 'type', order: 'ASCENDING' },
      { fieldPath: 'savedAt', order: 'ASCENDING' },
      { fieldPath: '__name__', order: 'DESCENDING' },
    ];
    expect(canonicalFields(descName)).toEqual(descName);

    // File entries for the PR #15 409 indexes must already be canonical so a second
    // firebase-tools@14.12.0 deploy matches existing project indexes instead of recreating them.
    expect(
      fieldsMatch(
        indexes.find(
          (index) =>
            index.collectionGroup === 'savedItems' &&
            index.queryScope === 'COLLECTION_GROUP' &&
            index.fields[0]?.fieldPath === 'type' &&
            index.fields[1]?.fieldPath === 'savedAt' &&
            index.fields[1]?.order === 'ASCENDING',
        )?.fields ?? [],
        [
          ['type', 'ASCENDING'],
          ['savedAt', 'ASCENDING'],
        ],
      ),
    ).toBe(true);
    expect(
      fieldsMatch(
        indexes.find(
          (index) =>
            index.collectionGroup === 'announcements' &&
            index.queryScope === 'COLLECTION' &&
            index.fields.length === 2 &&
            index.fields[0]?.fieldPath === 'pinned',
        )?.fields ?? [],
        [
          ['pinned', 'ASCENDING'],
          ['publishAt', 'ASCENDING'],
        ],
      ),
    ).toBe(true);
  });
});
