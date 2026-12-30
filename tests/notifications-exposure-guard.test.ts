import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  APPROVED,
  assertIsolatedRevision,
  assertPrivateProcessor,
  assertServiceTargets,
  createGuard,
  manifestDigests,
  servingRevisionNames,
} from '../scripts/notifications-exposure-guard.mjs';

const root = path.resolve(import.meta.dirname, '..');
const fixtures = path.join(root, 'tests', 'fixtures', 'notifications-cloud');
const SHA = 'a'.repeat(40);
const NEXT_SHA = 'b'.repeat(40);
const DIGEST = `sha256:${'1'.repeat(64)}`;
const NEXT_DIGEST = `sha256:${'2'.repeat(64)}`;
const SCHEDULER = 'notifications-scheduler@fyi-7fa4a.iam.gserviceaccount.com';
const PROCESSOR_REVISION = 'notifications-00001-old';
const API_REVISION = 'notifications-api-00001-old';

/* eslint-disable @typescript-eslint/no-explicit-any -- Cloud Run JSON is untyped here and in the guard. */
type Cloud = {
  calls: string[];
  images: Record<string, string>;
  services: Record<string, any>;
  revisions: Record<string, any>;
  policies: Record<string, { bindings: any[] }>;
  notOnMain?: boolean;
  listFails?: boolean;
  imageIgnoresMode?: boolean;
  exposeProcessorOnGrant?: boolean;
  nextMode?: Record<string, string>;
  nextDigest?: Record<string, string>;
};

const ready = [{ type: 'Ready', status: 'True' }];

function revision(name: string, service: string, mode: string, extra: Array<{ name: string; value: string }> = []) {
  return {
    metadata: { name, labels: { 'serving.knative.dev/service': service } },
    spec: {
      serviceAccountName: APPROVED.runtimeServiceAccount,
      containers: [
        {
          image: `${APPROVED.imageRepository}@${DIGEST}`,
          env: [{ name: 'NOTIFICATIONS_BUILD_SHA', value: SHA }, { name: 'NOTIFICATIONS_HTTP_MODE', value: mode }, ...extra],
        },
      ],
    },
    status: { imageDigest: `${APPROVED.imageRepository}@${DIGEST}`, conditions: ready },
  };
}

function service(name: string, serving: any) {
  return {
    metadata: { name, uid: `uid-${name}`, generation: 3, annotations: {} },
    spec: { traffic: [{ latestRevision: true, percent: 100 }], template: { spec: structuredClone(serving.spec) } },
    status: {
      observedGeneration: 3,
      url: `https://${name}-fake-uc.a.run.app`,
      conditions: ready,
      latestReadyRevisionName: serving.metadata.name,
      latestCreatedRevisionName: serving.metadata.name,
      traffic: [{ revisionName: serving.metadata.name, percent: 100, latestRevision: true }],
    },
  };
}

function cloud(change: (state: Cloud) => void = () => {}): Cloud {
  const processor = revision(PROCESSOR_REVISION, 'notifications', 'processor', [
    { name: 'NOTIFICATIONS_OIDC_AUDIENCE', value: 'https://notifications-fake-uc.a.run.app' },
    { name: 'NOTIFICATIONS_OIDC_EMAIL', value: SCHEDULER },
  ]);
  const api = revision(API_REVISION, 'notifications-api', 'member');
  const state: Cloud = {
    calls: [],
    images: { [SHA]: DIGEST, [NEXT_SHA]: NEXT_DIGEST },
    services: { notifications: service('notifications', processor), 'notifications-api': service('notifications-api', api) },
    revisions: { [PROCESSOR_REVISION]: processor, [API_REVISION]: api },
    policies: {
      notifications: { bindings: [{ role: 'roles/run.invoker', members: [`serviceAccount:${SCHEDULER}`] }] },
      'notifications-api': { bindings: [] },
    },
  };
  change(state);
  return state;
}

function setEnv(target: any, name: string, value: string | null) {
  const container = target.spec.containers[0];
  container.env = container.env.filter((item: { name: string }) => item.name !== name);
  if (value !== null) container.env.push({ name, value });
}

function addTagged(state: Cloud, mode: string) {
  const name = 'notifications-api-00000-tag';
  state.revisions[name] = revision(name, 'notifications-api', mode);
  state.services['notifications-api'].status.traffic.push({ revisionName: name, tag: 'preview', url: 'https://preview---x.a.run.app' });
}

