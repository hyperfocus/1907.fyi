import { isFirebaseConfigured } from '../firebase/config';

/**
 * The MCP authorization service (services/mcp, role auth). Unset in a build means connected apps are
 * unavailable and the pages say so. The service accepts only requests from the website origin, and
 * members authenticate with their own Firebase ID token; nothing here is cached by the service worker.
 */
export const MCP_AUTH_URL = (import.meta.env.PUBLIC_MCP_AUTH_URL ?? '').trim().replace(/\/$/, '');

export function connectedAppsAvailable(): boolean {
  return Boolean(MCP_AUTH_URL) && isFirebaseConfigured();
}

export const scopeLabels: Record<string, { title: string; detail: string }> = {
  'calendar.read': {
    title: 'Read the calendar',
    detail: 'See published events and calendar drafts, the same as you can in the calendar editor.',
  },
  'calendar.draft': {
    title: 'Create and edit calendar drafts',
    detail: 'Save new drafts and change existing drafts in your name. Drafts stay private until a website editor publishes them.',
  },
  'volunteer.read': {
    title: 'Read volunteer opportunities',
    detail: 'See published volunteer opportunities and, with draft permission, private drafts. Rosters, contact details, attendance and hours stay hidden.',
  },
  'volunteer.draft': {
    title: 'Create and edit volunteer drafts',
    detail: 'Save new volunteer drafts and change existing drafts in your name. Drafts stay private until a volunteer organizer publishes them.',
  },
  offline_access: {
    title: 'Stay connected',
    detail: 'Keep working without asking you to approve again each time, until you disconnect or the connection expires.',
  },
};

/** Applies the consent checkboxes without adding calendar or volunteer permissions. */
export function approvedConnectionScopes(
  scopes: string[],
  options: { readOnly?: boolean; stayConnected?: boolean } = {},
): string[] {
  return scopes.filter((scope) => {
    if (options.readOnly && (scope === 'calendar.draft' || scope === 'volunteer.draft')) return false;
    if (options.stayConnected === false && scope === 'offline_access') return false;
    return true;
  });
}

export interface ConnectionRequest {
  clientName: string;
  clientId: string;
  scopes: string[];
  eligible: boolean;
  role: string | null;
  signInFresh: boolean;
}

export interface ConnectedApp {
  grantId: string;
  memberUid: string;
  clientName: string;
  clientId: string;
  scopes: string[];
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  revokedAt: number | null;
  revokedReason: string | null;
  active: boolean;
}

export class ConnectedAppsError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function post<T>(path: string, idToken: string, body: unknown): Promise<T> {
  if (!MCP_AUTH_URL) throw new ConnectedAppsError('unavailable', 'Connected apps are not available on this site yet.');
  let response: Response;
  try {
    response = await fetch(`${MCP_AUTH_URL}/api${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${idToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new ConnectedAppsError('network', 'The connection service could not be reached. Check your connection and try again.');
  }
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new ConnectedAppsError(
      typeof data.error === 'string' ? data.error : 'error',
      typeof data.error_description === 'string' ? data.error_description : 'Something went wrong. Try again.',
    );
  }
  return data as T;
}

/** The single-use request id travels in the URL fragment, so it never reaches server logs. */
export function requestIdFromLocation(hash: string): string | null {
  const value = new URLSearchParams(hash.replace(/^#/, '')).get('request');
  return value && /^mcpreq_[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

export function describeConnectionRequest(idToken: string, request: string) {
  return post<ConnectionRequest>('/requests/describe', idToken, { request });
}

export function decideConnectionRequest(idToken: string, request: string, approve: boolean, scopes?: string[]) {
  return post<{ redirect: string }>('/requests/decide', idToken, { request, approve, scopes });
}

export function listConnectedApps(idToken: string, all = false) {
  return post<{ grants: ConnectedApp[]; administrator: boolean }>('/grants/list', idToken, { all });
}

export function disconnectApp(idToken: string, grantId: string) {
  return post<{ ok: true }>('/grants/revoke', idToken, { grantId });
}

/** Only https redirects to the client the request named are followed. */
export function safeClientRedirect(redirect: string): string | null {
  try {
    const url = new URL(redirect);
    return url.protocol === 'https:' && url.hostname === 'chatgpt.com' ? url.toString() : null;
  } catch {
    return null;
  }
}
