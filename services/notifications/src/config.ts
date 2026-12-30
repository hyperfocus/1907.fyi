export type AuthMode = 'oidc' | 'test';
/** `combined` keeps local and test servers on one process. Production splits the two Cloud Run services. */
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
  httpMode?: HttpMode;
  testSecret: string | null;
  oidcAudience: string | null;
  oidcEmail: string | null;
  port: number;
  leaseOwner: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): NotificationsConfig {
  const mode = (env.NOTIFICATIONS_AUTH_MODE ?? '').trim().toLowerCase();
  const httpModeRaw = (env.NOTIFICATIONS_HTTP_MODE ?? '').trim().toLowerCase();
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
    authMode: mode === 'test' || mode === 'emulator' ? 'test' : 'oidc',
    httpMode: httpModeRaw === 'processor' || httpModeRaw === 'member' ? httpModeRaw : 'combined',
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
