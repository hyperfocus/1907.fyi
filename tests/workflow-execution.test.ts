import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Guards the CI/CD execution rules documented in docs/DEPLOYMENT.md ("Workflow execution matrix").
// These are text-level checks on the workflow files. actionlint validates syntax and expressions separately.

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

describe('verification runs once per event', () => {
  it('runs ci.yml only for develop pushes and pull requests outside main', () => {
    expect(ci).toMatch(/push:\s*\n\s*branches: \[develop\]/);
    expect(ci).toMatch(/pull_request:\s*\n\s*branches-ignore: \[main\]/);
    expect(ci).not.toMatch(/branches: \[main/);
  });

  it('keeps main pull requests and main pushes on the Hosting workflow only', () => {
    expect(hosting).toMatch(/pull_request:\s*\n\s*branches: \[main\]/);
    expect(hosting).toMatch(/push:\s*\n\s*branches: \[main\]/);
    expect(hosting).toContain("github.base_ref == 'main'");
  });

  it('defines one reusable verify workflow with parallel jobs and an aggregate named verify', () => {
    expect(verify).toMatch(/^\s{2}static:/m);
    expect(verify).toMatch(/^\s{2}rules:/m);
    expect(verify).toMatch(/^\s{2}browser:/m);
    expect(verify).toMatch(/^\s{4}name: verify$/m);
    expect(verify).toContain('needs: [static, rules, browser]');
    expect(verify).toContain("if: always()");
  });

  it('uses the verified artifact for both preview and production', () => {
    expect(hosting.match(/name: site-dist/g)?.length).toBe(2);
    expect(verify).toContain('name: site-dist');
  });
});

describe('Hosting verify concurrency', () => {
  type Context = {
    event_name: string;
    run_id: number;
    run_attempt?: number;
    ref: string;
    event: { pull_request?: { number: number } };
  };

  /** Evaluates the small GitHub expression subset used here (==, &&, ||, format, github.*). */
  function evaluate(expression: string, github: Context): unknown {
    const body = expression
      .replace(/^\$\{\{\s*/, '')
      .replace(/\s*\}\}$/, '')
      .replace(/==/g, '===');
    const format = (template: string, ...args: unknown[]) =>
      template.replace(/\{(\d+)\}/g, (_match, index: string) => String(args[Number(index)]));
    return new Function('github', 'format', `return (${body});`)(github, format);
  }

  function verifyConcurrency(github: Context) {
    const block = jobSlice(hosting, 'verify').match(
      /concurrency:\n\s+group: >-\n([\s\S]*?)\n\s+cancel-in-progress: (.+)\n/,
    );
    if (!block) throw new Error('verify concurrency block not found');
    const group = String(evaluate(block[1].replace(/\s*\n\s*/g, ' ').trim(), github));
    const cancel = evaluate(block[2].trim(), github) === true;
    return { group, cancel };
  }

  type Run = { name: string; group: string; cancel: boolean; state: 'running' | 'cancelled' };

  /**
   * GitHub concurrency for runs that are already in progress: a run entering a group with
   * cancel-in-progress true cancels the in-progress run in that same group. Other groups are untouched.
   */
  function start(runs: Run[], name: string, github: Context): Run[] {
    const { group, cancel } = verifyConcurrency(github);
    const next = runs.map((run) =>
      cancel && run.state === 'running' && run.group === group ? { ...run, state: 'cancelled' as const } : run,
    );
    return [...next, { name, group, cancel, state: 'running' }];
  }

  const mainPush = (run_id: number, run_attempt = 1): Context => ({
    event_name: 'push',
    run_id,
    run_attempt,
    ref: 'refs/heads/main',
    event: {},
  });
  const mainPr = (number: number, run_id: number): Context => ({
    event_name: 'pull_request',
    run_id,
    ref: `refs/pull/${number}/merge`,
    event: { pull_request: { number } },
  });

  it('an older main rerun cannot cancel verification of a newer release', () => {
    // Release N (run 100) finished; release N+1 (run 200) is verifying; someone re-runs run 100.
    let runs = start([], 'release N+1', mainPush(200));
    runs = start(runs, 'rerun of release N', mainPush(100, 2));
    expect(runs.find((run) => run.name === 'release N+1')?.state).toBe('running');
    expect(verifyConcurrency(mainPush(100, 2)).group).not.toBe(verifyConcurrency(mainPush(200)).group);
    expect(verifyConcurrency(mainPush(200)).cancel).toBe(false);
  });

  it('overlapping main merges and manual dispatches verify independently', () => {
    let runs = start([], 'merge N', mainPush(300));
    runs = start(runs, 'merge N+1', mainPush(301));
    runs = start(runs, 'manual dispatch', { ...mainPush(302), event_name: 'workflow_dispatch' });
    expect(runs.every((run) => run.state === 'running')).toBe(true);
    expect(new Set(runs.map((run) => run.group)).size).toBe(3);
  });

  it('still cancels superseded verification for the same pull request only', () => {
    let runs = start([], 'PR 20 push 1', mainPr(20, 400));
    runs = start(runs, 'PR 21 push 1', mainPr(21, 401));
    runs = start(runs, 'PR 20 push 2', mainPr(20, 402));
    expect(runs.map((run) => [run.name, run.state])).toEqual([
      ['PR 20 push 1', 'cancelled'],
      ['PR 21 push 1', 'running'],
      ['PR 20 push 2', 'running'],
    ]);
  });

  it('keeps develop and non-main PR verification cancellable in ci.yml', () => {
    expect(ci).toContain('group: ci-${{ github.event.pull_request.number || github.ref }}');
    expect(ci).toMatch(/group: ci-[^\n]+\n\s+cancel-in-progress: true/);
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

  it('deploys Firestore whenever the release is current, regardless of which files changed', () => {
    const firestoreJob = jobSlice(hosting, 'firestore');
    expect(firestoreJob).toContain('needs: [verify, release-gate]');
    expect(firestoreJob).toContain("if: needs.release-gate.outputs.fresh == 'true'");
    expect(firestoreJob).not.toMatch(/paths|changed|diff/);
  });

  it('runs Hosting only after verify and a successful Firestore deploy (a failed deploy blocks Hosting)', () => {
    const production = jobSlice(hosting, 'production');
    expect(production).toContain('needs: [verify, release-gate, firestore]');
    // Without always(), a failed, cancelled, or skipped Firestore job skips Hosting.
    expect(production).not.toContain('always()');
    expect(production).toContain("needs.release-gate.outputs.fresh == 'true'");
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
  it('keeps stale runs out of the deploy queues with a gate before Firestore and Hosting', () => {
    const gate = jobSlice(hosting, 'release-gate');
    expect(gate).toContain('needs: verify');
    expect(gate).toContain('node scripts/release-freshness.mjs');
    expect(gate).not.toContain('concurrency:');
    expect(gate).not.toContain('id-token: write');
    expect(gate).toContain("github.ref == 'refs/heads/main'");
  });

  it.each([
    ['live Hosting', () => jobSlice(hosting, 'production'), ['Download verified dist', 'Deploy live Hosting']],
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
  it('never uses --force for Firestore or Hosting deploys', () => {
    for (const workflow of [ci, verify, hosting, deployFirestore, notifications]) {
      // Ignore comment lines, which document the rule ("Never add --force").
      const commands = workflow
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('#'))
        .join('\n');
      expect(commands).not.toMatch(/--force\b/);
    }
  });

  it('keeps pull requests away from production Firestore and notification credentials', () => {
    const firestoreJob = hosting.slice(hosting.indexOf('\n  firestore:\n'), hosting.indexOf('\n  production:\n'));
    expect(firestoreJob).toContain('uses: ./.github/workflows/deploy-firestore.yml');
    expect(firestoreJob).not.toContain('pull_request');
    expect(notifications).not.toMatch(/^\s*pull_request\s*:/m);
  });
});
