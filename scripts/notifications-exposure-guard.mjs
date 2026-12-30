#!/usr/bin/env node
/**
 * Read-only checks that decide whether a notification Cloud Run service may be public.
 *
 * Only notifications-api may allow unauthenticated invocation, and only while every revision it can serve runs
 * the reviewed image in member mode. The processor must stay private. scripts/setup-notifications-wif.ps1 runs
 * these checks before it grants allUsers, and firebase-notifications.yml runs them on every deploy.
 *
 * This script never changes Cloud Run, IAM, or traffic. Any missing, unreadable, or unexpected value is a refusal.
 *
 * Commands:
 *   targets     --processor NAME --api NAME
 *   processor   [--commit SHA] [--require-mode]
 *   candidate   --revision NAME --commit SHA
 *   member-api  [--commit SHA] [--require-public] [--probe identity|public]
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const APPROVED = Object.freeze({
  project: 'fyi-7fa4a',
  region: 'us-central1',
  processor: 'notifications',
  api: 'notifications-api',
  imageRepository: 'us-central1-docker.pkg.dev/fyi-7fa4a/notifications/processor',
  runtimeServiceAccount: 'notifications-runtime@fyi-7fa4a.iam.gserviceaccount.com',
});

const FULL_SHA = /^[0-9a-f]{40}$/;
const PUBLIC_MEMBERS = ['allUsers', 'allAuthenticatedUsers'];
const INVOKER_CHECK_DISABLED = 'run.googleapis.com/invoker-iam-disabled';
const TICK_PATHS = ['/v1/tick', '/v1/tick/', '/notifications/v1/tick', '/notifications/v1/tick/'];
const TEST_PUSH_PATHS = ['/v1/test-push', '/v1/test-push/', '/notifications/v1/test-push', '/notifications/v1/test-push/'];
const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

export class ExposureRefusal extends Error {}

/** @returns {never} */
function refuse(/** @type {string} */ message) {
  throw new ExposureRefusal(message);
}

/** @param {{ processor?: string, api?: string }} targets */
export function assertServiceTargets({ processor = '', api = '' }) {
  if (processor.trim().toLowerCase() === api.trim().toLowerCase()) {
    refuse(`The processor and member API service names must differ. Both are "${api}".`);
  }
  if (processor !== APPROVED.processor) refuse(`The private processor must be "${APPROVED.processor}", not "${processor}".`);
  if (api !== APPROVED.api) refuse(`The member API must be "${APPROVED.api}", not "${api}".`);
}

/** @param {any} policy */
function publicBindings(policy) {
  if (!policy || typeof policy !== 'object') refuse('The Cloud Run IAM policy could not be read.');
  return (policy.bindings ?? []).flatMap((/** @type {any} */ binding) =>
    (binding.members ?? [])
      .filter((/** @type {string} */ member) => PUBLIC_MEMBERS.includes(member))
      .map((/** @type {string} */ member) => ({ member, role: binding.role, conditional: Boolean(binding.condition) })),
  );
}

/** @param {any} service @param {string} name */
function assertServiceIdentity(service, name) {
  if (service?.metadata?.name !== name) refuse(`Expected Cloud Run service "${name}", got "${service?.metadata?.name}".`);
  if (String(service.metadata.annotations?.[INVOKER_CHECK_DISABLED] ?? 'false').toLowerCase() !== 'false') {
    refuse(`Cloud Run service "${name}" has its invoker IAM check disabled, so IAM cannot protect it.`);
  }
}

/** @param {any} service @param {any} policy */
export function assertPrivateProcessor(service, policy) {
  assertServiceIdentity(service, APPROVED.processor);
  const exposed = publicBindings(policy);
  if (exposed.length > 0) {
    refuse(`Cloud Run service "${APPROVED.processor}" must stay private. Remove ${exposed.map((item) => item.member).join(' and ')}.`);
  }
}

