import { describe, expect, it } from 'vitest';
import { isFirebaseIdToken, isGoogleOidcToken, selectMemberAuthorization } from './member-auth.js';

function jwt(iss: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iss })).toString('base64url');
  return `${header}.${payload}.sig`;
}

describe('member authorization headers', () => {
  const firebase = jwt('https://securetoken.google.com/fyi-7fa4a');
  const google = jwt('https://accounts.google.com');

  it('prefers the dedicated Firebase header when Authorization is a Google identity token', () => {
    expect(
      selectMemberAuthorization({
        authorization: `Bearer ${google}`,
        firebaseAuthorization: `Bearer ${firebase}`,
      }),
    ).toBe(`Bearer ${firebase}`);
    expect(isGoogleOidcToken(google)).toBe(true);
    expect(isFirebaseIdToken(firebase)).toBe(true);
  });

  it('accepts a forwarded Authorization header and ignores a Google identity token in Authorization', () => {
    expect(
      selectMemberAuthorization({
        authorization: `Bearer ${google}`,
        forwardedAuthorization: `Bearer ${firebase}`,
      }),
    ).toBe(`Bearer ${firebase}`);
    expect(selectMemberAuthorization({ authorization: `Bearer ${google}` })).toBeUndefined();
  });

  it('keeps opaque test tokens from Authorization', () => {
    expect(selectMemberAuthorization({ authorization: 'Bearer scott-token' })).toBe('Bearer scott-token');
  });
});
