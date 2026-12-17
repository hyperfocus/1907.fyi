import type { DocData, DocTransaction, NotificationDb, QuerySpec, StoredDoc } from './db.js';
import { applyQuery, inCollection } from './query-eval.js';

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

function queryDocs(docs: Map<string, DocData>, spec: QuerySpec): StoredDoc[] {
  const rows = [...docs.entries()]
    .filter(([path]) => inCollection(path, spec))
    .map(([path, data]) => ({ path, id: path.split('/').pop() ?? path, data: clone(data) }));
  return applyQuery(rows, spec);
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
