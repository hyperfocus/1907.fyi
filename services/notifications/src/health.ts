import type { HttpMode } from './config.js';

const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;

/**
 * Cloud Run reserves `/healthz`, so diagnostics use `/health`.
 * `mode` is the route set this process registered. Provisioning reads it before allowing public invocation.
 */
export function healthPayload(mode: HttpMode, env: NodeJS.ProcessEnv = process.env) {
  const commit = env.NOTIFICATIONS_BUILD_SHA?.trim() ?? '';
  return {
    ok: true,
    commit: COMMIT_PATTERN.test(commit) ? commit : null,
    revision: env.K_REVISION?.trim() || null,
    mode,
  };
}