/** Every revision that can receive a request: weighted traffic, tagged URLs at 0%, and assignments still rolling out. @param {any} service */
export function servingRevisionNames(service) {
  const name = service?.metadata?.name;
  const ready = service?.status?.conditions?.find((/** @type {any} */ item) => item.type === 'Ready');
  if (ready?.status !== 'True' || service.status.observedGeneration !== service.metadata.generation) {
    refuse(`Cloud Run service "${name}" is not ready, or a rollout is still in progress.`);
  }
  const assigned = service.status.traffic ?? [];
  if (assigned.length === 0) refuse(`Cloud Run service "${name}" reports no traffic assignment.`);
  const names = new Set();
  for (const entry of assigned) {
    if (!entry.revisionName) refuse(`Cloud Run service "${name}" has a traffic entry without a revision.`);
    names.add(entry.revisionName);
  }
  for (const entry of service.spec?.traffic ?? []) {
    if (entry.revisionName) names.add(entry.revisionName);
    else if (entry.latestRevision !== true) refuse(`Cloud Run service "${name}" has an unrecognized traffic entry.`);
    else if (service.status.latestReadyRevisionName) names.add(service.status.latestReadyRevisionName);
  }
  return [...names].sort();
}

/** @param {any} container @param {string} label */
function literalEnv(container, label) {
  /** @type {Record<string, string>} */
  const values = {};
  for (const item of container.env ?? []) {
    if (item.name in values) refuse(`${label} sets ${item.name} more than once.`);
    if (item.valueFrom && item.name.startsWith('NOTIFICATIONS_')) refuse(`${label} reads ${item.name} from an external source.`);
    values[item.name] = item.value ?? '';
  }
  return values;
}

/**
 * @param {any} spec Revision spec, or the service template spec used by the next revision.
 * @param {{ label: string, mode: 'member' | 'processor' }} expected
 */
function assertIsolatedSpec(spec, { label, mode }) {
  const containers = spec?.containers ?? [];
  if (containers.length !== 1) refuse(`${label} must run exactly one container.`);
  const [container] = containers;
  if (container.command?.length || container.args?.length) refuse(`${label} overrides the image entry point.`);
  if (spec.serviceAccountName !== APPROVED.runtimeServiceAccount) refuse(`${label} runs as an unexpected service account.`);
  const env = literalEnv(container, label);
  if (env.NOTIFICATIONS_HTTP_MODE !== mode) {
    refuse(`${label} must run with NOTIFICATIONS_HTTP_MODE=${mode}, not "${env.NOTIFICATIONS_HTTP_MODE ?? 'unset'}".`);
  }
  if (env.NOTIFICATIONS_AUTH_MODE) refuse(`${label} sets NOTIFICATIONS_AUTH_MODE, which production must leave unset.`);
  return { env, image: String(container.image ?? '') };
}

/**
 * @param {any} revision
 * @param {{ service: string, mode: 'member' | 'processor', commit?: string }} expected
 * @returns {{ name: string, commit: string, digest: string }}
 */
export function assertIsolatedRevision(revision, { service, mode, commit }) {
  const name = revision?.metadata?.name;
  const label = `Revision "${name}"`;
  if (revision?.metadata?.labels?.['serving.knative.dev/service'] !== service) refuse(`${label} does not belong to "${service}".`);
  const ready = revision.status?.conditions?.find((/** @type {any} */ item) => item.type === 'Ready');
  if (ready?.status !== 'True') refuse(`${label} is not ready.`);
  const { env, image } = assertIsolatedSpec(revision.spec, { label, mode });
  if (mode === 'processor' && (!env.NOTIFICATIONS_OIDC_AUDIENCE || !env.NOTIFICATIONS_OIDC_EMAIL)) {
    refuse(`${label} is missing the expected scheduler OIDC audience or service account.`);
  }
  const sha = env.NOTIFICATIONS_BUILD_SHA ?? '';
  if (!FULL_SHA.test(sha)) refuse(`${label} does not record a full build commit.`);
  if (commit && sha !== commit) refuse(`${label} was built from ${sha}, not ${commit}.`);
  const [repository, digest] = String(revision.status?.imageDigest ?? image).split('@');
  if (repository !== APPROVED.imageRepository || !/^sha256:[0-9a-f]{64}$/.test(digest ?? '')) {
    refuse(`${label} does not run a digest from ${APPROVED.imageRepository}.`);
  }
  return { name, commit: sha, digest: /** @type {string} */ (digest) };
}

