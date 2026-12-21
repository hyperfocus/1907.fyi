import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// Guards the CI/CD execution rules documented in docs/DEPLOYMENT.md ("Workflow execution matrix").
// The workflows are parsed as YAML and their job conditions are evaluated against simulated events and job results,
// using GitHub's rules for needs, skipped jobs and status functions. Text checks cover step order inside jobs.

const root = path.resolve(import.meta.dirname, '..');
// Normalise line endings so checks behave the same on Windows checkouts (autocrlf) and Linux CI.
const read = (name: string) =>
  readFileSync(path.join(root, '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');

const ci = read('ci.yml');
const verify = read('verify.yml');
const hosting = read('firebase-hosting.yml');
const deployFirestore = read('deploy-firestore.yml');
const notifications = read('firebase-notifications.yml');

/** Text of one top-level job, from its key to the next job key. */
function jobSlice(workflow: string, job: string): string {
  const start = workflow.indexOf(`\n  ${job}:\n`);
  if (start < 0) throw new Error(`job ${job} not found`);
  const next = workflow.slice(start + 1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
}

/** Text of one step, from its name to the next step. */
function stepSlice(job: string, name: string): string {
  const start = job.indexOf(`- name: ${name}\n`);
  if (start < 0) throw new Error(`step ${name} not found`);
  const next = job.indexOf('\n      - name: ', start + 1);
  return next < 0 ? job.slice(start) : job.slice(start, next);
}

// ---------------------------------------------------------------------------------------------------------------
// Expression and job-graph simulation

type Result = 'success' | 'failure' | 'cancelled' | 'skipped';
type Outcome = { result?: Exclude<Result, 'skipped'>; outputs?: Record<string, string> };
type Context = {
  github: Record<string, unknown>;
  inputs?: Record<string, unknown>;
  vars?: Record<string, string>;
};

const STATUS_FUNCTION = /\b(success|failure|cancelled|always)\(\)/;

/** Evaluates the GitHub expression subset these workflows use (contexts, ==, !=, &&, ||, !, format, status checks). */
function evaluate(expression: string, scope: Record<string, unknown>, status: Record<string, () => boolean>): unknown {
  const body = expression
    .trim()
    .replace(/^\$\{\{\s*/, '')
    .replace(/\s*\}\}$/, '')
    .replace(/!=/g, '!==')
    .replace(/([^=!])==([^=])/g, '$1===$2')
    .replace(/\b(github|needs|inputs|vars)((?:\.[A-Za-z_][A-Za-z0-9_-]*)+)/g, (_match, base: string, chain: string) =>
      `${base}${chain
        .split('.')
        .slice(1)
        .map((segment) => `?.[${JSON.stringify(segment)}]`)
        .join('')}`,
    );
  const format = (template: string, ...args: unknown[]) =>
    template.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)]));
  return new Function('github', 'needs', 'inputs', 'vars', 'format', 'success', 'failure', 'cancelled', 'always', `return (${body});`)(
    scope.github,
    scope.needs,
    scope.inputs ?? {},
    // GitHub reads an unset repository variable as an empty string.
    new Proxy((scope.vars ?? {}) as Record<string, string>, { get: (target, key: string) => target[key] ?? '' }),
    format,
    status.success,
    status.failure,
    status.cancelled,
    status.always,
  );
}

type Job = { needs?: string | string[]; if?: string };

function needsOf(job: Job): string[] {
  return job.needs === undefined ? [] : Array.isArray(job.needs) ? job.needs : [job.needs];
}

/**
 * Runs a workflow's job graph. A job whose condition has no status function gets GitHub's implicit success(),
 * which is false if any job it depends on, directly or transitively, did not succeed (a skipped job included).
 */