/** Targets that must never receive public invocation, with the refusal each one must give. */
const INVALID_TARGETS: Array<[string, (state: Cloud) => void, RegExp]> = [
  ['the member API is missing', (s) => delete s.services['notifications-api'], /Command failed/],
  ['a serving revision has no mode', (s) => setEnv(s.revisions[API_REVISION], 'NOTIFICATIONS_HTTP_MODE', null), /NOTIFICATIONS_HTTP_MODE=member/],
  ['a serving revision runs combined mode', (s) => setEnv(s.revisions[API_REVISION], 'NOTIFICATIONS_HTTP_MODE', 'combined'), /not "combined"/],
  ['a serving revision runs processor mode', (s) => setEnv(s.revisions[API_REVISION], 'NOTIFICATIONS_HTTP_MODE', 'processor'), /not "processor"/],
  ['a tagged 0% revision is not in member mode', (s) => addTagged(s, 'processor'), /00000-tag.*not "processor"/],
  [
    'the next revision template is not in member mode',
    (s) => setEnv(s.services['notifications-api'].spec.template, 'NOTIFICATIONS_HTTP_MODE', 'combined'),
    /template.*not "combined"/,
  ],
  [
    'a rollout is still in progress',
    (s) => {
      s.services['notifications-api'].metadata.generation = 4;
    },
    /rollout is still in progress/,
  ],
  [
    'the image predates endpoint isolation',
    (s) => {
      s.imageIgnoresMode = true;
    },
    /must report mode "member"/,
  ],
  [
    'the running image is not the one pushed for its commit',
    (s) => {
      s.images[SHA] = NEXT_DIGEST;
    },
    /does not run the image pushed/,
  ],
  [
    'the build commit is not on main',
    (s) => {
      s.notOnMain = true;
    },
    /not on origin\/main/,
  ],
  ['the processor is already public', (s) => s.policies.notifications!.bindings.push({ role: 'roles/run.invoker', members: ['allUsers'] }), /must stay private/],
  [
    'the processor has its invoker check disabled',
    (s) => {
      s.services.notifications.metadata.annotations['run.googleapis.com/invoker-iam-disabled'] = 'true';
    },
    /invoker IAM check disabled/,
  ],
  [
    'both names resolve to one service',
    (s) => {
      s.services['notifications-api'].metadata.uid = s.services.notifications.metadata.uid;
    },
    /same Cloud Run service/,
  ],
];