/** Digests Cloud Run may record for a pushed tag: the manifest itself, or a platform image listed in its index. @param {string} body */
export function manifestDigests(body) {
  const parsed = JSON.parse(body);
  const platforms = (parsed.manifests ?? [])
    .filter((/** @type {any} */ item) => item.platform?.os !== 'unknown')
    .map((/** @type {any} */ item) => item.digest);
  return [`sha256:${createHash('sha256').update(body).digest('hex')}`, ...platforms];
}

/**
 * @typedef {{ status: number, body: any }} ProbeResponse
 * @typedef {(method: string, path: string, headers?: Record<string, string>) => Promise<ProbeResponse>} Requester
 */

/** @param {string} base @param {Record<string, string>} [baseHeaders] @param {typeof fetch} [fetcher] @returns {Requester} */
export function createRequester(base, baseHeaders = {}, fetcher = fetch) {
  return async (method, route, headers = {}) => {
    const response = await fetcher(`${base}${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...baseHeaders, ...headers },
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
      ...(method === 'GET' ? {} : { body: '{}' }),
    });
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Cloud Run IAM and routing errors are HTML, so a null body cannot pass for an application response.
    }
    return { status: response.status, body };
  };
}

/** @param {Requester} request @param {string[]} paths */
async function expectAbsent(request, paths) {
  for (const route of paths) {
    const response = await request('POST', route);
    if (response.status !== 404 || response.body?.error !== 'not found') {
      refuse(`POST ${route} must be the application's 404, got ${response.status}.`);
    }
  }
}

/** @param {Requester} request */
export async function probeMemberRoutes(request) {
  const health = await request('GET', '/health');
  if (health.status !== 200 || health.body?.mode !== 'member') {
    refuse(`GET /health must report mode "member", got status ${health.status} and mode "${health.body?.mode ?? 'none'}".`);
  }
  await expectAbsent(request, TICK_PATHS);
  for (const route of TEST_PUSH_PATHS) {
    const response = await request('POST', route);
    if (response.status !== 401 || response.body?.error !== 'unauthenticated') {
      refuse(`Unauthenticated POST ${route} must be rejected with 401, got ${response.status}.`);
    }
  }
  return health.body;
}

/** @param {Requester} request */
export async function probeProcessorRoutes(request) {
  const health = await request('GET', '/health');
  if (health.status !== 200 || health.body?.mode !== 'processor') {
    refuse(`GET /health must report mode "processor", got status ${health.status} and mode "${health.body?.mode ?? 'none'}".`);
  }
  await expectAbsent(request, TEST_PUSH_PATHS);
  for (const headers of [{}, { authorization: 'Bearer not-a-scheduler-token' }]) {
    const response = await request('POST', '/v1/tick', headers);
    if (response.status !== 401) refuse(`POST /v1/tick without the scheduler identity must be rejected with 401, got ${response.status}.`);
  }
  return health.body;
}

/**
 * @typedef {object} Deps
 * @property {(args: string[]) => string} gcloud
 * @property {(args: string[]) => boolean} git Returns whether the command succeeded.
 * @property {typeof fetch} fetch
 */

