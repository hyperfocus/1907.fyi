import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  type DocumentData,
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import {
  isSavedItemType,
  isValidOccurrenceId,
  isValidSavedSourceId,
  savedItemDocumentId,
  SAVED_ITEM_PAGE_SIZE,
  type SavedItemDoc,
  type SavedItemRecord,
  type SavedItemType,
} from '../saved/types';
import { assertOperationalMutationsAllowed } from './write-env';
import { getFirestoreDb } from './client';

export type SavedItemsPage = {
  items: SavedItemDoc[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
};

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function savedCollection(uid: string) {
  return collection(db(), 'users', uid, 'savedItems');
}

function asDoc(id: string, data: SavedItemRecord): SavedItemDoc {
  return { id, ...data };
}

function parseSaved(id: string, data: Record<string, unknown>): SavedItemDoc | null {
  if (!isSavedItemType(data.type) || !isValidSavedSourceId(data.sourceId)) return null;
  const occurrenceId =
    data.occurrenceId == null || data.occurrenceId === ''
      ? null
      : isValidOccurrenceId(data.occurrenceId)
        ? data.occurrenceId
        : null;
  if (data.occurrenceId != null && data.occurrenceId !== '' && !occurrenceId) return null;
  return asDoc(id, {
    type: data.type,
    sourceId: data.sourceId,
    savedAt: data.savedAt ?? null,
    occurrenceId,
  });
}

export async function listSavedItemsPage(
  uid: string,
  pageSize = SAVED_ITEM_PAGE_SIZE,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<SavedItemsPage> {
  const constraints: QueryConstraint[] = [orderBy('savedAt', 'desc'), limit(pageSize)];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(savedCollection(uid), ...constraints));
  return {
    items: snap.docs
      .map((row) => parseSaved(row.id, row.data() as Record<string, unknown>))
      .filter((row): row is SavedItemDoc => Boolean(row)),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

export async function getSavedItem(uid: string, itemId: string): Promise<SavedItemDoc | null> {
  const snap = await getDoc(doc(db(), 'users', uid, 'savedItems', itemId));
  if (!snap.exists()) return null;
  return parseSaved(snap.id, snap.data() as Record<string, unknown>);
}

export async function isItemSaved(
  uid: string,
  type: SavedItemType,
  sourceId: string,
  occurrenceId?: string | null,
): Promise<boolean> {
  const id = savedItemDocumentId(type, sourceId, occurrenceId);
  const snap = await getDoc(doc(db(), 'users', uid, 'savedItems', id));
  return snap.exists();
}

export async function saveItem(input: {
  uid: string;
  type: SavedItemType;
  sourceId: string;
  occurrenceId?: string | null;
}): Promise<SavedItemDoc> {
  assertOperationalMutationsAllowed('Saved item');
  if (!isSavedItemType(input.type)) throw new Error('Unsupported saved item type.');
  if (!isValidSavedSourceId(input.sourceId)) throw new Error('Invalid saved item identifier.');
  const occurrenceId = input.occurrenceId || null;
  if (occurrenceId && !isValidOccurrenceId(occurrenceId)) {
    throw new Error('Invalid occurrence date.');
  }
  if (input.type !== 'calendar' && occurrenceId) {
    throw new Error('Only calendar bookmarks may include an occurrence date.');
  }

  const id = savedItemDocumentId(input.type, input.sourceId, occurrenceId);
  const ref = doc(db(), 'users', input.uid, 'savedItems', id);
  const existing = await getDoc(ref);
  if (existing.exists()) {
    const parsed = parseSaved(existing.id, existing.data() as Record<string, unknown>);
    if (parsed) return parsed;
  }

  const payload: SavedItemRecord = {
    type: input.type,
    sourceId: input.sourceId,
    savedAt: serverTimestamp(),
    occurrenceId,
  };
  await setDoc(ref, payload);
  return asDoc(id, { ...payload, savedAt: null });
}

export async function removeSavedItem(uid: string, itemId: string): Promise<void> {
  assertOperationalMutationsAllowed('Saved item');
  await deleteDoc(doc(db(), 'users', uid, 'savedItems', itemId));
}

export async function removeSavedItemByTarget(input: {
  uid: string;
  type: SavedItemType;
  sourceId: string;
  occurrenceId?: string | null;
}): Promise<void> {
  const id = savedItemDocumentId(input.type, input.sourceId, input.occurrenceId);
  await removeSavedItem(input.uid, id);
}
