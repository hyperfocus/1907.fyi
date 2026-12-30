/** Preloaded with NODE_OPTIONS so the real guard process talks to the fake registry and fake Cloud Run URLs. */
import { readFileSync } from 'node:fs';

/** @param {number} status @param {unknown} body */
const json = (status, body) => new Response(JSON.stringify(body), { status });

globalThis.fetch = async (input, init = {}) => {
  const state = JSON.parse(readFileSync(String(process.env.FAKE_CLOUD_STATE), 'utf8'));
  const url = new URL(String(input));
  const headers = new Headers(init.headers);
  if (url.hostname.endsWith('-docker.pkg.dev')) {
    const digest = state.images[url.pathname.split('/').at(-1) ?? ''];
    return digest ? json(200, { manifests: [{ digest, platform: { os: 'linux' } }] }) : json(404, {});
  }
  const name = Object.keys(state.services).find((item) => state.services[item].status.url === url.origin);
  if (!name) throw new Error(`Unexpected request to ${url.origin}`);
  const open = JSON.stringify(state.policies[name] ?? {}).includes('"allUsers"');
  if (!open && !headers.has('x-serverless-authorization')) return new Response('<html>Forbidden</html>', { status: 403 });

  const revision = state.revisions[state.services[name].status.traffic[0].revisionName];
  const env = Object.fromEntries(revision.spec.containers[0].env.map((/** @type {any} */ item) => [item.name, item.value]));
  // An image from before endpoint isolation ignores the mode variable and serves every route.
  const mode = state.imageIgnoresMode ? 'combined' : env.NOTIFICATIONS_HTTP_MODE;
  if (url.pathname === '/health') {
    const health = { ok: true, commit: env.NOTIFICATIONS_BUILD_SHA, revision: revision.metadata.name };
    return json(200, state.imageIgnoresMode ? health : { ...health, mode });
  }
  if (url.pathname.startsWith('/v1/tick') && mode !== 'member') return json(401, { error: 'unauthorized' });
  if (url.pathname.includes('/v1/test-push') && mode !== 'processor') return json(401, { error: 'unauthenticated' });
  return json(404, { error: 'not found' });
};
