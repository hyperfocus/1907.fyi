export type McpRole = 'auth' | 'resource';

/** `oidc` in Cloud Run: the resource service proves itself with a Google identity token. */
export type ServiceAuthMode = 'oidc' | 'local';

export interface McpConfig {
  role: McpRole;
  port: number;
  projectId: string;
  /** Environment kill switch. When true every OAuth and MCP endpoint refuses work. */
  killSwitch: boolean;
  /** Draft writes stay off unless explicitly enabled. Reads still work. */
  writesEnabled: boolean;
  /** The authorization server's issuer URL, e.g. https://mcp-auth-314903008502.us-central1.run.app */
  issuer: string;
  /** The MCP endpoint URL, e.g. https://mcp-314903008502.us-central1.run.app/mcp. Tokens are bound to it. */
  resource: string;
  /** The website origin that hosts the consent and connected-apps pages. */
  siteOrigin: string;
  /** CIMD client ids (client metadata document URLs) that may connect. */
  allowedClientIds: string[];
  /** Redirect URIs a client document may use. */
  allowedRedirectUris: string[];
  serviceAuthMode: ServiceAuthMode;
  /** The resource service's runtime service account; the only caller allowed to introspect. */
  resourceServiceAccount: string | null;
  /** Shared secret for introspection in local and emulator runs only. */
  localIntrospectionSecret: string | null;
  /** The dedicated service account the resource service signs Firebase custom tokens as. */
  signerServiceAccount: string | null;
  /** The public Firebase web API key, used by the resource service to sign in its scoped principal. */
  firebaseApiKey: string;
  /** Named Firestore database that holds OAuth state. */
  authDatabaseId: string;
  accessTokenTtlSeconds: number;
  refreshTokenIdleSeconds: number;
  grantMaxAgeSeconds: number;
  /** Client documents supplied inline for local runs, keyed by client id. */
  localClientDocuments: Record<string, unknown> | null;
  emulator: boolean;
}

const DEFAULT_CHATGPT_CLIENT = 'https://chatgpt.com/oauth/client.json';
const DEFAULT_CHATGPT_REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';

function flag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return value.trim().toLowerCase() === 'true';
}

function list(value: string | undefined, fallback: string[]): string[] {
  if (!value?.trim()) return fallback;
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function httpsUrl(name: string, value: string, allowLoopbackHttp: boolean): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute URL`);
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(allowLoopbackHttp && loopback && url.protocol === 'http:')) {
    throw new Error(`${name} must use https`);
  }
  if (url.hash || url.search) throw new Error(`${name} must not include a query or fragment`);
  return url.toString().replace(/\/$/, '');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const role = env.MCP_ROLE;
  if (role !== 'auth' && role !== 'resource') throw new Error('MCP_ROLE must be auth or resource');

  const emulator = Boolean(env.FIRESTORE_EMULATOR_HOST || env.FIREBASE_AUTH_EMULATOR_HOST);
  const serviceAuthMode: ServiceAuthMode = env.MCP_SERVICE_AUTH_MODE === 'local' ? 'local' : 'oidc';
  if (serviceAuthMode === 'local' && !emulator) {
    throw new Error('MCP_SERVICE_AUTH_MODE=local is only allowed with the Firebase emulators');
  }
  const projectId = env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT || env.FIREBASE_PROJECT_ID || '';
  if (!projectId) throw new Error('GOOGLE_CLOUD_PROJECT is required');

  let localClientDocuments: Record<string, unknown> | null = null;
  if (env.MCP_LOCAL_CLIENT_DOCUMENTS) {
    if (!emulator) throw new Error('MCP_LOCAL_CLIENT_DOCUMENTS is only allowed with the Firebase emulators');
    localClientDocuments = JSON.parse(env.MCP_LOCAL_CLIENT_DOCUMENTS) as Record<string, unknown>;
  }

  const config: McpConfig = {
    role,
    port: positiveInt(env.PORT, 8080),
    projectId,
    killSwitch: flag(env.MCP_KILL_SWITCH, false),
    writesEnabled: flag(env.MCP_WRITES_ENABLED, false),
    issuer: httpsUrl('MCP_ISSUER', env.MCP_ISSUER ?? '', emulator),
    resource: httpsUrl('MCP_RESOURCE', env.MCP_RESOURCE ?? '', emulator),
    siteOrigin: httpsUrl('MCP_SITE_ORIGIN', env.MCP_SITE_ORIGIN ?? 'https://1907.fyi', emulator),
    allowedClientIds: list(env.MCP_ALLOWED_CLIENT_IDS, [DEFAULT_CHATGPT_CLIENT]),
    allowedRedirectUris: list(env.MCP_ALLOWED_REDIRECT_URIS, [DEFAULT_CHATGPT_REDIRECT]),
    serviceAuthMode,
    resourceServiceAccount: env.MCP_RESOURCE_SERVICE_ACCOUNT?.trim() || null,
    localIntrospectionSecret: serviceAuthMode === 'local' ? env.MCP_LOCAL_INTROSPECTION_SECRET?.trim() || null : null,
    signerServiceAccount: env.MCP_SIGNER_SERVICE_ACCOUNT?.trim() || null,
    firebaseApiKey: env.MCP_FIREBASE_API_KEY?.trim() ?? '',
    authDatabaseId: env.MCP_AUTH_DATABASE?.trim() || 'mcp-auth',
    accessTokenTtlSeconds: positiveInt(env.MCP_ACCESS_TOKEN_TTL_SECONDS, 900),
    refreshTokenIdleSeconds: positiveInt(env.MCP_REFRESH_TOKEN_IDLE_SECONDS, 30 * 24 * 3600),
    grantMaxAgeSeconds: positiveInt(env.MCP_GRANT_MAX_AGE_SECONDS, 90 * 24 * 3600),
    localClientDocuments,
    emulator,
  };

  if (config.accessTokenTtlSeconds > 3600) throw new Error('MCP_ACCESS_TOKEN_TTL_SECONDS must be at most 3600');
  for (const id of config.allowedClientIds) httpsUrl('MCP_ALLOWED_CLIENT_IDS entry', id, emulator);

  if (role === 'auth' && serviceAuthMode === 'oidc' && !config.resourceServiceAccount) {
    throw new Error('MCP_RESOURCE_SERVICE_ACCOUNT is required for the auth service');
  }
  if (role === 'resource') {
    if (!config.firebaseApiKey) throw new Error('MCP_FIREBASE_API_KEY is required for the resource service');
    if (!emulator && !config.signerServiceAccount) {
      throw new Error('MCP_SIGNER_SERVICE_ACCOUNT is required for the resource service');
    }
  }
  if (serviceAuthMode === 'local' && !config.localIntrospectionSecret) {
    throw new Error('MCP_LOCAL_INTROSPECTION_SECRET is required in local mode');
  }
  return config;
}

export const SCOPES = {
  read: 'calendar.read',
  draft: 'calendar.draft',
  volunteerRead: 'volunteer.read',
  volunteerDraft: 'volunteer.draft',
  offline: 'offline_access',
} as const;

export const supportedScopes = [
  SCOPES.read,
  SCOPES.draft,
  SCOPES.volunteerRead,
  SCOPES.volunteerDraft,
  SCOPES.offline,
] as const;

/** Resource scopes only. Refresh tokens are an authorization-server concern, not a resource requirement. */
export const resourceScopes = [SCOPES.read, SCOPES.draft, SCOPES.volunteerRead, SCOPES.volunteerDraft] as const;
