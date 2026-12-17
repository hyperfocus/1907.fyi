export type DocData = Record<string, unknown>;

export type StoredDoc = {
  path: string;
  id: string;
  data: DocData;
};

export type FilterOp = '==' | '<' | '<=' | '>' | '>=';

export type QuerySpec = {
  /** Collection path (`users/{uid}/notificationDevices`) or collection id when `group` is set. */
  collection: string;
  group?: boolean;
  filters?: Array<{ field: string; op: FilterOp; value: unknown }>;
  orderBy?: { field: string; direction: 'asc' | 'desc' };
  /** Tie-break when the primary field is shared. `__name__` is the document id, or the full path for a collection group. */
  orderBySecondary?: { field: '__name__'; direction: 'asc' | 'desc' };
  limit?: number;
  /** One value per order field. An array is a tuple cursor (`startAfter(timestamp, documentId)`). */
  startAfter?: unknown | unknown[];
};

export interface DocTransaction {
  get(path: string): Promise<StoredDoc | null>;
  set(path: string, data: DocData, options?: { merge?: boolean }): void;
  update(path: string, data: DocData): void;
  delete(path: string): void;
}

export interface NotificationDb {
  get(path: string): Promise<StoredDoc | null>;
  set(path: string, data: DocData, options?: { merge?: boolean }): Promise<void>;
  update(path: string, data: DocData): Promise<void>;
  delete(path: string): Promise<void>;
  query(spec: QuerySpec): Promise<StoredDoc[]>;
  runTransaction<T>(fn: (tx: DocTransaction) => Promise<T>): Promise<T>;
}
