const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;

/** Cloud Run reserves `/healthz`, so diagnostics use `/health`. */
export function healthPayload(env: NodeJS.ProcessEnv = process.env) {
  const commit = env.NOTIFICATIONS_BUILD_SHA?.trim() ?? '';
  return {
    ok: true,
    commit: COMMIT_PATTERN.test(commit) ? commit : null,
    revision: env.K_REVISION?.trim() || null,
  };
}