describe('notification exposure guard rules', () => {
  function guardFor(state: Cloud) {
    const urls: string[] = [];
    const guard = createGuard({
      gcloud: (args) => {
        if (args[0] === 'auth') return 'fake-token\n';
        const found = args[2] === 'get-iam-policy' ? state.policies[args[3]!] : args[1] === 'revisions' ? state.revisions[args[3]!] : state.services[args[3]!];
        if (!found) throw new Error('Command failed: not found');
        return JSON.stringify(found);
      },
      git: () => !state.notOnMain,
      fetch: (async (input: string, init: RequestInit) => {
        urls.push(input);
        const url = new URL(input);
        if (url.hostname.endsWith('docker.pkg.dev')) {
          return new Response(JSON.stringify({ manifests: [{ digest: state.images[url.pathname.split('/').at(-1)!], platform: { os: 'linux' } }] }));
        }
        expect(new Headers(init.headers).has('authorization')).toBe(false);
        if (url.pathname === '/health') {
          const mode = state.imageIgnoresMode ? {} : { mode: 'member' };
          return new Response(JSON.stringify({ ok: true, commit: SHA, revision: API_REVISION, ...mode }));
        }
        const testPush = url.pathname.includes('test-push');
        return new Response(JSON.stringify({ error: testPush ? 'unauthenticated' : 'not found' }), { status: testPush ? 401 : 404 });
      }) as typeof fetch,
    });
    return { guard, urls };
  }

  it('accepts only the two approved, different service names', () => {
    expect(() => assertServiceTargets({ processor: 'notifications', api: 'notifications-api' })).not.toThrow();
    for (const [processor, api] of [
      ['notifications', 'notifications'],
      ['notifications-api', 'notifications-api'],
      ['notifications', ' Notifications '],
      ['notifications-api', 'notifications'],
      ['notifications', 'mcp'],
      ['notifications', ''],
      ['', ''],
    ] as const) {
      expect(() => assertServiceTargets({ processor, api }), `${processor} / ${api}`).toThrow();
    }
  });

  it('accepts the approved member API and probes it before it is public', async () => {
    const { guard, urls } = guardFor(cloud());
    const report = await guard.memberApi({ probe: 'identity' });
    expect(report.join('\n')).toContain('Live probe passed');
    expect(urls.filter((url) => url.endsWith('/v1/tick')).length).toBeGreaterThan(0);
  });

  it.each(INVALID_TARGETS)('refuses when %s', async (_label, change, message) => {
    await expect(guardFor(cloud(change)).guard.memberApi({ probe: 'identity' })).rejects.toThrow(message);
  });

  it('refuses any public binding other than allUsers on the invoker role', async () => {
    for (const binding of [
      { role: 'roles/run.invoker', members: ['allAuthenticatedUsers'] },
      { role: 'roles/run.admin', members: ['allUsers'] },
      { role: 'roles/run.invoker', members: ['allUsers'], condition: { expression: 'true' } },
    ]) {
      const state = cloud((s) => s.policies['notifications-api']!.bindings.push(binding));
      await expect(guardFor(state).guard.memberApi()).rejects.toThrow(/public binding other than allUsers/);
      expect(() => assertPrivateProcessor(state.services.notifications, { bindings: [binding] })).toThrow(/must stay private/);
    }
  });

  it('requires one serving revision for a live probe and the public binding when asked', async () => {
    await expect(guardFor(cloud((s) => addTagged(s, 'member'))).guard.memberApi({ probe: 'identity' })).rejects.toThrow(/exactly one/);
    await expect(guardFor(cloud()).guard.memberApi({ requirePublic: true })).rejects.toThrow(/expected allUsers/);
  });

  it('refuses revisions with overridden entry points, sidecars, test auth, or another identity', () => {
    const check = (change: (target: any) => void) => () => {
      const target = revision(API_REVISION, 'notifications-api', 'member');
      change(target);
      return assertIsolatedRevision(target, { service: 'notifications-api', mode: 'member', commit: SHA });
    };
    expect(check(() => {})()).toEqual({ name: API_REVISION, commit: SHA, digest: DIGEST });
    expect(check((r) => (r.spec.containers[0].args = ['dist/other.js']))).toThrow(/entry point/);
    expect(check((r) => r.spec.containers.push({ image: 'x' }))).toThrow(/exactly one container/);
    expect(check((r) => setEnv(r, 'NOTIFICATIONS_AUTH_MODE', 'test'))).toThrow(/NOTIFICATIONS_AUTH_MODE/);
    expect(check((r) => (r.spec.serviceAccountName = 'other@example.com'))).toThrow(/service account/);
    expect(check((r) => (r.status.imageDigest = `docker.io/other/image@${DIGEST}`))).toThrow(/does not run a digest/);
    expect(check((r) => setEnv(r, 'NOTIFICATIONS_BUILD_SHA', NEXT_SHA))).toThrow(/was built from/);
    expect(check((r) => r.spec.containers[0].env.push({ name: 'NOTIFICATIONS_HTTP_MODE', value: 'processor' }))).toThrow(/more than once/);
    expect(check((r) => (r.metadata.labels['serving.knative.dev/service'] = 'notifications'))).toThrow(/does not belong/);
  });

  it('requires the scheduler identity on every processor revision', async () => {
    expect((await guardFor(cloud()).guard.processor({ requireMode: true, commit: SHA })).join()).toContain('serves only processor mode');
    for (const name of ['NOTIFICATIONS_OIDC_AUDIENCE', 'NOTIFICATIONS_OIDC_EMAIL']) {
      const state = cloud((s) => setEnv(s.revisions[PROCESSOR_REVISION], name, null));
      await expect(guardFor(state).guard.processor({ requireMode: true })).rejects.toThrow(/OIDC audience or service account/);
    }
  });

  it('counts tagged and pinned revisions as serving, and matches digests through an image index', () => {
    const state = cloud((s) => addTagged(s, 'member'));
    state.services['notifications-api'].spec.traffic = [{ revisionName: 'notifications-api-00009-pin', percent: 100 }];
    expect(servingRevisionNames(state.services['notifications-api'])).toEqual([
      'notifications-api-00000-tag',
      API_REVISION,
      'notifications-api-00009-pin',
    ]);
    const digests = manifestDigests(
      JSON.stringify({ manifests: [{ digest: DIGEST, platform: { os: 'linux' } }, { digest: NEXT_DIGEST, platform: { os: 'unknown' } }] }),
    );
    expect(digests).toContain(DIGEST);
    expect(digests).not.toContain(NEXT_DIGEST);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The real setup script and the real deploy step, run against a fake gcloud

const windows = process.platform === 'win32';
const bash = windows ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/bash';
const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0'], { shell: windows }).status === 0;
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fakeCloud(initial: Cloud) {
  const directory = mkdtempSync(path.join(tmpdir(), 'notifications-cloud-'));
  directories.push(directory);
  const stateFile = path.join(directory, 'state.json');
  writeFileSync(stateFile, JSON.stringify(initial));
  const tool = (name: string, posix: string, cmd: string) => {
    writeFileSync(path.join(directory, name), `#!/bin/sh\n${posix}\n`);
    chmodSync(path.join(directory, name), 0o755);
    if (windows) writeFileSync(path.join(directory, `${name}.cmd`), `@echo off\r\n${cmd}\r\n`);
  };
  const gcloud = path.join(fixtures, 'fake-gcloud.mjs').replaceAll('\\', '/');
  tool('gcloud', `exec node "${gcloud}" "$@"`, `node "${gcloud}" %*`);
  tool('git', `exit ${initial.notOnMain ? 1 : 0}`, `exit /b ${initial.notOnMain ? 1 : 0}`);
  const { PATH, Path, ...inherited } = process.env;
  const env = {
    ...inherited,
    PATH: `${directory}${path.delimiter}${PATH ?? Path ?? ''}`,
    FAKE_CLOUD_STATE: stateFile,
    NODE_OPTIONS: `--import ${pathToFileURL(path.join(fixtures, 'fake-fetch.mjs')).href}`,
  };
  return { directory, env, read: () => JSON.parse(readFileSync(stateFile, 'utf8')) as Cloud };
}

const READ_ONLY = /^(auth print-|projects describe|run services (describe|list|get-iam-policy)|run revisions describe|\S+ .*\bdescribe\b)/;
const mutations = (state: Cloud) => state.calls.filter((call) => !READ_ONLY.test(call));
const publicGrants = (state: Cloud) => state.calls.filter((call) => /add-iam-policy-binding/.test(call) && /allUsers|allAuthenticatedUsers/.test(call));
const isPublic = (state: Cloud, name: string) => JSON.stringify(state.policies[name]).includes('"allUsers"');

describe('setup-notifications-wif.ps1 public invocation provisioning', () => {
  it('has PowerShell available wherever this is the authoritative run', () => {
    if (process.env.CI) expect(hasPwsh).toBe(true);
  });

  function setup(initial: Cloud, args: string[]) {
    const fake = fakeCloud(initial);
    const run = () => {
      const result = spawnSync(
        'pwsh',
        ['-NoProfile', '-NonInteractive', '-File', path.join(root, 'scripts', 'setup-notifications-wif.ps1'), '-SkipGitHubVariables', ...args],
        { env: fake.env, encoding: 'utf8' },
      );
      return { status: result.status, output: `${result.stdout}${result.stderr}`.replace(/\s+/g, ' ') };
    };
    return { run, read: fake.read };
  }
  const APPROVE = ['-AllowMemberApiPublicInvoker', '-Confirm:$false'];

  it.skipIf(!hasPwsh)(
    'grants allUsers only on the member API, and a second run grants nothing new',
    () => {
      const { run, read } = setup(cloud(), APPROVE);
      const first = run();
      expect(first.output).toContain('is the only public notification service');
      expect(first.status).toBe(0);
      const after = read();
      expect(publicGrants(after)).toEqual([expect.stringContaining('run services add-iam-policy-binding notifications-api')]);
      expect(isPublic(after, 'notifications-api')).toBe(true);
      expect(isPublic(after, 'notifications')).toBe(false);
      expect(after.calls.at(-1)).not.toContain('resume');

      const second = run();
      expect(second.status).toBe(0);
      const repeated = read();
      expect(publicGrants(repeated)).toHaveLength(1);
      expect(repeated.policies).toEqual(after.policies);
    },
    180_000,
  );

  it.skipIf(!hasPwsh).each(INVALID_TARGETS)(
    'changes nothing when %s',
    (_label, change, message) => {
      const { run, read } = setup(cloud(change), APPROVE);
      const before = read();
      const result = run();
      expect(result.status).not.toBe(0);
      expect(result.output).toMatch(message);
      expect(result.output).toContain('Notification exposure check refused');
      const after = read();
      expect(mutations(after)).toEqual([]);
      expect(after.policies).toEqual(before.policies);
    },
    60_000,
  );

  it.skipIf(!hasPwsh)(
    'rejects matching or swapped service names before reading the cloud',
    () => {
      for (const names of [
        ['-ServiceName', 'notifications', '-ApiServiceName', 'notifications'],
        ['-ServiceName', 'notifications-api', '-ApiServiceName', 'notifications-api'],
        ['-ServiceName', 'notifications-api', '-ApiServiceName', 'notifications'],
      ]) {
        const { run, read } = setup(cloud(), [...names, ...APPROVE]);
        expect(run().status).not.toBe(0);
        expect(read().calls).toEqual([]);
      }
    },
    60_000,
  );

  it.skipIf(!hasPwsh)(
    'removes its own grant and fails when the processor is no longer private afterward',
    () => {
      const { run, read } = setup(
        cloud((s) => {
          s.exposeProcessorOnGrant = true;
        }),
        APPROVE,
      );
      const result = run();
      expect(result.status).not.toBe(0);
      expect(result.output).toContain('must stay private');
      expect(isPublic(read(), 'notifications-api')).toBe(false);
    },
    120_000,
  );

  it.skipIf(!hasPwsh)(
    'grants nothing without the approval switch, and -WhatIf only checks',
    () => {
      const plain = setup(cloud(), ['-Confirm:$false']);
      expect(plain.run().status).toBe(0);
      expect(publicGrants(plain.read())).toEqual([]);

      const whatIf = setup(cloud(), ['-AllowMemberApiPublicInvoker', '-WhatIf']);
      const result = whatIf.run();
      expect(result.output).toContain('Live probe passed');
      expect(result.status).toBe(0);
      expect(mutations(whatIf.read())).toEqual([]);
    },
    120_000,
  );
});

describe('firebase-notifications.yml deploy step', () => {
  const workflow = parse(readFileSync(path.join(root, '.github', 'workflows', 'firebase-notifications.yml'), 'utf8')) as any;
  const steps = workflow.jobs.deploy.steps as Array<{ name?: string; run?: string }>;
  const script = steps.find((step) => step.name === 'Deploy Cloud Run')!.run!;

  function deploy(initial: Cloud, env: Record<string, string> = {}) {
    const fake = fakeCloud(initial);
    const output = path.join(fake.directory, 'output');
    writeFileSync(output, '');
    // Git Bash puts its own git first, so the fake tools are added again inside the shell.
    const fakePath = windows ? '$(cygpath -u "$FAKE_BIN")' : '$FAKE_BIN';
    const step = script.replaceAll('${{ steps.image.outputs.image }}', `${APPROVED.imageRepository}:${NEXT_SHA}`);
    const result = spawnSync(bash, ['-c', `export PATH="${fakePath}:$PATH"\n${step}`], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...fake.env,
        ...workflow.env,
        FAKE_BIN: fake.directory,
        GITHUB_SHA: NEXT_SHA,
        GITHUB_OUTPUT: output,
        NOTIFICATIONS_RUNTIME_SERVICE_ACCOUNT: APPROVED.runtimeServiceAccount,
        NOTIFICATIONS_SCHEDULER_SERVICE_ACCOUNT: SCHEDULER,
        ...env,
      },
    });
    const state = fake.read();
    return {
      status: result.status,
      log: `${result.stdout}${result.stderr}`,
      deployed: readFileSync(output, 'utf8').includes('deployed=true'),
      state,
      serving: (name: string) => {
        const name_ = state.services[name].status.traffic[0].revisionName as string;
        return Object.fromEntries(state.revisions[name_].spec.containers[0].env.map((item: any) => [item.name, item.value])) as Record<string, string>;
      },
    };
  }
  const publicApi = (s: Cloud) => s.policies['notifications-api']!.bindings.push({ role: 'roles/run.invoker', members: ['allUsers'] });

  it.skipIf(!existsSync(bash))(
    'creates the member API private on the first deploy',
    () => {
      const result = deploy(cloud((s) => delete s.services['notifications-api']));
      expect(result.log).toContain('Live probe skipped');
      expect(result).toMatchObject({ status: 0, deployed: true });
      expect(result.state.policies['notifications-api']).toEqual({ bindings: [] });
      expect(result.serving('notifications-api')).toMatchObject({ NOTIFICATIONS_HTTP_MODE: 'member', NOTIFICATIONS_DRY_RUN: 'true' });
      expect(result.serving('notifications')).toMatchObject({ NOTIFICATIONS_HTTP_MODE: 'processor', NOTIFICATIONS_OIDC_EMAIL: SCHEDULER });
      expect(publicGrants(result.state)).toEqual([]);
    },
    60_000,
  );

  it.skipIf(!existsSync(bash))(
    'checks a new revision before a public member API serves it, then follows the latest revision again',
    () => {
      const result = deploy(cloud(publicApi), { NOTIFICATIONS_KILL_SWITCH: 'true' });
      expect(result.log).toContain('Live probe passed');
      expect(result).toMatchObject({ status: 0, deployed: true });
      const { calls } = result.state;
      const at = (pattern: RegExp) => calls.findIndex((call) => pattern.test(call));
      expect(at(/^run deploy notifications-api .*--no-traffic/)).toBeGreaterThan(0);
      expect(at(/^run revisions describe notifications-api-/)).toBeGreaterThan(at(/^run deploy notifications-api/));
      expect(at(/^run services update-traffic notifications-api/)).toBeGreaterThan(at(/^run revisions describe notifications-api-/));
      expect(result.state.services['notifications-api'].spec.traffic).toEqual([{ latestRevision: true, percent: 100 }]);
      for (const name of ['notifications', 'notifications-api']) {
        expect(result.serving(name)).toMatchObject({ NOTIFICATIONS_KILL_SWITCH: 'true', NOTIFICATIONS_BUILD_SHA: NEXT_SHA });
      }
    },
    60_000,
  );

  it.skipIf(!existsSync(bash)).each([
    [
      'the new revision is not in member mode',
      (s: Cloud) => {
        s.nextMode = { 'notifications-api': 'processor' };
      },
      /NOTIFICATIONS_HTTP_MODE=member, not "processor"/,
    ],
    [
      'the new revision does not run this commit’s image',
      (s: Cloud) => {
        s.nextDigest = { 'notifications-api': DIGEST };
      },
      /does not run the image pushed/,
    ],
  ])(
    'leaves public traffic on the previous revision when %s',
    (_label, change, message) => {
      const result = deploy(
        cloud((s) => {
          publicApi(s);
          change(s);
        }),
      );
      expect(result.status).not.toBe(0);
      expect(result.log).toMatch(message);
      expect(result.deployed).toBe(false);
      expect(result.state.calls.some((call) => /^run deploy notifications-api .*--no-traffic/.test(call))).toBe(true);
      expect(result.state.calls.some((call) => call.startsWith('run services update-traffic'))).toBe(false);
      expect(result.state.services['notifications-api'].status.traffic[0].revisionName).toBe(API_REVISION);
      expect(result.serving('notifications-api').NOTIFICATIONS_HTTP_MODE).toBe('member');
    },
    60_000,
  );

  it.skipIf(!existsSync(bash))(
    'stops before the member API when the processor is public, its mode is wrong, or services cannot be listed',
    () => {
      for (const [change, message] of [
        [(s: Cloud) => void s.policies.notifications!.bindings.push({ role: 'roles/run.invoker', members: ['allUsers'] }), /must stay private/],
        [(s: Cloud) => void (s.nextMode = { notifications: 'combined' }), /NOTIFICATIONS_HTTP_MODE=processor, not "combined"/],
        [(s: Cloud) => void (s.listFails = true), /serves only processor mode/],
      ] as const) {
        const result = deploy(cloud(change));
        expect(result.status).not.toBe(0);
        expect(result.log).toMatch(message);
        expect(result.deployed).toBe(false);
        expect(result.state.calls.some((call) => call.startsWith('run deploy notifications-api'))).toBe(false);
      }
    },
    90_000,
  );

  it.skipIf(!existsSync(bash))(
    'changes nothing when the configured service names match',
    () => {
      const result = deploy(cloud(), { NOTIFICATIONS_API_SERVICE: 'notifications' });
      expect(result.status).not.toBe(0);
      expect(result.state.calls).toEqual([]);
    },
    30_000,
  );

  it('proves isolation on the built image before pushing it, and on every pull request', () => {
    const build = steps.find((step) => step.name === 'Build and push container')!.run!;
    expect(build.indexOf('notifications-image-isolation.mjs')).toBeGreaterThan(build.indexOf('docker build'));
    expect(build.indexOf('docker push')).toBeGreaterThan(build.indexOf('notifications-image-isolation.mjs'));
    expect(readFileSync(path.join(root, '.github', 'workflows', 'verify.yml'), 'utf8')).toContain(
      'node scripts/notifications-image-isolation.mjs "notifications-pr-verify:${GITHUB_SHA}"',
    );
  });
});
