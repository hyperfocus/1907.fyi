import type { App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

/** Website roles that may connect ChatGPT to the calendar. Firestore rules re-check this on every call. */
export const CALENDAR_ROLES = ['administrator', 'event-publisher'] as const;

export interface VerifiedMember {
  uid: string;
  role: string | null;
  /** Seconds since epoch when the member last signed in. */
  authTime: number;
}

export interface MemberVerifier {
  verify(idToken: string): Promise<VerifiedMember>;
}

export class MemberVerificationError extends Error {}

export function canUseCalendarConnector(role: string | null): boolean {
  return role !== null && (CALENDAR_ROLES as readonly string[]).includes(role);
}

/**
 * Verifies a website Firebase ID token, then reads the member's own profile with that same token
 * through the Firestore REST API. Firestore rules let members read their own profile, so the
 * authorization service needs no IAM access to the website database.
 */
export class FirebaseMemberVerifier implements MemberVerifier {
  constructor(
    private readonly app: App,
    private readonly projectId: string,
    private readonly firestoreBase = process.env.FIRESTORE_EMULATOR_HOST
      ? `http://${process.env.FIRESTORE_EMULATOR_HOST}`
      : 'https://firestore.googleapis.com',
  ) {}

  async verify(idToken: string): Promise<VerifiedMember> {
    let decoded;
    try {
      decoded = await getAuth(this.app).verifyIdToken(idToken);
    } catch {
      throw new MemberVerificationError('Your 1907.fyi sign-in could not be verified. Sign in again.');
    }
    if (decoded.firebase?.sign_in_provider === 'custom' || decoded.uid.startsWith('mcp_') || decoded.mcp) {
      throw new MemberVerificationError('Connected apps cannot approve other connections.');
    }
    const url = `${this.firestoreBase}/v1/projects/${encodeURIComponent(this.projectId)}/databases/(default)/documents/users/${encodeURIComponent(decoded.uid)}`;
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(5000),
    });
    let role: string | null = null;
    if (response.ok) {
      const body = (await response.json()) as { fields?: { role?: { stringValue?: string } } };
      role = body.fields?.role?.stringValue ?? null;
    } else if (response.status !== 404 && response.status !== 403) {
      throw new MemberVerificationError('Your 1907.fyi role could not be checked. Try again.');
    }
    return { uid: decoded.uid, role, authTime: decoded.auth_time };
  }
}
