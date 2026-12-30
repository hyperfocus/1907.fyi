export type AuthMode = 'oidc' | 'test';
/**
 * `processor` serves the scheduler route and `member` serves test push. `combined` serves both on one
 * process and is accepted only when the environment is explicitly a local or emulator run.
 */
export type HttpMode = 'combined' | 'processor' | 'member';

export type NotificationsConfig = {
  projectId: string;
  dryRun: boolean;
  killSwitch: boolean;
  maxDeliveriesPerTick: number;
  maxReconcileBatch: number;
  leaseSeconds: number;
  region: string;
  authMode: AuthMode;
  httpMode: HttpMode;
  testSecret: string | null;
  oidcAudience: string | null;
  oidcEmail: string | null;
  port: number;
  leaseOwner: string;
};

/** The container image sets NODE_ENV=production, and Cloud Run sets K_SERVICE and K_REVISION. */
function isProductionRuntime(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV?.trim().toLowerCase() === 'production' || Boolean(env.K_SERVICE?.trim() || env.K_REVISION?.trim());
}

function resolveAuthMode(env: NodeJS.ProcessEnv): AuthMode {
  const raw = (env.NOTIFICATIONS_AUTH_MODE ?? '').trim().toLowerCase();
  if (raw !== 'test' && raw !== 'emulator') return 'oidc';
  if (isProductionRuntime(env)) {
    throw new Error('NOTIFICATIONS_AUTH_MODE test and emulator are not allowed in a production runtime.');
  }
  return 'test';
}

/** There is no default. A missing or unknown mode must stop startup instead of exposing both route sets. */
function resolveHttpMode(env: NodeJS.ProcessEnv, authMode: AuthMode): HttpMode {
  const raw = (env.NOTIFICATIONS_HTTP_MODE ?? '').trim();
  if (raw === 'processor' || raw === 'member') return raw;
  if (raw === 'combined') {
    if (authMode === 'test') return raw;
    throw new Error('NOTIFICATIONS_HTTP_MODE=combined requires NOTIFICATIONS_AUTH_MODE=test or EMULATOR outside production.');
  }
  throw new Error('NOTIFICATIONS_HTTP_MODE must be processor or member. Local and emulator runs may use combined.');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): NotificationsConfig {
  const authMode = resolveAuthMode(env);
  const httpMode = resolveHttpMode(env, authMode);
  const projectId = env.GOOGLE_CLOUD_PROJECT?.trim() || env.GCLOUD_PROJECT?.trim() || 'fyi-7fa4a';
  const portRaw = Number(env.PORT ?? 8080);
  const port = Number.isInteger(portRaw) && portRaw > 0 && portRaw < 65536 ? portRaw : 8080;
  const revision = env.K_REVISION?.trim() || 'local';
  return {
    projectId,
    dryRun: flagFrom(env, 'NOTIFICATIONS_DRY_RUN'),
    killSwitch: flagFrom(env, 'NOTIFICATIONS_KILL_SWITCH'),
    maxDeliveriesPerTick: boundedIntFrom(env, 'MAX_DELIVERIES_PER_TICK', 50, 500),
    maxReconcileBatch: boundedIntFrom(env, 'MAX_RECONCILE_BATCH', 40, 500),
    leaseSeconds: boundedIntFrom(env, 'LEASE_SECONDS', 90, 3600),
    region: env.REGION?.trim() || '',
    authMode,
    httpMode,
    testSecret: env.NOTIFICATIONS_TEST_SECRET?.trim() || null,
    oidcAudience: env.NOTIFICATIONS_OIDC_AUDIENCE?.trim() || null,
    oidcEmail: env.NOTIFICATIONS_OIDC_EMAIL?.trim() || null,
    port,
    leaseOwner: `notifications-${revision}-${process.pid}`,
  };
}

function flagFrom(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name]?.trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

function boundedIntFrom(env: NodeJS.ProcessEnv, name: string, fallback: number, max: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) return fallback;
  return parsed;
}

export const OPS_CONTROL_PATH = 'notificationOps/control';