/** @param {Deps} deps */
export function createGuard(deps) {
  const scope = [`--project=${APPROVED.project}`, `--region=${APPROVED.region}`];
  /** @param {string[]} args */
  const json = (args) => JSON.parse(deps.gcloud([...args, ...scope, '--format=json']));
  const describeService = (/** @type {string} */ name) => json(['run', 'services', 'describe', name]);
  const describeRevision = (/** @type {string} */ name) => json(['run', 'revisions', 'describe', name]);
  const readPolicy = (/** @type {string} */ name) => json(['run', 'services', 'get-iam-policy', name]);

  /** The running digest must be the image CI pushed for a commit that is on main. @param {{ name: string, commit: string, digest: string }[]} revisions */
  async function assertReviewedImages(revisions) {
    /** @type {Map<string, string[]>} */
    const byCommit = new Map();
    for (const { name, commit, digest } of revisions) {
      if (!byCommit.has(commit)) {
        if (!deps.git(['merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main'])) {
          refuse(`Build commit ${commit} is not on origin/main. Run "git fetch origin main" if this checkout is behind.`);
        }
        const [registry, ...repository] = APPROVED.imageRepository.split('/');
        const response = await deps.fetch(`https://${registry}/v2/${repository.join('/')}/manifests/${commit}`, {
          headers: { authorization: `Bearer ${deps.gcloud(['auth', 'print-access-token']).trim()}`, accept: MANIFEST_TYPES },
          signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) refuse(`Artifact Registry has no readable image for commit ${commit} (${response.status}).`);
        byCommit.set(commit, manifestDigests(await response.text()));
      }
      if (!byCommit.get(commit)?.includes(digest)) refuse(`Revision "${name}" does not run the image pushed for commit ${commit}.`);
    }
  }

  /** @param {{ commit?: string, requireMode?: boolean }} [options] */
  async function processor({ commit, requireMode = false } = {}) {
    const service = describeService(APPROVED.processor);
    assertPrivateProcessor(service, readPolicy(APPROVED.processor));
    if (!requireMode) return [`${APPROVED.processor} is private.`];
    const names = servingRevisionNames(service);
    const revisions = names.map((name) =>
      assertIsolatedRevision(describeRevision(name), { service: APPROVED.processor, mode: 'processor', commit }),
    );
    await assertReviewedImages(revisions);
    return [`${APPROVED.processor} is private and serves only processor mode: ${names.join(', ')}.`];
  }

  /** Checks a revision that has no traffic yet. @param {{ revision: string, commit: string }} options */
  async function candidate({ revision, commit }) {
    const checked = assertIsolatedRevision(describeRevision(revision), { service: APPROVED.api, mode: 'member', commit });
    await assertReviewedImages([checked]);
    return [`${revision} runs the reviewed image for ${commit} in member mode.`];
  }

  /** @param {{ commit?: string, requirePublic?: boolean, probe?: string }} [options] */
  async function memberApi({ commit, requirePublic = false, probe } = {}) {
    const processorService = describeService(APPROVED.processor);
    assertPrivateProcessor(processorService, readPolicy(APPROVED.processor));

    const service = describeService(APPROVED.api);
    assertServiceIdentity(service, APPROVED.api);
    if (!service.metadata.uid || service.metadata.uid === processorService.metadata.uid) {
      refuse('The member API and the private processor resolve to the same Cloud Run service.');
    }
    const exposed = publicBindings(readPolicy(APPROVED.api));
    if (exposed.some((/** @type {any} */ item) => item.member !== 'allUsers' || item.role !== 'roles/run.invoker' || item.conditional)) {
      refuse(`Cloud Run service "${APPROVED.api}" has a public binding other than allUsers on roles/run.invoker.`);
    }
    const isPublic = exposed.length > 0;
    if (requirePublic && !isPublic) refuse(`Cloud Run service "${APPROVED.api}" does not have the expected allUsers invoker.`);

    const names = servingRevisionNames(service);
    assertIsolatedSpec(service.spec?.template?.spec, { label: `The "${APPROVED.api}" template`, mode: 'member' });
    const revisions = names.map((name) => assertIsolatedRevision(describeRevision(name), { service: APPROVED.api, mode: 'member', commit }));
    await assertReviewedImages(revisions);
    const report = [
      `${APPROVED.processor} is private.`,
      `${APPROVED.api} is ${isPublic ? 'public' : 'private'} and serves only member mode: ${names.join(', ')}.`,
    ];
    if (!probe) return report;
    if (probe !== 'identity' && !isPublic) {
      return [...report, 'Live probe skipped: Cloud Run IAM still blocks unauthenticated requests.'];
    }

    // One serving revision, so the probe cannot miss another one behind a traffic split.
    const [only] = revisions;
    if (!only || revisions.length !== 1) refuse(`A live probe needs exactly one serving revision, found ${revisions.length}.`);
    const url = String(service.status.url ?? '');
    if (!/^https:\/\/notifications-api-[a-z0-9.-]+\.run\.app$/.test(url)) refuse('The member API URL is not the expected run.app address.');
    // X-Serverless-Authorization satisfies Cloud Run IAM only. The application sees an unauthenticated request.
    const headers = probe === 'identity' ? { 'x-serverless-authorization': `Bearer ${deps.gcloud(['auth', 'print-identity-token']).trim()}` } : {};
    const health = await probeMemberRoutes(createRequester(url, headers, deps.fetch));
    if (health.revision !== only.name || health.commit !== only.commit) refuse('GET /health does not match the serving revision and commit.');
    return [...report, `Live probe passed on ${only.name}: /v1/tick is absent and unauthenticated test-push is rejected.`];
  }

  return { processor, candidate, memberApi };
}

/** @param {string} command @param {string[]} args */
function run(command, args) {
  const windows = process.platform === 'win32';
  // gcloud is a .cmd file on Windows, which needs a shell. Refuse anything a shell could reinterpret.
  if (windows && args.some((arg) => !/^[\w.:/=@-]+$/.test(arg))) refuse('Unexpected character in a command argument.');
  return execFileSync(command, args, {
    encoding: 'utf8',
    shell: windows,
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 10 * 1024 * 1024,
    cwd: path.resolve(import.meta.dirname, '..'),
  });
}

/** @param {string[]} argv */
function parseOptions(argv) {
  /** @type {Record<string, string | true>} */
  const options = {};
  const flags = ['require-mode', 'require-public'];
  const values = ['processor', 'api', 'commit', 'revision', 'probe'];
  for (let index = 0; index < argv.length; index += 1) {
    const name = (argv[index] ?? '').replace(/^--/, '');
    if (flags.includes(name)) options[name] = true;
    else if (values.includes(name) && argv[index + 1] !== undefined) options[name] = String(argv[(index += 1)]);
    else refuse(`Unknown or incomplete option: ${argv[index]}`);
  }
  if (options.commit !== undefined && !FULL_SHA.test(String(options.commit))) refuse('--commit must be a full commit SHA.');
  if (options.probe !== undefined && options.probe !== 'identity' && options.probe !== 'public') refuse('--probe must be identity or public.');
  return /** @type {any} */ (options);
}

/** @param {string[]} argv */
async function main([command, ...rest]) {
  const options = parseOptions(rest);
  if (command === 'targets') {
    assertServiceTargets(options);
    return ['Service targets are the approved processor and member API.'];
  }
  const guard = createGuard({
    gcloud: (args) => run('gcloud', args),
    git: (args) => {
      try {
        run('git', args);
        return true;
      } catch {
        return false;
      }
    },
    fetch,
  });
  if (command === 'processor') return guard.processor({ commit: options.commit, requireMode: options['require-mode'] });
  if (command === 'candidate' && options.revision && options.commit) return guard.candidate(options);
  if (command === 'member-api') {
    return guard.memberApi({ commit: options.commit, requirePublic: options['require-public'], probe: options.probe });
  }
  return refuse(`Unknown or incomplete command: ${command ?? ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    for (const line of await main(process.argv.slice(2))) console.log(`[exposure guard] ${line}`);
  } catch (error) {
    const message = error instanceof ExposureRefusal ? error.message : `Check failed: ${error instanceof Error ? error.message : 'unknown error'}`;
    console.error(`[exposure guard] REFUSED. ${message}`);
    process.exit(1);
  }
}
