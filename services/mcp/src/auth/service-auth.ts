import type { McpConfig } from '../config.js';
import { safeEqual } from '../shared/crypto.js';

export type ServiceTokenVerifier = (token: string, audience: string, email: string) => Promise<boolean>;

/** Verifies a Google-signed OIDC identity token for one service account and audience. */
export const verifyGoogleServiceToken: ServiceTokenVerifier = async (token, audience, email) => {
  const { OAuth2Client } = await import('google-auth-library');
  const ticket = await new OAuth2Client().verifyIdToken({ idToken: token, audience });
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
  } catch {
    return false;
  }
}
