import type { NotificationsConfig } from './config.js';

export type TokenVerifier = (idToken: string, audience: string, email: string) => Promise<boolean>;

/**
 * Cloud Scheduler calls POST /v1/tick with a Google OIDC bearer token.
 * Local and emulator runs set NOTIFICATIONS_AUTH_MODE=test or EMULATOR and send
 * X-Notification-Test-Secret. A missing test secret fails closed, and so does a
 * missing expected audience or scheduler identity.
 */
export async function authorizeTick(input: {
  authorization?: string;
  testSecretHeader?: string;
  config: NotificationsConfig;
  verifyOidc?: TokenVerifier;
}): Promise<boolean> {
  if (input.config.authMode === 'test') {
    if (!input.config.testSecret) return false;
    return input.testSecretHeader === input.config.testSecret;
  }
  const audience = input.config.oidcAudience?.trim();
  const email = input.config.oidcEmail?.trim();
  if (!audience || !email) return false;
  const match = /^Bearer\s+(\S+)$/i.exec(input.authorization ?? '');
  const token = match?.[1];
  if (!token) return false;
  const verify = input.verifyOidc ?? verifyGoogleOidc;
  try {
    return await verify(token, audience, email);
  } catch {
    return false;
  }
}

export async function verifyGoogleOidc(
  idToken: string,
  audience: string,
  expectedEmail: string,
): Promise<boolean> {
  // Without an audience, verifyIdToken accepts a token minted for any other service.
  if (!audience || !expectedEmail) return false;
  const { OAuth2Client } = await import('google-auth-library');
  const client = new OAuth2Client();
  const ticket = await client.verifyIdToken({ idToken, audience });
  const payload = ticket.getPayload();
  const email = payload?.email;
  if (!email || !email.endsWith('.gserviceaccount.com')) return false;
  const issuer = payload?.iss;
  if (issuer !== 'https://accounts.google.com' && issuer !== 'accounts.google.com') return false;
  return email === expectedEmail;
}
