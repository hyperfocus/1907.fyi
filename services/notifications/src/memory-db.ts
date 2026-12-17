import type { DocData, DocTransaction, NotificationDb, QuerySpec, StoredDoc } from './db.js';
import { toDate } from './time.js';

function clone<T>(value: T): T {
  return structuredClone(value);
}

function snapshot(docs: Map<string, DocData>, path: string): StoredDoc | null {
  const data = docs.get(path);
  if (!data) return null;
  const id = path.split('/').pop() ?? path;
  return { path, id, data: clone(data) };
}

function write(docs: Map<string, DocData>, path: string, data: DocData, merge: boolean): void {
  if (merge && docs.has(path)) {
    const current = docs.get(path) ?? {};
    docs.set(path, { ...current, ...clone(data) });
    return;
  }
  docs.set(path, clone(data));
}

function inCollection(path: string, spec: QuerySpec): boolean {
  const parts = path.split('/').filter(Boolean);
  if (parts.length < 2 || parts.length % 2 !== 0) return false;
  const collectionId = parts[parts.length - 2] ?? '';
  if (spec.group) return collectionId === spec.collection;
  return parts.slice(0, -1).join('/') === spec.collection;
}

function compareValues(left: unknown, right: unknown): number {
  const leftDate = toDate(left);
  const rightDate = toDate(right);
  if (leftDate && rightDate) return leftDate.getTime() - rightDate.getTime();
  return String(left ?? '').localeCompare(String(right ?? ''));
}

function matchesFilter(value: unknown, op: '==' | '<' | '<=' | '>' | '>=', expected: unknown): boolean {
  if (op === '==') {
    const left = toDate(value);
    const right = toDate(expected);
    if (left && right) return left.getTime() === right.getTime();
    return value === expected;
  }
  const cmp = compareValues(value, expected);
  if (op === '<') return cmp < 0;
  if (op === '<=') return cmp <= 0;
  if (op === '>') return cmp > 0;
  return cmp >= 0;
}

function queryDocs(docs: Map<string, DocData>, spec: QuerySpec): StoredDoc[] {
  let rows = [...docs.entries()]
    .filter(([path]) => inCollection(path, spec))
    .map(([path, data]) => ({ path, id: path.split('/').pop() ?? path, data: clone(data) }));

  for (const filter of spec.filters ?? []) {
    rows = rows.filter((row) => matchesFilter(row.data[filter.field], filter.op, filter.value));
  }

  const orderField = spec.orderBy?.field;
  const direction = spec.orderBy?.direction === 'desc' ? -1 : 1;
  if (orderField) {
    rows.sort((a, b) => {
      const left = orderField === '__name__' ? a.id : a.data[orderField];
      const right = orderField === '__name__' ? b.id : b.data[orderField];
      return compareValues(left, right) * direction;
    });
  }

  if (spec.startAfter !== undefined && spec.startAfter !== null && orderField) {
    rows = rows.filter((row) => {
      const value = orderField === '__name__' ? row.id : row.data[orderField];
      return compareValues(value, spec.startAfter) * direction > 0;
    });
  }

  if (spec.limit != null) rows = rows.slice(0, spec.limit);
  return rows;
}

/** In-memory store for unit tests. Transactions run one at a time. */
export function createMemoryDb(initial: Record<string, DocData> = {}): NotificationDb {
  const docs = new Map<string, DocData>();
  for (const [path, data] of Object.entries(initial)) {
    docs.set(path, clone(data));
  }

  let queue: Promise<unknown> = Promise.resolve();
  function enqueue<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  const txApi = (): DocTransaction => ({
    get: async (path) => snapshot(docs, path),
    set: (path, data, options) => write(docs, path, data, options?.merge ?? false),
    update: (path, data) => {
      if (!docs.has(path)) throw new Error(`No document at ${path}`);
      write(docs, path, data, true);
    },
    delete: (path) => {
      docs.delete(path);
    },
  });

  return {
    get: (path) => enqueue(() => snapshot(docs, path)),
    set: (path, data, options) => enqueue(() => write(docs, path, data, options?.merge ?? false)),
    update: (path, data) =>
      enqueue(() => {
        if (!docs.has(path)) throw new Error(`No document at ${path}`);
        write(docs, path, data, true);
      }),
    delete: (path) => enqueue(() => void docs.delete(path)),
    query: (spec) => enqueue(() => queryDocs(docs, spec)),
    runTransaction: (fn) => enqueue(() => fn(txApi())),
  };
}
