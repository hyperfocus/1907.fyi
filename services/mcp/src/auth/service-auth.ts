import type { McpConfig } from '../config.js';
import { safeEqual } from '../shared/crypto.js';

export type ServiceTokenVerifier = (token: string, audience: string, email: string) => Promise<boolean>;

export class ServiceVerificationUnavailableError extends Error {
  constructor() {
    super('Service identity verification is temporarily unavailable.');
  }
}

let googleClient: Promise<import('google-auth-library').OAuth2Client> | null = null;

/** Reuses the client so Google's signing certificates are cached only for their published lifetime. */
function getGoogleClient() {
  if (!googleClient) {
    const loading = import('google-auth-library').then(({ OAuth2Client }) => new OAuth2Client());
    googleClient = loading;
    loading.catch(() => {
      if (googleClient === loading) googleClient = null;
    });
  }
  return googleClient;
}

/** Verifies a Google-signed OIDC identity token for one service account and audience. */
export const verifyGoogleServiceToken: ServiceTokenVerifier = async (token, audience, email) => {
  let client;
  try {
    client = await getGoogleClient();
  } catch {
    throw new ServiceVerificationUnavailableError();
  }
  let ticket;
  try {
    ticket = await client.verifyIdToken({ idToken: token, audience });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Failed to retrieve verification certificates:')) {
      throw new ServiceVerificationUnavailableError();
    }
    throw error;
  }
  const payload = ticket.getPayload();
  if (!payload) return false;
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') return false;
  return payload.email === email && payload.email_verified === true;
};

/**
 * Only the resource service may introspect tokens. In Cloud Run it presents a Google identity token
 * for its own service account; emulator runs use a shared secret that config refuses outside them.
 */
export async function authorizeServiceCaller(input: {
  authorization: string | undefined;
  localSecret: string | undefined;
  config: McpConfig;
  verify?: ServiceTokenVerifier;
}): Promise<boolean> {
  const { config } = input;
  if (config.serviceAuthMode === 'local') {
    return Boolean(config.localIntrospectionSecret && input.localSecret && safeEqual(input.localSecret, config.localIntrospectionSecret));
  }
  const token = /^Bearer\s+(\S+)$/i.exec(input.authorization ?? '')?.[1];
  if (!token || !config.resourceServiceAccount) return false;
  try {
    return await (input.verify ?? verifyGoogleServiceToken)(token, config.issuer, config.resourceServiceAccount);
  } catch (error) {
    if (error instanceof ServiceVerificationUnavailableError) throw error;
    return false;
  }
}
