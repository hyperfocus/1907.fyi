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
const mcp = read('firebase-mcp.yml');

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

describe('pull request events into main: verification and the Hosting verification check', () => {
  const event = (action: string, changes: Record<string, unknown> = {}): Context => {
    const context = pullRequest();
    context.github.event = { ...(context.github.event as object), action, changes };
    return context;
  };
  const retarget = () => event('edited', { base: { ref: { from: 'develop' }, sha: { from: sha('c') } } });
  const titleEdit = () => event('edited', { title: { from: 'Old title' } });
  const bodyEdit = () => event('edited', { body: { from: 'Old description' } });
  const sha = (c: string) => c.repeat(40);
  const hostingJobs = parse(hosting) as { jobs: Record<string, { name?: string; steps?: Array<{ env?: Record<string, string> }> }> };
  const status = { success: () => true, failure: () => false, cancelled: () => false, always: () => true };
  const expression = (text: string, context: Context) => evaluate(text, { ...context, needs: {} }, status);

  it('triggers on opening, new commits, reopening and edits, and not on label changes', () => {
    const types = (parse(hosting) as { on: { pull_request: { types: string[] } } }).on.pull_request.types;
    expect(types).toEqual(['opened', 'synchronize', 'reopened', 'edited']);
    expect(types).not.toContain('labeled');
    expect(types).not.toContain('unlabeled');
  });

  it.each([
    ['creation targeting main', () => event('opened')],
    ['retargeting an existing pull request to main', retarget],
    ['a new commit after retargeting', () => event('synchronize')],
    ['reopening', () => event('reopened')],
  ])('%s: fully verifies, deploys the preview and reports Hosting verification', (_name, context) => {
    const run = simulate(hosting, context(), releaseOutcomes());
    expect(run.classify).toBe('success');
    expect(run.verify).toBe('success');
    expect(run.preview).toBe('success');
    expect(run['hosting-verification']).toBe('success');
    for (const job of ['release-gate', ...deployJobs]) expect(run[job]).toBe('skipped');
  });

  it.each([
    ['title', titleEdit],
    ['description', bodyEdit],
  ])('a %s edit runs no suite and no preview, but still reports Hosting verification', (_name, context) => {
    const run = simulate(hosting, context(), releaseOutcomes());
    expect(run.verify).toBe('skipped');
    expect(run.preview).toBe('skipped');
    expect(run['hosting-verification']).toBe('success');
  });

  it('names title and body edit runs so promotion can identify them, and only those', () => {
    const name = hostingJobs.jobs.classify.name!;
    expect(expression(name, titleEdit())).toBe('Pull request metadata edit');
    expect(expression(name, bodyEdit())).toBe('Pull request metadata edit');
    for (const context of [retarget(), event('opened'), event('synchronize'), event('reopened')]) {
      expect(expression(name, context)).toBe('Pull request update');
    }
  });

  it('checks this run’s verification on verifying events, and the existing verification on edits', () => {
    const step = hostingJobs.jobs['hosting-verification'].steps!.find((item) => item.env?.SOURCE)!;
    expect(expression(step.env!.SOURCE, retarget())).toBe('this-run');
    expect(expression(step.env!.SOURCE, event('synchronize'))).toBe('this-run');
    expect(expression(step.env!.SOURCE, titleEdit())).toBe('latest');
    expect(jobSlice(hosting, 'hosting-verification')).toContain('node scripts/release-provenance.mjs gate --source "${SOURCE}"');
  });

  it.each(['failure', 'cancelled'] as const)('is never skipped for a pull request into main: reports even when verification is %s', (result) => {
    const run = simulate(hosting, event('synchronize'), releaseOutcomes({ verify: { result } }));
    expect(run['hosting-verification']).toBe('success');
    expect(jobSlice(hosting, 'hosting-verification')).toContain('--verify-result "${VERIFY_RESULT}"');
  });

  it('is skipped only outside pull requests into main, where no merge check applies', () => {
    expect(simulate(hosting, mainPush, releaseOutcomes())['hosting-verification']).toBe('skipped');
    expect(simulate(hosting, dispatch('retry-promotion'), releaseOutcomes())['hosting-verification']).toBe('skipped');
  });

  it('cannot be satisfied by standalone CI: only the Hosting workflow has a "Hosting verification" job', () => {
    expect(hostingJobs.jobs['hosting-verification'].name).toBe('Hosting verification');
    for (const text of [ci, verify]) {
      const jobs = (parse(text) as { jobs: Record<string, { name?: string }> }).jobs;
      expect(Object.values(jobs).map((job) => job.name)).not.toContain('Hosting verification');
    }
  });

  it('reads the pull request and run metadata only, with no deploy credentials', () => {
    const job = (parse(hosting) as { jobs: Record<string, { permissions?: Record<string, string> }> }).jobs['hosting-verification'];
    expect(job.permissions).toEqual({ contents: 'read', actions: 'read', 'pull-requests': 'read' });
    expect((parse(hosting) as { jobs: Record<string, { permissions?: unknown }> }).jobs.classify.permissions).toEqual({});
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
    expect(promote).toContain('PUBLIC_ORGANIZATION_OPERATIONS: ${{ vars.PUBLIC_ORGANIZATION_OPERATIONS }}');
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
    expect(verify).toContain('if-no-files-found: error');
  });

  it('deploys preview and production only from checked release bundles', () => {
    expect(stepSlice(jobSlice(hosting, 'preview'), 'Unpack the verified build')).toContain('release-provenance.mjs unpack --bundle release --out dist');
    const production = jobSlice(hosting, 'production');
    expect(stepSlice(production, 'Unpack exactly the promoted archive')).toContain('--expect-sha256 "${PROMOTED_SHA256}"');
    expect(production).toContain('PROMOTED_SHA256: ${{ needs.promote.outputs.dist_sha256 }}');
    expect(production).not.toMatch(/npm (ci|run build)/);
    expect(hosting).not.toContain('name: site-dist');
  });
});

