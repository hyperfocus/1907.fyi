import type { FilterOp, QuerySpec, StoredDoc } from './db.js';
import { compareInstants, toInstant, type Instant } from './time.js';

/** Shared by the in-memory test store and the dry-run overlay. Mirrors the subset of Firestore query semantics we use. */
export function inCollection(path: string, spec: Pick<QuerySpec, 'collection' | 'group'>): boolean {
  const parts = path.split('/').filter(Boolean);
  if (parts.length < 2 || parts.length % 2 !== 0) return false;
  const collectionId = parts[parts.length - 2] ?? '';
  if (spec.group) return collectionId === spec.collection;
  return parts.slice(0, -1).join('/') === spec.collection;
}

/**
 * Firestore never treats a string as a timestamp, so only Date and Timestamp objects compare as instants.
 * Comparison keeps nanoseconds so tests see the same page boundaries production does.
 */
function instant(value: unknown): Instant | null {
  if (!value || typeof value !== 'object') return null;
  return toInstant(value);
}

function compareValues(left: unknown, right: unknown): number {
  const leftTime = instant(left);
  const rightTime = instant(right);
  if (leftTime != null && rightTime != null) return compareInstants(leftTime, rightTime);
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  const a = String(left ?? '');
  const b = String(right ?? '');
  return a < b ? -1 : a > b ? 1 : 0;
}

function matchesFilter(value: unknown, op: FilterOp, expected: unknown): boolean {
  if (op === '==') {
    const left = instant(value);
    const right = instant(expected);
    if (left != null && right != null) return compareInstants(left, right) === 0;
    return value === expected;
  }
  const cmp = compareValues(value, expected);
  if (op === '<') return cmp < 0;
  if (op === '<=') return cmp <= 0;
  if (op === '>') return cmp > 0;
  return cmp >= 0;
}

function sortDirection(direction: 'asc' | 'desc' | undefined): number {
  return direction === 'desc' ? -1 : 1;
}

/** Collection-group document order is the full path. A single collection orders by id. */
function nameValue(row: StoredDoc, group: boolean): string {
  return group ? row.path : row.id;
}

function fieldValue(row: StoredDoc, field: string, group: boolean): unknown {
  if (field === '__name__') return nameValue(row, group);
  return row.data[field];
}

function orderFields(spec: QuerySpec): Array<{ field: string; direction: number }> {
  const fields: Array<{ field: string; direction: number }> = [];
  if (spec.orderBy) fields.push({ field: spec.orderBy.field, direction: sortDirection(spec.orderBy.direction) });
  if (spec.orderBySecondary) {
    fields.push({ field: spec.orderBySecondary.field, direction: sortDirection(spec.orderBySecondary.direction) });
  }
  return fields;
}

function isAfterCursor(row: StoredDoc, spec: QuerySpec, fields: Array<{ field: string; direction: number }>): boolean {
  if (spec.startAfter === undefined || spec.startAfter === null || fields.length === 0) return true;
  const cursor = Array.isArray(spec.startAfter) ? spec.startAfter : [spec.startAfter];
  const group = spec.group === true;
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (!field) continue;
    // A shorter cursor than the ordering skips every row equal on the given prefix, as Firestore does.
    if (index >= cursor.length) return false;
    const cmp = compareValues(fieldValue(row, field.field, group), cursor[index]) * field.direction;
    if (cmp > 0) return true;
    if (cmp < 0) return false;
  }
  return false;
}

/** Filter, order, apply the cursor, and limit rows that are already known to belong to the queried collection. */
export function applyQuery(rows: StoredDoc[], spec: QuerySpec): StoredDoc[] {
  let result = rows;
  for (const filter of spec.filters ?? []) {
    result = result.filter((row) => matchesFilter(row.data[filter.field], filter.op, filter.value));
  }

  const fields = orderFields(spec);
  if (fields.length > 0) {
    const group = spec.group === true;
    result = [...result].sort((a, b) => {
      for (const field of fields) {
        const cmp = compareValues(fieldValue(a, field.field, group), fieldValue(b, field.field, group)) * field.direction;
        if (cmp !== 0) return cmp;
      }
      return 0;
    });
    result = result.filter((row) => isAfterCursor(row, spec, fields));
  }

  if (spec.limit != null) result = result.slice(0, spec.limit);
  return result;
}
