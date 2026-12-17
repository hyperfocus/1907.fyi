/**
 * FCM send adapter.
 * Tokens are passed only to the messaging API. They are never logged or returned.
 */
export type FcmMessage = {
  token: string;
  title: string;
  body: string;
  href: string | null;
  /** Opaque device enrollment secret for recipient-bound client display. Not a uid. */
  deliveryAuth: string;
};

export type FcmAdapter = {
  send(message: FcmMessage): Promise<string>;
};

export function errorCode(error: unknown): string {
  if (typeof error === 'object' && error && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === 'string' && code.trim()) return code.trim().slice(0, 120);
  }
  return 'send_failed';
}

export function isInvalidTokenError(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token';
}

type MockSend = { title: string; body: string; href: string | null; deliveryAuth: string };

const mockSends: MockSend[] = [];

export function takeMockSends(): MockSend[] {
  return mockSends.splice(0, mockSends.length);
}

export function createFcmAdapter(): FcmAdapter {
  if (process.env.FCM_ADAPTER === 'mock') {
    return {
      async send(message) {
        mockSends.push({
          title: message.title,
          body: message.body,
          href: message.href,
          deliveryAuth: message.deliveryAuth,
        });
        return 'mock';
      },
    };
  }
  return { send: sendViaAdmin };
}

async function sendViaAdmin(message: FcmMessage): Promise<string> {
  const { getMessaging } = await import('firebase-admin/messaging');
  const href = message.href ?? '';
  // Data-only payload so the existing service worker shows a single notification
  // (avoids duplicate OS + onBackgroundMessage displays).
  return getMessaging().send({
    token: message.token,
    data: {
      title: message.title,
      body: message.body,
      href,
      deliveryAuth: message.deliveryAuth,
    },
  });
}
