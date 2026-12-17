import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  startAfter,
  updateDoc,
  type DocumentData,
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  where,
} from 'firebase/firestore';
import {
  NOTIFICATION_INBOX_PAGE_SIZE,
  isNotificationCategory,
  isNotificationType,
  sanitizeNotificationHref,
  type InboxNotificationDoc,
} from '../notifications/types';
import { assertOperationalMutationsAllowed } from './write-env';
import { getFirestoreDb } from './client';

export type InboxPage = {
  items: InboxNotificationDoc[];
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
};

function db(): Firestore {
  const instance = getFirestoreDb();
  if (!instance) throw new Error('Firestore is not configured in this build.');
  return instance;
}

function inboxCollection(uid: string) {
  return collection(db(), 'users', uid, 'notifications');
}

function parseInbox(id: string, data: Record<string, unknown>): InboxNotificationDoc | null {
  if (!isNotificationType(data.type) || !isNotificationCategory(data.category)) return null;
  if (typeof data.title !== 'string' || typeof data.body !== 'string') return null;
  if (typeof data.deliveryKey !== 'string' || !data.deliveryKey) return null;
  return {
    id,
    type: data.type,
    category: data.category,
    title: data.title,
    body: data.body,
    href: sanitizeNotificationHref(data.href),
    sourceType:
      data.sourceType === 'calendar' || data.sourceType === 'volunteer' || data.sourceType === 'announcement'
        ? data.sourceType
        : null,
    sourceId: typeof data.sourceId === 'string' ? data.sourceId : null,
    occurrenceId: typeof data.occurrenceId === 'string' ? data.occurrenceId : null,
    createdAt: data.createdAt ?? null,
    readAt: data.readAt ?? null,
    dismissedAt: data.dismissedAt ?? null,
    deliveryKey: data.deliveryKey,
  };
}

export async function listInboxNotificationsPage(
  uid: string,
  pageSize = NOTIFICATION_INBOX_PAGE_SIZE,
  cursor: QueryDocumentSnapshot<DocumentData> | null = null,
): Promise<InboxPage> {
  const constraints: QueryConstraint[] = [
    where('dismissedAt', '==', null),
    orderBy('createdAt', 'desc'),
    limit(pageSize),
  ];
  if (cursor) constraints.push(startAfter(cursor));
  const snap = await getDocs(query(inboxCollection(uid), ...constraints));
  return {
    items: snap.docs
      .map((row) => parseInbox(row.id, row.data() as Record<string, unknown>))
      .filter((row): row is InboxNotificationDoc => Boolean(row)),
    nextCursor: snap.docs.length === pageSize ? (snap.docs[snap.docs.length - 1] ?? null) : null,
  };
}

export async function countUnreadNotifications(uid: string, scanLimit = 100): Promise<number> {
  const snap = await getDocs(
    query(
      inboxCollection(uid),
      where('dismissedAt', '==', null),
      where('readAt', '==', null),
      orderBy('createdAt', 'desc'),
      limit(scanLimit),
    ),
  );
  return snap.size;
}

export async function markNotificationRead(uid: string, notificationId: string): Promise<void> {
  assertOperationalMutationsAllowed('Notification');
  await updateDoc(doc(db(), 'users', uid, 'notifications', notificationId), {
    readAt: serverTimestamp(),
  });
}

export async function markNotificationsRead(uid: string, notificationIds: string[]): Promise<void> {
  assertOperationalMutationsAllowed('Notification');
  await Promise.all(
    notificationIds.map((id) =>
      updateDoc(doc(db(), 'users', uid, 'notifications', id), {
        readAt: serverTimestamp(),
      }),
    ),
  );
}

export async function dismissNotification(uid: string, notificationId: string): Promise<void> {
  assertOperationalMutationsAllowed('Notification');
  await updateDoc(doc(db(), 'users', uid, 'notifications', notificationId), {
    dismissedAt: serverTimestamp(),
    readAt: serverTimestamp(),
  });
}
