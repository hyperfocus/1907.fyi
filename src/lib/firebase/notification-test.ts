import { getFirebaseAuth } from './client';

export type TestPushResponse = {
  ok: boolean;
  accepted: boolean;
  inboxWritten?: boolean;
  error?: string;
  message: string;
};

export async function currentDeviceIdFromToken(token: string): Promise<string> {
  const { fingerprintToken, deviceDocumentId } = await import('../notifications/devices');
  return deviceDocumentId(await fingerprintToken(token));
}

export async function sendCurrentDeviceTestNotification(deviceId: string): Promise<TestPushResponse> {
  const user = getFirebaseAuth()?.currentUser;
  if (!user) {
    return { ok: false, accepted: false, error: 'unauthenticated', message: 'Sign in to send a test notification.' };
  }
  const idToken = await user.getIdToken();
  let response: Response;
  try {
    // Trailing slash matches Hosting trailingSlash so the POST is not redirected.
    response = await fetch('/notifications/v1/test-push/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'X-1907-Firebase-Authorization': `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ deviceId, requestId: crypto.randomUUID() }),
    });
  } catch {
    return {
      ok: false,
      accepted: false,
      error: 'unreachable',
      message: 'The notification delivery service could not be reached. Confirm the production processor is deployed.',
    };
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return {
      ok: false,
      accepted: false,
      error: 'unavailable',
      message:
        'The notification delivery service is not available yet. Preferences and device registration can be saved, but a real push needs the Cloud Run processor.',
    };
  }

  const payload = (await response.json()) as Partial<TestPushResponse>;
  return {
    ok: payload.ok === true,
    accepted: payload.accepted === true,
    inboxWritten: payload.inboxWritten === true,
    error: typeof payload.error === 'string' ? payload.error : undefined,
    message:
      typeof payload.message === 'string' && payload.message
        ? payload.message
        : 'The delivery request did not complete.',
  };
}
