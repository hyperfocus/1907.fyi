import type { DocData, DocTransaction, NotificationDb, QuerySpec, StoredDoc } from './db.js';
import { applyQuery, inCollection } from './query-eval.js';

/** The overlay is handed only the read half of the live store, so it cannot write live documents. */
export type ReadOnlyDb = Pick<NotificationDb, 'get' | 'query'>;

export type OverlayChange = {
  path: string;
  /** Live document when the overlay first wrote this path. */
  before: DocData | null;
  /** Simulated document at the end of the run. Null means the simulation deleted it. */
  after: DocData | null;
};

/**
 * Return simulated data to stand in for a live document the first time the overlay sees it.
 * `undefined` means no seed: the live document is used.
 */
export type SeedResolver = (path: string, live: StoredDoc | null) => Promise<DocData | null | undefined>;

export type OverlayDb = NotificationDb & {
  /** Replace a live document for the rest of the run without counting it as a change. */
  preload(path: string, data: DocData): void;
  changes(): OverlayChange[];
};

type Write =
  | { kind: 'set'; path: string; data: DocData; merge: boolean }
  | { kind: 'update'; path: string; data: DocData }
  | { kind: 'delete'; path: string };

function idOf(path: string): string {
  return path.split('/').pop() ?? path;
}

function copy(data: DocData): DocData {
  return { ...data };
}

function nextState(write: Write, current: DocData | null): DocData | null {
  if (write.kind === 'delete') return null;
  if (write.kind === 'update') {
    if (!current) throw new Error(`No document at ${write.path}`);
    return { ...current, ...write.data };
  }
  if (write.merge && current) return { ...current, ...write.data };
  return copy(write.data);
}

/**
 * Copy-on-write view used by dry runs. Reads fall through to the live store until
 * the overlay writes a path; after that the overlay copy wins. Queries widen the
 * live limit by the number of overlay paths in the collection, then merge and
 * re-evaluate, so a simulated change cannot hide a live row that should appear.
 */
export function createOverlayDb(live: ReadOnlyDb, seed?: SeedResolver): OverlayDb {
  const entries = new Map<string, DocData | null>();
  const liveSeen = new Map<string, DocData | null>();
  const before = new Map<string, DocData | null>();
  const dirty = new Set<string>();
  const seedChecked = new Set<string>();

  async function resolveSeed(path: string, row: StoredDoc | null): Promise<void> {
    if (!seed || entries.has(path) || seedChecked.has(path)) return;
    seedChecked.add(path);
    const seeded = await seed(path, row);
    if (seeded !== undefined) entries.set(path, seeded ? copy(seeded) : null);
  }

  async function read(path: string): Promise<DocData | null> {
    if (!entries.has(path)) {
      const row = await live.get(path);
      liveSeen.set(path, row ? row.data : null);
      await resolveSeed(path, row);
      if (!entries.has(path)) return row ? copy(row.data) : null;
    }
    const data = entries.get(path);
    return data ? copy(data) : null;
  }

  async function commit(path: string, data: DocData | null): Promise<void> {
    if (!before.has(path)) {
      if (!liveSeen.has(path)) liveSeen.set(path, (await live.get(path))?.data ?? null);
      before.set(path, liveSeen.get(path) ?? null);
    }
    entries.set(path, data);
    dirty.add(path);
  }

  async function apply(writes: Write[]): Promise<void> {
    const staged = new Map<string, DocData | null>();
    for (const write of writes) {
      const current = staged.has(write.path) ? (staged.get(write.path) ?? null) : await read(write.path);
      staged.set(write.path, nextState(write, current));
    }
    for (const [path, data] of staged) await commit(path, data);
  }

  function touched(spec: QuerySpec): number {
    let count = 0;
    for (const path of entries.keys()) if (inCollection(path, spec)) count += 1;
    return count;
  }

  async function query(spec: QuerySpec): Promise<StoredDoc[]> {
    let rows: StoredDoc[] = [];
    let widenedBy = -1;
    while (touched(spec) !== widenedBy) {
      widenedBy = touched(spec);
      rows = await live.query(spec.limit != null ? { ...spec, limit: spec.limit + widenedBy } : spec);
      for (const row of rows) {
        if (!liveSeen.has(row.path)) liveSeen.set(row.path, row.data);
        await resolveSeed(row.path, row);
      }
    }
    const merged = new Map<string, StoredDoc>();
    for (const row of rows) {
      if (!entries.has(row.path)) merged.set(row.path, { path: row.path, id: row.id, data: copy(row.data) });
    }
    for (const [path, data] of entries) {
      if (data && inCollection(path, spec)) merged.set(path, { path, id: idOf(path), data: copy(data) });
    }
    return applyQuery([...merged.values()], spec);
  }

  let queue: Promise<unknown> = Promise.resolve();

  return {
    async get(path) {
      const data = await read(path);
      return data ? { path, id: idOf(path), data } : null;
    },
    set: (path, data, options) => apply([{ kind: 'set', path, data, merge: options?.merge ?? false }]),
    update: (path, data) => apply([{ kind: 'update', path, data }]),
    delete: (path) => apply([{ kind: 'delete', path }]),
    query,
    runTransaction(fn) {
      const run = queue.then(async () => {
        const writes: Write[] = [];
        const tx: DocTransaction = {
          get: async (path) => {
            const data = await read(path);
            return data ? { path, id: idOf(path), data } : null;
          },
          set: (path, data, options) => void writes.push({ kind: 'set', path, data, merge: options?.merge ?? false }),
          update: (path, data) => void writes.push({ kind: 'update', path, data }),
          delete: (path) => void writes.push({ kind: 'delete', path }),
        };
        const result = await fn(tx);
        await apply(writes);
        return result;
      });
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    preload(path, data) {
      seedChecked.add(path);
      entries.set(path, copy(data));
    },
    changes() {
      return [...dirty].map((path) => ({ path, before: before.get(path) ?? null, after: entries.get(path) ?? null }));
    },
  };
}
