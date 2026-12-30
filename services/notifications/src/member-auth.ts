const FIREBASE_ISSUER_PREFIX = 'https://securetoken.google.com/';

export type MemberAuthHeaders = {
  authorization?: string;
  forwardedAuthorization?: string;
  firebaseAuthorization?: string;
};

function bearerHeader(value: string | undefined): string | undefined {
  const match = /^Bearer\s+(\S+)$/i.exec(value?.trim() ?? '');
  return match ? `Bearer ${match[1]}` : undefined;
}

function jwtIssuer(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { iss?: unknown };
    return typeof payload.iss === 'string' ? payload.iss : null;
  } catch {
    return null;
  }
}

/** Google identity tokens belong to Cloud Run IAM, not to the member Firebase session. */
export function isGoogleOidcToken(token: string): boolean {
  const issuer = jwtIssuer(token);
  return issuer === 'https://accounts.google.com' || issuer === 'accounts.google.com';
}

export function isFirebaseIdToken(token: string, projectId = 'fyi-7fa4a'): boolean {
  return jwtIssuer(token) === `${FIREBASE_ISSUER_PREFIX}${projectId}`;
}

/**
 * Hosting and Cloud Run may consume or replace Authorization.
 * Prefer the dedicated Firebase header, then a forwarded copy, then Authorization
 * unless that header is a Google identity token.
 */
export function selectMemberAuthorization(headers: MemberAuthHeaders): string | undefined {
  const dedicated = bearerHeader(headers.firebaseAuthorization);
  if (dedicated) return dedicated;
  const forwarded = bearerHeader(headers.forwardedAuthorization);
  if (forwarded && !isGoogleOidcToken(forwarded.slice(7))) return forwarded;
  const primary = bearerHeader(headers.authorization);
  if (!primary) return undefined;
  if (isGoogleOidcToken(primary.slice(7))) return undefined;
  return primary;
}
