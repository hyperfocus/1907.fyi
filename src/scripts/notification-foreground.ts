import { isFirebaseConfigured } from '../lib/firebase/config';
import {
  resetMessagingClient,
  subscribeForegroundMessages,
} from '../lib/firebase/messaging';
import {
  discardPushDeliveryAuthMemory,
  payloadMatchesPushDeliveryAuth,
  refreshPushDeliveryAuthFromDurable,
} from '../lib/firebase/push-delivery-auth';
import { subscribeToAuthSession, type AuthSession } from '../lib/firebase/session';
import { notify } from '../lib/ui/notify';

/**
 * App-wide foreground FCM handling. Runs from BaseLayout so messages are not
 * limited to the notification settings page.
 */
export function initNotificationForeground(): void {
  if (!isFirebaseConfigured()) return;

  let authGeneration = 0;
  let actorUid: string | null = null;
  let stopForeground: (() => void) | undefined;

  const clearPrivateUi = () => {
    stopForeground?.();
    stopForeground = undefined;
    resetMessagingClient();
    actorUid = null;
  };

  const apply = (session: AuthSession) => {
    authGeneration += 1;
    const expected = authGeneration;
    const uid = session.user?.uid ?? null;

    clearPrivateUi();
    // Auth transition: drop stale memory so a delayed message cannot use another
    // tab's prior enrollment. Re-read durable store; do not clear IndexedDB here.
    discardPushDeliveryAuthMemory();
    void refreshPushDeliveryAuthFromDurable();

    if (!uid) return;

    actorUid = uid;

    void (async () => {
      if (expected !== authGeneration || actorUid !== uid) return;
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;

      const unsubscribe = await subscribeForegroundMessages(async ({ title, body, href, deliveryAuth }) => {
        // Drop messages that arrive after logout or account replacement.
        if (expected !== authGeneration || actorUid !== uid) return;
        if (!actorUid) return;
        // Always re-validates against durable IndexedDB (cross-tab safe).
        if (!(await payloadMatchesPushDeliveryAuth(deliveryAuth))) return;
        if (expected !== authGeneration || actorUid !== uid) return;
        notify(body ? `${title}: ${body}` : title);
        window.dispatchEvent(
          new CustomEvent('1907:notifications-changed', {
            detail: { href, title },
          }),
        );
      });

      if (expected !== authGeneration || actorUid !== uid) {
        unsubscribe();
        return;
      }
      stopForeground = unsubscribe;
    })();
  };

  subscribeToAuthSession(apply);
}