function simulate(workflowText: string, context: Context, outcomes: Record<string, Outcome> = {}) {
  const jobs = (parse(workflowText) as { jobs: Record<string, Job> }).jobs;
  const results: Record<string, { result: Result; outputs: Record<string, string> }> = {};
  const ancestors = (name: string): string[] =>
    needsOf(jobs[name]).flatMap((need) => [need, ...ancestors(need)]);
  const pending = Object.keys(jobs);
  while (pending.length > 0) {
    const index = pending.findIndex((name) => needsOf(jobs[name]).every((need) => need in results));
    if (index < 0) throw new Error('cyclic or unknown needs');
    const [name] = pending.splice(index, 1);
    const job = jobs[name];
    const needs = Object.fromEntries(needsOf(job).map((need) => [need, results[need]]));
    const upstream = ancestors(name).map((need) => results[need].result);
    const status = {
      success: () => upstream.every((result) => result === 'success'),
      failure: () => upstream.some((result) => result === 'failure'),
      cancelled: () => false,
      always: () => true,
    };
    const condition = job.if === undefined ? 'success()' : String(job.if);
    const expression = STATUS_FUNCTION.test(condition) ? condition : `success() && (${condition.replace(/^\$\{\{|\}\}\s*$/g, '')})`;
    const runs = Boolean(evaluate(expression, { ...context, needs }, status));
    const outcome = outcomes[name] ?? {};
    results[name] = runs
      ? { result: outcome.result ?? 'success', outputs: outcome.result && outcome.result !== 'success' ? {} : outcome.outputs ?? {} }
      : { result: 'skipped', outputs: {} };
  }
  return Object.fromEntries(Object.entries(results).map(([name, value]) => [name, value.result]));
}

const repository = 'hyperfocus/1907.fyi';
const deployVars = {
  GCP_WORKLOAD_IDENTITY_PROVIDER: 'projects/314903008502/locations/global/workloadIdentityPools/github-actions/providers/github',
  FIREBASE_DEPLOY_SERVICE_ACCOUNT: 'firebase-hosting-deploy@fyi-7fa4a.iam.gserviceaccount.com',
  GCP_FIRESTORE_WORKLOAD_IDENTITY_PROVIDER: 'projects/314903008502/locations/global/workloadIdentityPools/github-actions-firestore/providers/github-firestore',
  FIREBASE_FIRESTORE_DEPLOY_SERVICE_ACCOUNT: 'firebase-firestore-deploy@fyi-7fa4a.iam.gserviceaccount.com',
};

const pullRequest = (headRepository = repository): Context => ({
  github: {
    event_name: 'pull_request',
    base_ref: 'main',
    ref: 'refs/pull/32/merge',
    repository,
    run_id: 500,
    event: { number: 32, pull_request: { number: 32, head: { repo: { full_name: headRepository } } } },
  },
  vars: deployVars,
});
const mainPush: Context = {
  github: { event_name: 'push', base_ref: '', ref: 'refs/heads/main', repository, run_id: 600, event: {} },
  vars: deployVars,
};
const dispatch = (recovery: string, confirm = '', ref = 'refs/heads/main'): Context => ({
  github: { event_name: 'workflow_dispatch', base_ref: '', ref, repository, run_id: 700, event: {} },
  inputs: { recovery, confirm_rebuild: confirm },
  vars: deployVars,
});

const releaseOutcomes = (overrides: Record<string, Outcome> = {}): Record<string, Outcome> => ({
  'release-gate': { outputs: { fresh: 'true' } },
  firestore: { outputs: { deployed: 'true' } },
  ...overrides,
});

const deployJobs = ['promote', 'firestore', 'production'];

// ---------------------------------------------------------------------------------------------------------------

