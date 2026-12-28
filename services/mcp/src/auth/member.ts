import type { App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

/** Website roles that may connect ChatGPT to the calendar. Firestore rules re-check this on every call. */
export const CALENDAR_ROLES = ['administrator', 'event-publisher'] as const;

/** Website roles that may connect ChatGPT to volunteer opportunities. Independent of calendar roles. */
export const VOLUNTEER_ROLES = ['administrator', 'volunteer-organizer'] as const;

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
export class MemberVerificationUnavailableError extends Error {
  constructor() {
    super('Your 1907.fyi account could not be checked right now. Try again shortly.');
  }
}

export function canUseCalendarConnector(role: string | null): boolean {
  return role !== null && (CALENDAR_ROLES as readonly string[]).includes(role);
}

export function canUseVolunteerConnector(role: string | null): boolean {
  return role !== null && (VOLUNTEER_ROLES as readonly string[]).includes(role);
}

/** A member may approve a connection when their role can use at least one requested permission. */
export function canUseConnector(role: string | null): boolean {
  return canUseCalendarConnector(role) || canUseVolunteerConnector(role);
}

export function scopesAllowedForRole(role: string | null, scopes: string[]): string[] {
  return scopes.filter((scope) => {
    if (scope === 'calendar.read' || scope === 'calendar.draft') return canUseCalendarConnector(role);
    if (scope === 'volunteer.read' || scope === 'volunteer.draft') return canUseVolunteerConnector(role);
    return scope === 'offline_access';
  });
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
    } catch (error) {
      const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
      if (code === 'auth/internal-error' || code === 'auth/network-request-failed' || code === 'auth/quota-exceeded') {
        throw new MemberVerificationUnavailableError();
      }
      throw new MemberVerificationError('Your 1907.fyi sign-in could not be verified. Sign in again.');
    }
    if (decoded.firebase?.sign_in_provider === 'custom' || decoded.uid.startsWith('mcp_') || decoded.mcp) {
      throw new MemberVerificationError('Connected apps cannot approve other connections.');
    }
    const url = `${this.firestoreBase}/v1/projects/${encodeURIComponent(this.projectId)}/databases/(default)/documents/users/${encodeURIComponent(decoded.uid)}`;
    let role: string | null = null;
    try {
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${idToken}` },
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) {
        const body = (await response.json()) as { fields?: { role?: { stringValue?: string } } };
        role = body.fields?.role?.stringValue ?? null;
      } else if (response.status !== 404 && response.status !== 403) {
        throw new MemberVerificationUnavailableError();
      }
    } catch {
      throw new MemberVerificationUnavailableError();
    }
    return { uid: decoded.uid, role, authTime: decoded.auth_time };
  }
}
