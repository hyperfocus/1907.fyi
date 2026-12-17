import { getFcmRegistrationToken, resetMessagingClient } from './messaging';
import { removeNotificationDeviceByToken } from './notification-devices';
import { operationalMutationsAllowed } from './write-env';

/**
 * Detach this browser's FCM token from the signed-in account so a later
 * account on a shared device does not inherit push delivery.
 */
export async function detachCurrentDeviceFromAccount(uid: string | null | undefined): Promise<void> {
  resetMessagingClient();
  if (!uid || !operationalMutationsAllowed()) return;
  try {
    const token = await getFcmRegistrationToken();
    if (!token) return;
    await removeNotificationDeviceByToken(uid, token);
  } catch {
    // Best-effort cleanup; sign-out must still proceed.
  }
}
