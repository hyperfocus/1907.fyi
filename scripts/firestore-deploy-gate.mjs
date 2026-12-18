#!/usr/bin/env node
/**
 * Decides whether a main-branch run must deploy production Firestore.
 *
 * The baseline is the commit of the last successful production Firestore deploy, stored by
 * deploy-firestore.yml in an Actions cache. Comparing against that commit (not the previous
 * push) means a failed or skipped earlier deploy cannot hide Firestore changes from a later
 * editorial merge. Any uncertainty deploys Firestore:
 * - no baseline (cache missing or evicted)
 * - baseline is malformed, not in the checkout, or not an ancestor of HEAD
 * - the git diff cannot be computed
 * - manual force_firestore input
 *
 * Environment (GitHub Actions):
 * - FORCE_FIRESTORE: "true" to require a deploy regardless of changes
 * - FIRESTORE_BASELINE_FILE: path to the file holding the baseline commit SHA (may be absent)
 * - GITHUB_SHA: commit under deployment (defaults to `git rev-parse HEAD`)
 * - GITHUB_OUTPUT / GITHUB_STEP_SUMMARY: written when present
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Paths whose change requires a production Firestore deploy. Keep in sync with docs/DEPLOYMENT.md. */
export const FIRESTORE_DEPLOY_PATHS = [
  'firestore.rules',
  'firestore.indexes.json',
  'firebase.json',
  '.firebaserc',
  'package.json',
  'package-lock.json',
  'scripts',
  '.github/workflows/deploy-firestore.yml',
  '.github/workflows/firebase-hosting.yml',
  '.github/workflows/firebase-firestore.yml',
];

const SHA_PATTERN = /^[0-9a-f]{40}$/;

/**
 * @param {{ force: boolean, baseline: string, head: string, git: (args: string[]) => { ok: boolean, stdout: string } }} input
 * @returns {{ required: boolean, reason: string }}
 */
export function decideFirestoreDeploy({ force, baseline, head, git }) {
  if (force) return { required: true, reason: 'manual force_firestore input' };

  const base = (baseline ?? '').trim();
  if (!base) {
    return { required: true, reason: 'no last-successful Firestore deploy baseline (cache missing or evicted)' };
  }
  if (!SHA_PATTERN.test(base)) {
    return { required: true, reason: 'Firestore deploy baseline is not a full commit SHA' };
  }
  if (!git(['cat-file', '-e', `${base}^{commit}`]).ok) {
    return { required: true, reason: `baseline ${base.slice(0, 7)} is not present in this checkout` };
  }
  if (!git(['merge-base', '--is-ancestor', base, head]).ok) {
    return { required: true, reason: `baseline ${base.slice(0, 7)} is not an ancestor of ${head.slice(0, 7)}` };
  }

  const diff = git(['diff', '--name-only', base, head, '--', ...FIRESTORE_DEPLOY_PATHS]);
  if (!diff.ok) {
    return { required: true, reason: 'could not compute changes since the baseline' };
  }

  const changed = diff.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  if (changed.length > 0) {
    return {
      required: true,
      reason: `Firestore-relevant changes since ${base.slice(0, 7)}: ${changed.join(', ')}`,
    };
  }
  return { required: false, reason: `no Firestore-relevant changes since ${base.slice(0, 7)}` };
}

/**
 * @param {string} cwd
 * @returns {(args: string[]) => { ok: boolean, stdout: string }}
 */
export function gitRunner(cwd) {
  return (args) => {
    try {
      const stdout = execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 10 * 1024 * 1024,
      });
      return { ok: true, stdout };
    } catch {
      return { ok: false, stdout: '' };
    }
  };
}

function readBaseline(file) {
  if (!file || !existsSync(file)) return '';
  return readFileSync(file, 'utf8');
}

function main() {
  const cwd = process.cwd();
  const git = gitRunner(cwd);
  const head = (process.env.GITHUB_SHA || git(['rev-parse', 'HEAD']).stdout).trim();
  if (!SHA_PATTERN.test(head)) {
    throw new Error('Could not determine the commit under deployment (GITHUB_SHA or git HEAD).');
  }

  const decision = decideFirestoreDeploy({
    force: process.env.FORCE_FIRESTORE === 'true',
    baseline: readBaseline(process.env.FIRESTORE_BASELINE_FILE),
    head,
    git,
  });

  const line = `firestore_required=${decision.required ? 'true' : 'false'}`;
  console.log(line);
  console.log(`reason: ${decision.reason}`);

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const verdict = decision.required
      ? 'Production Firestore will deploy.'
      : 'Production Firestore is unchanged and will be skipped.';
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Firestore deploy gate\n\n${verdict}\n\nReason: ${decision.reason}\n`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