describe('one authoritative verification per change', () => {
  it('verifies a pull request into main once and deploys only its preview', () => {
    const run = simulate(hosting, pullRequest(), releaseOutcomes());
    expect(run.verify).toBe('success');
    expect(run.preview).toBe('success');
    for (const job of ['recovery-request', 'release-gate', ...deployJobs]) expect(run[job]).toBe('skipped');
  });

  it('verifies a fork pull request without a preview or any deploy credentials', () => {
    const run = simulate(hosting, pullRequest('someone/1907.fyi'), releaseOutcomes());
    expect(run.verify).toBe('success');
    for (const job of ['preview', 'release-gate', ...deployJobs]) expect(run[job]).toBe('skipped');
  });

  it('skips a develop push that an open pull request verifies, and verifies one without a pull request', () => {
    const develop: Context = { github: { event_name: 'push', ref: 'refs/heads/develop', repository } };
    expect(simulate(ci, develop, { route: { outputs: { verify: 'false' } } }).verify).toBe('skipped');
    expect(simulate(ci, develop, { route: { outputs: { verify: 'true' } } }).verify).toBe('success');
  });

  it('fails safe: verifies the push when routing fails', () => {
    const develop: Context = { github: { event_name: 'push', ref: 'refs/heads/develop', repository } };
    expect(simulate(ci, develop, { route: { result: 'failure' } }).verify).toBe('success');
  });

  it('runs one full verification per pull request update and none after the merge', () => {
    const updates = 3;
    let fullRuns = 0;
    for (let update = 0; update < updates; update += 1) {
      const push = simulate(ci, { github: { event_name: 'push', ref: 'refs/heads/develop', repository } }, { route: { outputs: { verify: 'false' } } });
      const pr = simulate(hosting, pullRequest(), releaseOutcomes());
      fullRuns += Number(push.verify === 'success') + Number(pr.verify === 'success');
    }
    const merge = simulate(hosting, mainPush, releaseOutcomes());
    fullRuns += Number(merge.verify === 'success');
    // The previous workflows ran 2 per update (develop push + pull request) and 1 after the merge: 7 here.
    expect(fullRuns).toBe(updates);
  });

  it('keeps ci.yml off pull requests into main, and the Hosting workflow on them', () => {
    const triggers = (text: string) => (parse(text) as { on: Record<string, { branches?: string[]; 'branches-ignore'?: string[] }> }).on;
    expect(triggers(ci).push.branches).toEqual(['develop']);
    expect(triggers(ci).pull_request['branches-ignore']).toEqual(['main']);
    expect(triggers(hosting).pull_request.branches).toEqual(['main']);
    expect(triggers(hosting).push.branches).toEqual(['main']);
    expect(Object.keys(triggers(hosting)).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch']);
  });
});

describe('merge into main promotes the verified artifact', () => {
  it('runs no verification and no build, then promotes, deploys Firestore, then Hosting', () => {
    const run = simulate(hosting, mainPush, releaseOutcomes());
    expect(run.verify).toBe('skipped');
    expect(run.preview).toBe('skipped');
    expect(run['release-gate']).toBe('success');
    for (const job of deployJobs) expect(run[job]).toBe('success');
    const promote = jobSlice(hosting, 'promote');
    expect(promote).not.toMatch(/npm (ci|run build|test)/);
    expect(promote).toContain('node scripts/release-provenance.mjs promote --source "${SOURCE}"');
    expect(promote).toContain("'pull-request'");
    expect(promote).not.toContain('id-token');
  });

  it('blocks Firestore and Hosting when promotion refuses the artifact', () => {
    const run = simulate(hosting, mainPush, releaseOutcomes({ promote: { result: 'failure' } }));
    expect(run.firestore).toBe('skipped');
    expect(run.production).toBe('skipped');
  });

  it('blocks Hosting when the Firestore deploy fails', () => {
    const run = simulate(hosting, mainPush, releaseOutcomes({ firestore: { result: 'failure' } }));
    expect(run.production).toBe('skipped');
  });

  it('blocks Hosting when the Firestore workflow succeeds without deploying', () => {
    const run = simulate(hosting, mainPush, releaseOutcomes({ firestore: { outputs: {} } }));
    expect(run.firestore).toBe('success');
    expect(run.production).toBe('skipped');
    expect(deployFirestore).toContain('deployed: ${{ steps.deploy.outputs.deployed }}');
    expect(stepSlice(deployFirestore, 'Deploy Firestore rules and indexes')).toMatch(/--non-interactive\n\s+echo "deployed=true" >> "\$\{GITHUB_OUTPUT\}"/);
  });

  it('skips the whole release when the commit is no longer the main tip', () => {
    const run = simulate(hosting, mainPush, releaseOutcomes({ 'release-gate': { outputs: { fresh: 'false' } } }));
    for (const job of deployJobs) expect(run[job]).toBe('skipped');
  });

  it('deploys nothing when the main tip cannot be resolved', () => {
    const run = simulate(hosting, mainPush, releaseOutcomes({ 'release-gate': { result: 'failure' } }));
    for (const job of deployJobs) expect(run[job]).toBe('skipped');
  });

  it('deploys nothing when deploy identities are not configured', () => {
    const run = simulate(hosting, { ...mainPush, vars: {} }, releaseOutcomes());
    for (const job of ['release-gate', ...deployJobs]) expect(run[job]).toBe('skipped');
  });

  it('keeps 30-day pull request artifacts and 1-day recovery artifacts', () => {
    expect(jobSlice(hosting, 'verify')).toContain("artifact_retention_days: ${{ github.event_name == 'pull_request' && 30 || 1 }}");
    expect(verify).toContain('retention-days: ${{ inputs.artifact_retention_days }}');
    expect(verify).toContain('name: site-release');
    expect(verify).toContain('if-no-files-found: error');
  });

  it('deploys preview and production only from checked release bundles', () => {
    expect(stepSlice(jobSlice(hosting, 'preview'), 'Unpack the verified build')).toContain('release-provenance.mjs unpack --bundle release --out dist');
    const production = jobSlice(hosting, 'production');
    expect(stepSlice(production, 'Unpack exactly the promoted archive')).toContain('--expect-sha256 "${PROMOTED_SHA256}"');
    expect(production).toContain('PROMOTED_SHA256: ${{ needs.promote.outputs.dist_sha256 }}');
    expect(production).toContain('name: verified-release');
    expect(production).not.toMatch(/npm (ci|run build)/);
    expect(hosting).not.toContain('name: site-dist');
  });
});

describe('manual recovery on main', () => {
  it('retries promotion of the verified artifact by default', () => {
    const run = simulate(hosting, dispatch('promote-verified-artifact'), releaseOutcomes());
    expect(run['recovery-request']).toBe('skipped');
    expect(run.verify).toBe('skipped');
    for (const job of deployJobs) expect(run[job]).toBe('success');
  });

  it('rebuilds and fully verifies main only with the typed confirmation, then deploys that run’s build', () => {
    const run = simulate(hosting, dispatch('rebuild-and-verify', 'rebuild main'), releaseOutcomes());
    expect(run['recovery-request']).toBe('success');
    expect(run.verify).toBe('success');
    for (const job of deployJobs) expect(run[job]).toBe('success');
    expect(jobSlice(hosting, 'promote')).toContain("inputs.recovery == 'rebuild-and-verify' && 'same-run'");
  });

  it('runs nothing when the confirmation is missing or wrong', () => {
    const run = simulate(hosting, dispatch('rebuild-and-verify', 'yes'), releaseOutcomes({ 'recovery-request': { result: 'failure' } }));
    expect(run.verify).toBe('skipped');
    for (const job of ['release-gate', ...deployJobs]) expect(run[job]).toBe('skipped');
    const step = stepSlice(jobSlice(hosting, 'recovery-request'), 'Require the typed confirmation on main');
    expect(step).toContain('"${CONFIRMATION}" != "rebuild main"');
    expect(step).toContain('"${RUN_REF}" != "refs/heads/main"');
  });

  it('deploys nothing when the rebuild verification fails', () => {
    const run = simulate(hosting, dispatch('rebuild-and-verify', 'rebuild main'), releaseOutcomes({ verify: { result: 'failure' } }));
    for (const job of ['release-gate', ...deployJobs]) expect(run[job]).toBe('skipped');
  });
});

describe('conditional testing inside verify.yml', () => {
  const event: Context = { github: { event_name: 'pull_request' } };

  it('skips only rules and browser for a docs-only pull request', () => {
    const run = simulate(verify, event, { changes: { outputs: { scope: 'docs-only' } } });
    expect(run.static).toBe('success');
    expect(run.rules).toBe('skipped');
    expect(run.browser).toBe('skipped');
    expect(run.verify).toBe('success');
  });

  it('runs everything for a full classification or a failed classifier', () => {
    const outcomes: Outcome[] = [{ outputs: { scope: 'full' } }, { result: 'failure' }, { outputs: {} }];
    for (const outcome of outcomes) {
      const run = simulate(verify, event, { changes: outcome });
      expect(run.static).toBe('success');
      expect(run.rules).toBe('success');
      expect(run.browser).toBe('success');
    }
  });

  const bash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/bash';
  const aggregate = (env: Record<string, string>) => {
    const script = (parse(verify) as { jobs: { verify: { steps: Array<{ run: string }> } } }).jobs.verify.steps[0].run;
    try {
      execFileSync(bash, ['-c', script], { env: { ...process.env, ...env }, stdio: 'pipe' });
      return 'pass';
    } catch {
      return 'fail';
    }
  };
  const results = (changes: string, scope: string, staticResult: string, rules: string, browser: string) =>
    aggregate({ CHANGES_RESULT: changes, SCOPE: scope, STATIC_RESULT: staticResult, RULES_RESULT: rules, BROWSER_RESULT: browser });

  it.skipIf(!existsSync(bash))('aggregate passes only when every applicable job passed', () => {
    expect(results('success', 'full', 'success', 'success', 'success')).toBe('pass');
    expect(results('success', 'docs-only', 'success', 'skipped', 'skipped')).toBe('pass');
    expect(results('success', 'full', 'success', 'skipped', 'success')).toBe('fail');
    expect(results('success', 'full', 'success', 'success', 'failure')).toBe('fail');
    expect(results('success', 'docs-only', 'failure', 'skipped', 'skipped')).toBe('fail');
    expect(results('success', 'docs-only', 'success', 'failure', 'skipped')).toBe('fail');
    expect(results('success', 'docs-only', 'success', 'cancelled', 'skipped')).toBe('fail');
    // A failed classifier never makes skipped suites acceptable.
    expect(results('failure', '', 'success', 'skipped', 'skipped')).toBe('fail');
    expect(results('failure', 'docs-only', 'success', 'skipped', 'skipped')).toBe('fail');
    expect(results('success', 'full', 'cancelled', 'success', 'success')).toBe('fail');
  });

  it('records provenance from the deploy build after every static check', () => {
    const staticJob = jobSlice(verify, 'static');
    const order = ['npm run check', 'npm run lint', 'npm test', 'npm ci && npm test', '--mode unconfigured', '--mode configured', '--mode deploy', 'npm run test:links', 'release-provenance.mjs record'];
    const positions = order.map((marker) => staticJob.indexOf(marker));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(staticJob).toContain('fetch-depth: 2');
  });

  it('keeps every quality gate in verify.yml', () => {
    for (const gate of ['npm run check', 'npm run lint', 'npm test', 'npm run test:rules', 'npm run test:browser', 'npm run test:links', 'docker build', '--mode unconfigured', '--mode configured', '--mode deploy']) {
      expect(verify).toContain(gate);
    }
  });
});

describe('verification concurrency', () => {
  type Github = {
    event_name: string;
    run_id: number;
    run_attempt?: number;
    ref: string;
    event: { pull_request?: { number: number } };
  };

  function verifyConcurrency(github: Github) {
    const job = (parse(hosting) as { jobs: { verify: { concurrency: { group: string; 'cancel-in-progress': string } } } }).jobs.verify;
    const status = { success: () => true, failure: () => false, cancelled: () => false, always: () => true };
    const group = String(evaluate(job.concurrency.group, { github, needs: {} }, status));
    const cancel = evaluate(job.concurrency['cancel-in-progress'], { github, needs: {} }, status) === true;
    return { group, cancel };
  }

  type Run = { name: string; group: string; cancel: boolean; state: 'running' | 'cancelled' };

  /**
   * GitHub concurrency for runs that are already in progress: a run entering a group with
   * cancel-in-progress true cancels the in-progress run in that same group. Other groups are untouched.
   */
  function start(runs: Run[], name: string, github: Github): Run[] {
    const { group, cancel } = verifyConcurrency(github);
    const next = runs.map((run) =>
      cancel && run.state === 'running' && run.group === group ? { ...run, state: 'cancelled' as const } : run,
    );
    return [...next, { name, group, cancel, state: 'running' }];
  }

  const recovery = (run_id: number, run_attempt = 1): Github => ({
    event_name: 'workflow_dispatch',
    run_id,
    run_attempt,
    ref: 'refs/heads/main',
    event: {},
  });
  const mainPr = (number: number, run_id: number): Github => ({
    event_name: 'pull_request',
    run_id,
    ref: `refs/pull/${number}/merge`,
    event: { pull_request: { number } },
  });

  it('cancels superseded verification for the same pull request only', () => {
    let runs = start([], 'PR 20 push 1', mainPr(20, 400));
    runs = start(runs, 'PR 21 push 1', mainPr(21, 401));
    runs = start(runs, 'PR 20 push 2', mainPr(20, 402));
    expect(runs.map((run) => [run.name, run.state])).toEqual([
      ['PR 20 push 1', 'cancelled'],
      ['PR 21 push 1', 'running'],
      ['PR 20 push 2', 'running'],
    ]);
  });

  it('never lets a rebuild recovery, or a rerun of one, cancel another', () => {
    let runs = start([], 'recovery B', recovery(200));
    runs = start(runs, 'rerun of recovery A', recovery(100, 2));
    expect(runs.every((run) => run.state === 'running')).toBe(true);
    expect(verifyConcurrency(recovery(200)).cancel).toBe(false);
  });

  it('keeps develop and non-main PR verification cancellable in ci.yml', () => {
    expect(ci).toContain('group: ci-${{ github.event.pull_request.number || github.ref }}');
    expect(ci).toMatch(/group: ci-[^\n]+\n\s+cancel-in-progress: true/);
  });

  it('never cancels a pull request’s promoted evidence: the preview group is separate from verification', () => {
    expect(jobSlice(hosting, 'preview')).toContain('group: firebase-hosting-preview-${{ github.event.number }}');
  });
});

describe('production Firestore deploys on every current release', () => {
  // Covers missing or stale deployment history, reverted Firestore changes, and failed previous deployments:
  // there is no evictable cache baseline to go missing, point at an older commit, or skip a revert or a retry.
  it('has no cache-based Firestore baseline or change gate', () => {
    expect(hosting).not.toContain('firestore-gate');
    expect(hosting).not.toContain('firestore-deploy-gate');
    expect(hosting).not.toContain('force_firestore');
    for (const workflow of [hosting, deployFirestore]) {
      expect(workflow).not.toContain('firestore-deployed-');
      expect(workflow).not.toContain('actions/cache/save');
      expect(workflow).not.toContain('actions/cache/restore');
    }
    expect(existsSync(path.join(root, 'scripts', 'firestore-deploy-gate.mjs'))).toBe(false);
  });

  it('deploys Firestore whenever the release is current and promoted, regardless of which files changed', () => {
    const firestoreJob = jobSlice(hosting, 'firestore');
    expect(firestoreJob).toContain('needs: [release-gate, promote]');
    expect(firestoreJob).not.toMatch(/paths|changed|diff/);
  });

  it('keeps the live Hosting and Firestore queues serialized and never cancelled midway', () => {
    expect(hosting).toContain('group: firebase-hosting-live');
    expect(deployFirestore).toContain('group: firebase-firestore-live');
    expect(jobSlice(hosting, 'production')).toContain('cancel-in-progress: false');
    expect(deployFirestore).toContain('cancel-in-progress: false');
  });
});

describe('release freshness before production mutations', () => {
  // Out-of-order releases and reruns of an older commit: concurrency groups serialize but do not order by commit.
  it('keeps stale runs out of the deploy queues with a gate before promotion, Firestore and Hosting', () => {
    const gate = jobSlice(hosting, 'release-gate');
    expect(gate).toContain('needs: verify');
    expect(gate).toContain('node scripts/release-freshness.mjs');
    expect(gate).not.toContain('concurrency:');
    expect(gate).not.toContain('id-token: write');
    expect(gate).toContain("github.ref == 'refs/heads/main'");
  });

  it('lets only the newest of two concurrent merges deploy; the older one queues nothing', () => {
    const older = simulate(hosting, mainPush, releaseOutcomes({ 'release-gate': { outputs: { fresh: 'false' } } }));
    const newer = simulate(hosting, { ...mainPush, github: { ...mainPush.github, run_id: 601 } }, releaseOutcomes());
    for (const job of deployJobs) {
      expect(older[job]).toBe('skipped');
      expect(newer[job]).toBe('success');
    }
  });

  it.each([
    ['live Hosting', () => jobSlice(hosting, 'production'), ['Download promoted release bundle', 'Unpack exactly the promoted archive', 'Deploy live Hosting']],
    ['production Firestore (automatic and manual)', () => deployFirestore, ['Deploy Firestore rules and indexes']],
    [
      'notification Cloud Run',
      () => jobSlice(notifications, 'deploy'),
      ['Set up gcloud', 'Build and push container', 'Deploy Cloud Run'],
    ],
  ])('re-checks freshness inside the %s lock before authenticating', (_label, job, mutations) => {
    const text = job();
    const freshness = text.indexOf('node scripts/release-freshness.mjs');
    const auth = text.indexOf('google-github-actions/auth@v3');
    expect(freshness).toBeGreaterThan(0);
    expect(auth).toBeGreaterThan(freshness);
    for (const name of ['Authenticate to Google Cloud', ...mutations]) {
      expect(stepSlice(text, name)).toContain("if: steps.fresh.outputs.fresh == 'true'");
    }
  });

  it('routes the manual Firestore workflow through the same in-lock freshness check', () => {
    const manual = read('firebase-firestore.yml');
    expect(manual).toContain('uses: ./.github/workflows/deploy-firestore.yml');
    expect(manual).toContain("github.ref == 'refs/heads/main'");
  });

  it('scopes notification freshness to the service paths and skips deploy for a superseded commit', () => {
    expect(notifications.match(/RELEASE_PATHS: services\/notifications \.github\/workflows\/firebase-notifications\.yml/g)?.length).toBe(2);
    expect(jobSlice(notifications, 'deploy')).toContain("needs.test.outputs.fresh == 'true'");
    expect(notifications.match(/fetch-depth: 0/g)?.length).toBe(2);
  });
});

describe('notification automation is path-scoped', () => {
  it('runs automatic main pushes only for notification service, container, or workflow changes', () => {
    expect(notifications).toContain("- 'services/notifications/**'");
    expect(notifications).toContain("- '.github/workflows/firebase-notifications.yml'");
    expect(notifications).toMatch(/workflow_dispatch:\s*\n\s*push:/);
  });

  it('keeps the production gates and dry-run defaults', () => {
    expect(notifications).toContain("vars.NOTIFICATIONS_PRODUCTION_DEPLOY == 'true'");
    expect(notifications).toContain("vars.NOTIFICATIONS_DEPLOY_ENABLED == 'true'");
    expect(notifications).toContain("DRY=\"${NOTIFICATIONS_DRY_RUN:-true}\"");
    expect(notifications).toContain('firebase-notifications-live');
  });
});

describe('deploy safety', () => {
  const workflows = ['ci.yml', 'verify.yml', 'firebase-hosting.yml', 'deploy-firestore.yml', 'firebase-firestore.yml', 'firebase-notifications.yml'];

  it('parses every workflow as YAML', () => {
    for (const name of workflows) expect(() => parse(read(name))).not.toThrow();
  });

  it('never uses --force for Firestore or Hosting deploys', () => {
    for (const workflow of workflows.map(read)) {
      // Ignore comment lines, which document the rule ("Never add --force").
      const commands = workflow
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('#'))
        .join('\n');
      expect(commands).not.toMatch(/--force\b/);
    }
  });

  it('grants deploy credentials only to deploy jobs, and never to pull request verification or promotion', () => {
    const jobs = (parse(hosting) as { jobs: Record<string, { permissions?: Record<string, string> }> }).jobs;
    const withIdToken = Object.entries(jobs)
      .filter(([, job]) => job.permissions?.['id-token'] === 'write')
      .map(([name]) => name)
      .sort();
    expect(withIdToken).toEqual(['firestore', 'preview', 'production']);
    expect(jobs.promote.permissions).toEqual({ contents: 'read', actions: 'read', 'pull-requests': 'read' });
    expect(jobs.verify.permissions).toEqual({ contents: 'read' });
    const ciJobs = (parse(ci) as { jobs: Record<string, { permissions?: Record<string, string> }> }).jobs;
    expect(ciJobs.route.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    for (const job of Object.values(ciJobs)) expect(job.permissions?.['id-token']).toBeUndefined();
  });

  it('keeps pull requests away from production Firestore and notification credentials', () => {
    const run = simulate(hosting, pullRequest(), releaseOutcomes());
    expect(run.firestore).toBe('skipped');
    expect(run.production).toBe('skipped');
    expect(notifications).not.toMatch(/^\s*pull_request\s*:/m);
  });
});
