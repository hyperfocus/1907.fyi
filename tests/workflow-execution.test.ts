import { readFileSync } from 'node:fs';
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

describe('production Firestore and Hosting ordering', () => {
  it('gates Firestore on a last-successful-deploy baseline, not on the previous push', () => {
    expect(hosting).toContain('firestore-gate:');
    expect(hosting).toContain('node scripts/firestore-deploy-gate.mjs');
    expect(hosting).toContain('actions/cache/restore@v4');
    expect(hosting).toContain('restore-keys: |');
    expect(hosting).toContain('firestore-deployed-');
    expect(deployFirestore).toContain('actions/cache/save@v4');
    expect(deployFirestore).toMatch(/Record successful Firestore deploy baseline\n\s+if: success\(\)/);
  });

  it('runs Hosting after verify and after Firestore succeeded or was intentionally skipped', () => {
    expect(hosting).toContain(
      "needs.firestore.result == 'success' ||\n        (needs.firestore.result == 'skipped' && needs.firestore-gate.outputs.firestore_required == 'false')",
    );
    expect(hosting).toContain("needs.verify.result == 'success'");
    expect(hosting).toContain("needs.firestore-gate.result == 'success'");
    expect(hosting).toMatch(/production:\n\s+needs: \[verify, firestore-gate, firestore\]\n\s+# Runs only/);
  });

  it('keeps the live Hosting and Firestore queues serialized and never cancelled midway', () => {
    expect(hosting).toContain('group: firebase-hosting-live');
    expect(deployFirestore).toContain('group: firebase-firestore-live');
    expect(hosting.match(/cancel-in-progress: false/g)?.length).toBeGreaterThanOrEqual(1);
    expect(deployFirestore).toContain('cancel-in-progress: false');
  });

  it('keeps the manual force input for Firestore recovery', () => {
    expect(hosting).toContain('force_firestore:');
    expect(hosting).toContain("FORCE_FIRESTORE: ${{ inputs.force_firestore == true && 'true' || 'false' }}");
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