describe('run attempts: every artifact handoff names exactly one attempt', () => {
  // A rerun keeps the artifacts of jobs it does not re-run on the same run. Every upload carries its run attempt, and every
  // download asks for the exact name the producing job reported, through the run's artifact API (which also sees
  // artifacts of earlier attempts, so a partial rerun still finds the bundle its reused outputs describe).
  type Step = { name?: string; uses?: string; with?: Record<string, string> };
  type JobDef = { steps?: Step[]; outputs?: Record<string, string>; permissions?: Record<string, string> };
  const jobsOf = (text: string) => (parse(text) as { jobs: Record<string, JobDef> }).jobs;
  const step = (job: JobDef, name: string) => job.steps!.find((candidate) => candidate.name === name)!;

  it('uploads attempt-specific bundles and reports their names', () => {
    const staticJob = jobsOf(verify).static;
    expect(step(staticJob, 'Upload verified release bundle').with!.name).toBe('site-release-attempt-${{ github.run_attempt }}');
    expect(staticJob.outputs!.artifact_name).toBe('site-release-attempt-${{ github.run_attempt }}');
    expect(verify).toContain('value: ${{ jobs.static.outputs.artifact_name }}');
    const promote = jobsOf(hosting).promote;
    expect(step(promote, 'Hand the promoted bundle to the production job').with!.name).toBe('verified-release-attempt-${{ github.run_attempt }}');
    expect(promote.outputs!.release_artifact).toBe('verified-release-attempt-${{ github.run_attempt }}');
    expect(promote.outputs!.verification_attempt).toBe('${{ steps.promote.outputs.verification_attempt }}');
  });

  it.each([
    ['preview', 'Download verified release bundle', '${{ needs.verify.outputs.artifact_name }}'],
    ['production', 'Download promoted release bundle', '${{ needs.promote.outputs.release_artifact }}'],
  ])('%s downloads the exact reported name from this run', (jobName, stepName, name) => {
    const job = jobsOf(hosting)[jobName];
    const download = step(job, stepName);
    expect(download.uses).toBe('actions/download-artifact@v4');
    expect(download.with).toMatchObject({ name, 'run-id': '${{ github.run_id }}', 'github-token': '${{ github.token }}' });
    expect(job.permissions!.actions).toBe('read');
  });

  it('never refers to an attempt-less bundle name', () => {
    for (const text of [verify, hosting]) {
      expect(text).not.toMatch(/name: (site-release|verified-release)\s*$/m);
    }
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

describe('change-based verification', () => {
  // Static checks always run. Rules and browser run only when the plan requires them. The aggregate fails if a
  // required suite did not succeed, and a skip is never treated as a pass.
  const event: Context = { github: { event_name: 'pull_request' }, inputs: { force_full: false } };

  it('runs the plan and static checks always, and rules or browser only when required', () => {
    const full = simulate(verify, event, {
      plan: { outputs: { rules: 'true', browser: 'true', notifications: 'true', mcp: 'true', full: 'true' } },
    });
    expect(full).toEqual({ plan: 'success', static: 'success', rules: 'success', 'mcp-e2e': 'success', browser: 'success', verify: 'success' });

    const selected = simulate(verify, event, {
      plan: { outputs: { rules: 'false', browser: 'true', notifications: 'false', mcp: 'false', full: 'false' } },
    });
    expect(selected.plan).toBe('success');
    expect(selected.static).toBe('success');
    expect(selected.rules).toBe('skipped');
    expect(selected['mcp-e2e']).toBe('skipped');
    expect(selected.browser).toBe('success');
    expect(selected.verify).toBe('success');

    const jobs = (parse(verify) as { jobs: Record<string, Job> }).jobs;
    expect(needsOf(jobs.static)).toEqual(['plan']);
    expect(String(jobs.rules.if)).toContain("needs.plan.outputs.rules == 'true'");
    expect(String(jobs['mcp-e2e'].if)).toContain("needs.plan.outputs.rules == 'true'");
    expect(String(jobs.browser.if)).toContain("needs.plan.outputs.browser == 'true'");
    expect(needsOf(jobs.verify)).toEqual(['plan', 'static', 'rules', 'mcp-e2e', 'browser']);
    expect(jobSlice(verify, 'rules')).not.toContain('npm run test:mcp');
    expect(jobSlice(verify, 'mcp-e2e')).toContain('npm run test:mcp');
  });

  it('classifies changes with the tested planner and forces full regression on demand', () => {
    expect(existsSync(path.join(root, 'scripts', 'validation-plan.mjs'))).toBe(true);
    expect(verify).toContain('node scripts/validation-plan.mjs');
    expect(verify).toContain('force_full');
    const scheduled = read('full-validation.yml');
    expect(scheduled).toContain('force_full: true');
    expect(scheduled).toContain('workflow_dispatch');
    expect(scheduled).toContain('schedule:');
    expect(scheduled).not.toContain('id-token');
  });

  const bash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/bash';
  const aggregate = (env: Record<string, string>) => {
    const script = (parse(verify) as { jobs: { verify: { steps: Array<{ run: string }> } } }).jobs.verify.steps[0].run;
    try {
      execFileSync(bash, ['-c', script], {
        env: {
          ...process.env,
          GITHUB_STEP_SUMMARY: path.join(root, 'tmp-validation-summary.md'),
          PLAN_RESULT: 'success',
          STATIC_RESULT: 'success',
          RULES_RESULT: 'success',
          MCP_E2E_RESULT: 'success',
          BROWSER_RESULT: 'success',
          RULES_REQUIRED: 'true',
          BROWSER_REQUIRED: 'true',
          NOTIFICATIONS_REQUIRED: 'true',
          MCP_REQUIRED: 'true',
          ...env,
        },
        stdio: 'pipe',
      });
      return 'pass';
    } catch {
      return 'fail';
    }
  };

  it.skipIf(!existsSync(bash))('aggregate passes a required suite only when it succeeded, and never calls a skip a pass', () => {
    expect(aggregate({ RULES_RESULT: 'success', MCP_E2E_RESULT: 'success', BROWSER_RESULT: 'success' })).toBe('pass');
    expect(aggregate({ RULES_RESULT: 'skipped', MCP_E2E_RESULT: 'skipped', BROWSER_RESULT: 'success', RULES_REQUIRED: 'false' })).toBe('pass');
    expect(aggregate({ RULES_RESULT: 'skipped', MCP_E2E_RESULT: 'skipped', BROWSER_RESULT: 'skipped', RULES_REQUIRED: 'false', BROWSER_REQUIRED: 'false' })).toBe('pass');
    for (const other of ['skipped', 'failure', 'cancelled', '']) {
      expect(aggregate({ STATIC_RESULT: other, RULES_RESULT: 'success', MCP_E2E_RESULT: 'success', BROWSER_RESULT: 'success' })).toBe('fail');
      expect(aggregate({ RULES_RESULT: other, MCP_E2E_RESULT: 'success', BROWSER_RESULT: 'success' })).toBe('fail');
      expect(aggregate({ RULES_RESULT: 'success', MCP_E2E_RESULT: other, BROWSER_RESULT: 'success' })).toBe('fail');
      expect(aggregate({ RULES_RESULT: 'success', MCP_E2E_RESULT: 'success', BROWSER_RESULT: other })).toBe('fail');
    }
    expect(aggregate({ PLAN_RESULT: 'failure', RULES_RESULT: 'success', MCP_E2E_RESULT: 'success', BROWSER_RESULT: 'success' })).toBe('fail');
  });

  it('records provenance from the deploy build after every static check', () => {
    const staticJob = jobSlice(verify, 'static');
    const order = ['npm run check', 'npm run lint', 'npm test', '--mode unconfigured', '--mode configured', '--mode deploy', 'npm run test:links', 'release-provenance.mjs record'];
    const positions = order.map((marker) => staticJob.indexOf(marker));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(staticJob).toContain('fetch-depth: 2');
  });

  it('builds and records the organization operations flag without leaking it into the unit tests', () => {
    const staticJob = jobSlice(verify, 'static');
    const flag = 'PUBLIC_ORGANIZATION_OPERATIONS: ${{ inputs.organization_operations }}';
    for (const step of ['Build and assert configured production output', 'Build deploy artifact', 'Record release provenance']) {
      expect(stepSlice(staticJob, step)).toContain(flag);
    }
    expect(staticJob.slice(0, staticJob.indexOf('    steps:'))).not.toContain('PUBLIC_ORGANIZATION_OPERATIONS');
    expect(stepSlice(staticJob, 'Test')).not.toContain('PUBLIC_ORGANIZATION_OPERATIONS');
    expect(stepSlice(staticJob, 'Build and assert unconfigured production output')).not.toContain('PUBLIC_ORGANIZATION_OPERATIONS');
  });

  it('builds, records and promotes the MCP authorization origin like the other public build config', () => {
    const staticJob = jobSlice(verify, 'static');
    for (const step of ['Build and assert configured production output', 'Build deploy artifact', 'Record release provenance']) {
      expect(stepSlice(staticJob, step)).toContain('PUBLIC_MCP_AUTH_URL: ${{ inputs.mcp_auth_url }}');
    }
    expect(stepSlice(staticJob, 'Test')).not.toContain('PUBLIC_MCP_AUTH_URL');
    expect(stepSlice(staticJob, 'Build and assert unconfigured production output')).not.toContain('PUBLIC_MCP_AUTH_URL');
    expect(hosting).toContain('mcp_auth_url: ${{ vars.PUBLIC_MCP_AUTH_URL }}');
    expect(hosting.split('PUBLIC_MCP_AUTH_URL: ${{ vars.PUBLIC_MCP_AUTH_URL }}').length - 1).toBe(2);
  });

  it('keeps every quality gate in verify.yml', () => {
    for (const gate of ['npm run check', 'npm run lint', 'npm test', 'npm run test:rules', 'npm run test:mcp', 'npm run test:browser', 'npm run test:links', 'docker build', '--mode unconfigured', '--mode configured', '--mode deploy']) {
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
    event: { pull_request?: { number: number }; action?: string; changes?: Record<string, unknown> };
  };

  function verifyConcurrency(github: Github, jobName = 'verify') {
    const job = (parse(hosting) as { jobs: Record<string, { concurrency: { group: string; 'cancel-in-progress': string } }> }).jobs[jobName];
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
  function start(runs: Run[], name: string, github: Github, jobName = 'verify'): Run[] {
    const { group, cancel } = verifyConcurrency(github, jobName);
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

  const edit = (number: number, run_id: number, changes: Record<string, unknown>): Github => ({
    ...mainPr(number, run_id),
    event: { pull_request: { number }, action: 'edited', changes },
  });

  it('never lets a title, description or label change cancel a running verification', () => {
    let runs = start([], 'PR 20 opened', mainPr(20, 400));
    runs = start(runs, 'PR 20 title edit', edit(20, 401, { title: { from: 'Old' } }));
    runs = start(runs, 'PR 20 body edit', edit(20, 402, { body: { from: 'Old' } }));
    expect(runs[0]).toMatchObject({ name: 'PR 20 opened', state: 'running' });
    // Label changes are not in the trigger types, so they start no run at all.
  });

  it('lets a retarget to main supersede the same pull request’s earlier verification', () => {
    let runs = start([], 'PR 20 opened', mainPr(20, 400));
    runs = start(runs, 'PR 20 retargeted', edit(20, 401, { base: { ref: { from: 'develop' } } }));
    expect(runs.map((run) => [run.name, run.state])).toEqual([
      ['PR 20 opened', 'cancelled'],
      ['PR 20 retargeted', 'running'],
    ]);
  });

  it('never cancels a verifying run’s Hosting verification check; a newer edit replaces only an older edit’s re-check', () => {
    let runs = start([], 'PR 20 new commit', mainPr(20, 400), 'hosting-verification');
    runs = start(runs, 'PR 20 title edit', edit(20, 401, { title: { from: 'Old' } }), 'hosting-verification');
    runs = start(runs, 'PR 20 body edit', edit(20, 402, { body: { from: 'Old' } }), 'hosting-verification');
    expect(runs.map((run) => [run.name, run.state])).toEqual([
      ['PR 20 new commit', 'running'],
      ['PR 20 title edit', 'cancelled'],
      ['PR 20 body edit', 'running'],
    ]);
  });

  it('never lets a rebuild recovery, or a rerun of one, cancel another', () => {
    let runs = start([], 'recovery B', recovery(200));
    runs = start(runs, 'rerun of recovery A', recovery(100, 2));
    expect(runs.every((run) => run.state === 'running')).toBe(true);
    expect(verifyConcurrency(recovery(200)).cancel).toBe(false);
  });

  it('keeps develop and non-main PR verification cancellable in ci.yml', () => {
    expect(ci).toContain("format('ci-{0}', github.event.pull_request.number || github.ref)");
    expect(ci).toContain('cancel-in-progress: ${{ !(github.event_name == \'pull_request\' && github.event.action == \'edited\' && !github.event.changes.base) }}');
  });

  it('verifies a non-main pull request when it is retargeted, and not when only the title or description changes', () => {
    const types = (parse(ci) as { on: { pull_request: { types: string[] } } }).on.pull_request.types;
    expect(types).toEqual(['opened', 'synchronize', 'reopened', 'edited']);
    const pr = (action: string, changes: Record<string, unknown> = {}): Context => ({
      github: {
        event_name: 'pull_request',
        ref: 'refs/pull/8/merge',
        repository,
        event: { action, changes, pull_request: { number: 8 } },
      },
    });
    expect(simulate(ci, pr('synchronize'), { route: { outputs: { verify: 'true' } } }).verify).toBe('success');
    expect(simulate(ci, pr('edited', { base: { ref: { from: 'main' } } }), { route: { outputs: { verify: 'true' } } }).verify).toBe('success');
    expect(simulate(ci, pr('edited', { title: { from: 'Old title' } }), { route: { outputs: { verify: 'true' } } }).verify).toBe('skipped');
    expect(simulate(ci, pr('edited', { body: { from: 'Old description' } }), { route: { outputs: { verify: 'true' } } }).verify).toBe('skipped');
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
    expect(jobSlice(hosting, 'production')).toContain('group: firebase-hosting-live');
    expect(jobSlice(deployFirestore, 'deploy')).toContain('group: firebase-firestore-live');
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
    ['production Firestore (automatic and manual)', () => jobSlice(deployFirestore, 'deploy'), ['Deploy Firestore rules and indexes']],
    [
      'notification Cloud Run',
      () => jobSlice(notifications, 'deploy'),
      ['Set up gcloud', 'Build and push container', 'Deploy Cloud Run'],
    ],
    [
      'MCP Cloud Run',
      () => jobSlice(mcp, 'deploy'),
      ['Set up gcloud', 'Build and push container', 'Deploy Cloud Run services'],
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
    expect(
      notifications.match(
        /RELEASE_PATHS: services\/notifications \.github\/workflows\/firebase-notifications\.yml scripts\/notifications-deploy-report\.mjs scripts\/notifications-exposure-guard\.mjs scripts\/notifications-image-isolation\.mjs/g,
      )?.length,
    ).toBe(2);
    expect(jobSlice(notifications, 'deploy')).toContain("needs.test.outputs.fresh == 'true'");
    expect(notifications.match(/fetch-depth: 0/g)?.length).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Deploy queue ordering

type QueueMode = 'single' | 'max';
type Release = { sha: string; pushAt: number; promoteSeconds: number };
type QueueJob = { sha: string; kind: 'firestore' | 'production'; endsAt?: number };
type Queue = { running: QueueJob | null; pending: QueueJob[] };

/** The concurrency settings of a deploy job, read from the workflow file. */
function concurrencyOf(text: string, job: string) {
  const definition = (parse(text) as { jobs: Record<string, { concurrency: { group: string; 'cancel-in-progress': boolean; queue?: QueueMode } }> }).jobs[job];
  return definition.concurrency;
}

/**
 * GitHub concurrency with cancel-in-progress false. queue: single (the default) keeps one pending job and a newly
 * queued job cancels it; queue: max keeps up to 100 pending jobs first in first out. On top of that, a
 * discrete-time model of the release pipeline: release-gate at push + 10 s, then promotion, then the Firestore
 * queue, then the Hosting queue. Every deploy job re-checks freshness inside its lock and skips when stale.
 */
function runReleases(
  releases: Release[],
  modes: { firestore: QueueMode; production: QueueMode },
  {
    firestoreBusyUntil = 0,
    hostingBusyUntil = 0,
    deploySeconds = 60,
    reruns = [],
  }: {
    firestoreBusyUntil?: number;
    hostingBusyUntil?: number;
    deploySeconds?: number;
    reruns?: Array<{ sha: string; kind: QueueJob['kind']; at: number }>;
  } = {},
) {
  const tip = (t: number) => releases.filter((release) => release.pushAt <= t).at(-1)?.sha;
  const live: { firestore?: string; hosting?: string } = {};
  const cancelled: string[] = [];
  const queues: Record<QueueJob['kind'], Queue> = {
    firestore: { running: firestoreBusyUntil ? { sha: 'previous', kind: 'firestore', endsAt: firestoreBusyUntil } : null, pending: [] },
    production: { running: hostingBusyUntil ? { sha: 'previous', kind: 'production', endsAt: hostingBusyUntil } : null, pending: [] },
  };
  const start = (job: QueueJob, t: number) => {
    // In-lock freshness check, before authenticating: a stale job ends without mutating anything.
    queues[job.kind].running = tip(t) === job.sha ? { ...job, endsAt: t + deploySeconds } : null;
  };
  const enqueue = (job: QueueJob, t: number) => {
    const queue = queues[job.kind];
    if (!queue.running && queue.pending.length === 0) return start(job, t);
    if (modes[job.kind] === 'single') {
      for (const replaced of queue.pending.splice(0)) cancelled.push(`${replaced.kind} ${replaced.sha}`);
    } else if (queue.pending.length >= 100) {
      cancelled.push(`${job.kind} ${job.sha}`);
      return;
    }
    queue.pending.push(job);
  };
  for (let t = 0; t <= 3600; t += 1) {
    for (const kind of ['firestore', 'production'] as const) {
      const queue = queues[kind];
      if (queue.running && queue.running.endsAt === t) {
        const done = queue.running;
        queue.running = null;
        if (done.sha !== 'previous') {
          live[kind === 'firestore' ? 'firestore' : 'hosting'] = done.sha;
          if (kind === 'firestore') enqueue({ sha: done.sha, kind: 'production' }, t);
        }
      }
      while (!queue.running && queue.pending.length > 0) start(queue.pending.shift()!, t);
    }
    for (const release of releases) {
      const gateAt = release.pushAt + 10;
      if (t === gateAt + release.promoteSeconds && tip(gateAt) === release.sha) enqueue({ sha: release.sha, kind: 'firestore' }, t);
    }
    // "Re-run failed jobs" puts a single deploy job of an earlier run straight into a queue.
    for (const rerun of reruns) if (t === rerun.at) enqueue({ sha: rerun.sha, kind: rerun.kind }, t);
  }
  return { live, cancelled, newest: releases.at(-1)!.sha };
}

describe('deploy queue ordering: concurrent merges and delayed promotion', () => {
  const firestoreQueue = concurrencyOf(deployFirestore, 'deploy');
  const hostingQueue = concurrencyOf(hosting, 'production');
  const workflowModes = { firestore: firestoreQueue.queue ?? 'single', production: hostingQueue.queue ?? 'single' } as const;

  it('serializes production Firestore, Hosting and notifications with queue: max and never cancels', () => {
    for (const [text, job, group] of [
      [deployFirestore, 'deploy', 'firebase-firestore-live'],
      [hosting, 'production', 'firebase-hosting-live'],
      [notifications, 'deploy', 'firebase-notifications-live'],
    ] as const) {
      const concurrency = concurrencyOf(text, job);
      expect(concurrency).toEqual({ group, 'cancel-in-progress': false, queue: 'max' });
    }
  });

  // A's promotion is slow; B merges after A's gate and promotes quickly while an earlier Firestore deploy holds the
  // lock, so B waits pending. A's late arrival joins the same queue.
  const delayed: Release[] = [
    { sha: 'A', pushAt: 0, promoteSeconds: 150 },
    { sha: 'B', pushAt: 20, promoteSeconds: 20 },
  ];

  it('reproduces the defect with the default single-pending queue: the older promotion cancels the newer release', () => {
    const result = runReleases(delayed, { firestore: 'single', production: 'single' }, { firestoreBusyUntil: 200 });
    expect(result.cancelled).toEqual(['firestore B']);
    expect(result.live.hosting).toBeUndefined();
  });

  it('with the workflows’ queue: max, the delayed older promotion waits behind the newer release and skips in the lock', () => {
    const result = runReleases(delayed, workflowModes, { firestoreBusyUntil: 200 });
    expect(result.cancelled).toEqual([]);
    expect(result.live).toEqual({ firestore: 'B', hosting: 'B' });
  });

  it.each([
    ['two merges seconds apart', [{ sha: 'A', pushAt: 0, promoteSeconds: 30 }, { sha: 'B', pushAt: 12, promoteSeconds: 30 }]],
    ['newer merge lands during the older Firestore deploy', [{ sha: 'A', pushAt: 0, promoteSeconds: 20 }, { sha: 'B', pushAt: 60, promoteSeconds: 20 }]],
    ['three merges, the middle one slowest', [
      { sha: 'A', pushAt: 0, promoteSeconds: 20 },
      { sha: 'B', pushAt: 15, promoteSeconds: 400 },
      { sha: 'C', pushAt: 40, promoteSeconds: 20 },
    ]],
    ['three merges, the oldest one slowest', [
      { sha: 'A', pushAt: 0, promoteSeconds: 600 },
      { sha: 'B', pushAt: 5, promoteSeconds: 30 },
      { sha: 'C', pushAt: 70, promoteSeconds: 30 },
    ]],
    ['newest promotion is the slow one', [{ sha: 'A', pushAt: 0, promoteSeconds: 20 }, { sha: 'B', pushAt: 25, promoteSeconds: 500 }]],
  ] as Array<[string, Release[]]>)('ends with the newest release live in Firestore and Hosting and cancels nothing: %s', (_label, releases) => {
    for (const firestoreBusyUntil of [0, 45, 200, 700]) {
      const result = runReleases(releases, workflowModes, { firestoreBusyUntil });
      expect(result.cancelled).toEqual([]);
      expect(result.live).toEqual({ firestore: result.newest, hosting: result.newest });
    }
  });

  it.each([
    ['Firestore', 'firestore', 150],
    ['Hosting', 'production', 500],
  ] as const)('a partial rerun of an older run’s %s job cannot cancel the newer pending release', (_label, kind, at) => {
    // B is current and waiting behind an earlier deploy that still holds the lock when A's failed job is rerun.
    const releases: Release[] = [
      { sha: 'A', pushAt: 0, promoteSeconds: 20 },
      { sha: 'B', pushAt: 100, promoteSeconds: 20 },
    ];
    const options = {
      firestoreBusyUntil: kind === 'firestore' ? 300 : 0,
      hostingBusyUntil: kind === 'production' ? 600 : 0,
      reruns: [{ sha: 'A', kind, at }],
    };
    const single = runReleases(releases, { firestore: 'single', production: 'single' }, options);
    expect(single.cancelled).toContain(`${kind} B`);
    const queued = runReleases(releases, workflowModes, options);
    expect(queued.cancelled).toEqual([]);
    expect(queued.live).toEqual({ firestore: 'B', hosting: 'B' });
  });

  it('keeps the in-lock freshness check before authentication in every queued deploy job', () => {
    for (const job of [jobSlice(deployFirestore, 'deploy'), jobSlice(hosting, 'production'), jobSlice(notifications, 'deploy'), jobSlice(mcp, 'deploy')]) {
      const freshness = job.indexOf('node scripts/release-freshness.mjs');
      expect(freshness).toBeGreaterThan(0);
      expect(job.indexOf('google-github-actions/auth@v3')).toBeGreaterThan(freshness);
    }
  });

  it('drops the queue workarounds that queue: max makes redundant', () => {
    for (const text of [hosting, deployFirestore, notifications, read('firebase-firestore.yml')]) {
      expect(text).not.toMatch(/partial-rerun|Refuse a partial rerun|refuse_during_hosting_release|needs\.[a-z-]+\.outputs\.(current|attempt)/);
    }
    expect(Object.keys((parse(deployFirestore) as { jobs: Record<string, unknown> }).jobs)).toEqual(['rules-tests', 'deploy']);
  });

  it('runs requested emulator rules tests before the Firestore queue, and deploys only if they pass', () => {
    const call = (runTests: boolean): Context => ({
      github: { event_name: 'workflow_call', ref: 'refs/heads/main', repository },
      inputs: { workload_identity_provider: 'provider', service_account: 'sa', run_emulator_tests: runTests },
    });
    expect(simulate(deployFirestore, call(false))).toEqual({ 'rules-tests': 'skipped', deploy: 'success' });
    expect(simulate(deployFirestore, call(true))).toEqual({ 'rules-tests': 'success', deploy: 'success' });
    expect(simulate(deployFirestore, call(true), { 'rules-tests': { result: 'failure' } }).deploy).toBe('skipped');
    expect(simulate(deployFirestore, { ...call(false), github: { ...call(false).github, ref: 'refs/pull/1/merge' } }).deploy).toBe('skipped');
    const rulesTests = jobSlice(deployFirestore, 'rules-tests');
    expect(rulesTests).toContain('npm run test:rules');
    expect(rulesTests).not.toContain('concurrency:');
    expect(rulesTests).not.toContain('id-token');
    expect(jobSlice(deployFirestore, 'deploy')).not.toContain('npm run test:rules');
  });

  it('never replaces a newer pull request preview with an older rerun', () => {
    const preview = jobSlice(hosting, 'preview');
    const check = stepSlice(preview, 'Confirm this run verified the current pull request head');
    expect(check).toContain('gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}" --jq .head.sha');
    expect(check).toContain('RUN_HEAD: ${{ github.event.pull_request.head.sha }}');
    for (const name of ['Download verified release bundle', 'Unpack the verified build', 'Authenticate to Google Cloud', 'Deploy preview channel', 'Comment preview URL on the pull request']) {
      expect(stepSlice(preview, name)).toContain("if: steps.current.outputs.current == 'true'");
    }
  });

  it('prints the Firebase CLI result and names the cause when a preview deploy fails', () => {
    const deploy = stepSlice(jobSlice(hosting, 'preview'), 'Deploy preview channel');
    expect(deploy).toContain('--json > preview-deploy.json || deploy_status=$?');
    expect(deploy.indexOf('cat preview-deploy.json || true')).toBeLessThan(deploy.indexOf('if [ "${deploy_status}" -ne 0 ]'));
    expect(deploy).toContain('::error title=Firebase preview deploy failed::');
    expect(deploy).toContain('exit "${deploy_status}"');
    expect(deploy).not.toContain('firebase-debug.log');
  });

  it('frees preview channel quota by deleting only closed pull requests’ channels before deploying', () => {
    const preview = jobSlice(hosting, 'preview');
    const cleanup = stepSlice(preview, 'Delete preview channels of closed pull requests');
    expect(preview.indexOf('Delete preview channels of closed pull requests')).toBeLessThan(preview.indexOf('- name: Deploy preview channel'));
    expect(cleanup).toContain("if: steps.current.outputs.current == 'true'");
    expect(cleanup).toContain('/^pr-[0-9]+$/');
    expect(cleanup).toContain('[ "${NUMBER}" = "${PR_NUMBER}" ] && continue');
    expect(cleanup).toContain('if [ "${STATE}" = "closed" ]; then');
    expect(cleanup).not.toContain('set -e');
    const deletes = cleanup.split('\n').filter((line) => line.includes('hosting:channel:delete'));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain('"${CHANNEL}"');
    expect(cleanup).not.toMatch(/channel:delete[^\n]*live/);
  });
});

describe('deploy safety', () => {
  const workflows = ['ci.yml', 'verify.yml', 'firebase-hosting.yml', 'deploy-firestore.yml', 'firebase-firestore.yml', 'firebase-notifications.yml', 'full-validation.yml'];

  it('parses every workflow as YAML', () => {
    for (const name of workflows) expect(() => parse(read(name))).not.toThrow();
  });

  it('never uses --force for Firestore or Hosting deploys', () => {
    for (const workflow of workflows.map(read)) {
      // Ignore comment lines, which document the rule ("Never add --force"), and the preview channel cleanup,
      // whose --force only accepts the delete confirmation for a closed pull request's channel.
      const commands = workflow
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('#') && !line.includes('firebase hosting:channel:delete "${CHANNEL}"'))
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
    expect(jobs.firestore.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    expect(jobs.production.permissions).toEqual({ contents: 'read', actions: 'read', 'id-token': 'write' });
    expect(jobs.preview.permissions).toEqual({ contents: 'read', actions: 'read', 'id-token': 'write', 'pull-requests': 'write' });
    const reusable = (parse(deployFirestore) as { jobs: Record<string, { permissions?: Record<string, string> }> }).jobs;
    expect(reusable['rules-tests'].permissions).toEqual({ contents: 'read' });
    expect(reusable.deploy.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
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
