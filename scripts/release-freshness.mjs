#!/usr/bin/env node
/**
 * Refuses a production mutation from a commit that is no longer the current release.
 *
 * Concurrency groups serialize deploys but do not order them by commit. An older run (slow verification,
 * a rerun, or an overlapping merge) could otherwise deploy over a newer release. Each production job runs
 * this check after it holds its concurrency lock and before it authenticates or mutates anything.
 *
 * Modes:
 * - exact (RELEASE_PATHS empty): the commit must equal the current tip of the release branch. Every push to
 *   main starts a Hosting and Firestore release, so a newer tip always has its own release.
 * - paths (RELEASE_PATHS set): the commit must be an ancestor of the tip, and no newer commit may change those
 *   paths. Used by the path-filtered notification workflow, where an unrelated newer commit starts no release.
 *
 * A stale commit is not an error: the check writes fresh=false and the workflow skips the mutation.
 * Fails closed: if the tip cannot be resolved or compared, the script exits 1 and nothing is deployed.
 *
 * Environment (GitHub Actions):
 * - RELEASE_SHA: commit to release (defaults to GITHUB_SHA)
 * - RELEASE_BRANCH: release branch (defaults to main)
 * - RELEASE_PATHS: whitespace-separated paths for paths mode (optional)
 * - GITHUB_OUTPUT / GITHUB_STEP_SUMMARY: written when present
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA_PATTERN = /^[0-9a-f]{40}$/;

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

/**
 * @param {{ sha: string, tip: string, paths?: string[], git: (args: string[]) => { ok: boolean, stdout: string } }} input
 * @returns {{ fresh: boolean, reason: string }}
 */
export function decideReleaseFreshness({ sha, tip, paths = [], git }) {
  if (!SHA_PATTERN.test(sha)) throw new Error(`Release commit is not a full SHA: ${sha}`);
  if (!SHA_PATTERN.test(tip)) throw new Error('Could not resolve the release branch tip.');

  if (sha === tip) return { fresh: true, reason: `${sha.slice(0, 7)} is the current release tip` };

  if (paths.length === 0) {
    return {
      fresh: false,
      reason: `${sha.slice(0, 7)} is superseded by the current tip ${tip.slice(0, 7)}; the newer release deploys instead`,
    };
  }

  if (!git(['merge-base', '--is-ancestor', sha, tip]).ok) {
    return {
      fresh: false,
      reason: `${sha.slice(0, 7)} is not an ancestor of the current tip ${tip.slice(0, 7)}`,
    };
  }
  const diff = git(['diff', '--name-only', sha, tip, '--', ...paths]);
  if (!diff.ok) throw new Error('Could not compare the release commit with the current tip.');
  const changed = diff.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  if (changed.length > 0) {
    return {
      fresh: false,
      reason: `newer commits up to ${tip.slice(0, 7)} change ${changed.join(', ')}; that release deploys instead`,
    };
  }
  return {
    fresh: true,
    reason: `no newer commit up to ${tip.slice(0, 7)} changes the released paths`,
  };
}

/**
 * Resolves the remote tip and decides freshness. Throws (fail closed) when the tip cannot be resolved.
 * @param {{ cwd: string, sha: string, branch?: string, paths?: string[], remote?: string }} input
 */
export function checkReleaseFreshness({ cwd, sha, branch = 'main', paths = [], remote = 'origin' }) {
  const git = gitRunner(cwd);
  let tip = '';
  if (paths.length === 0) {
    const listed = git(['ls-remote', remote, `refs/heads/${branch}`]);
    if (listed.ok) tip = listed.stdout.trim().split(/\s+/)[0] ?? '';
  } else {
    // Paths mode needs the tip commit locally to diff against it.
    const fetched = git(['fetch', '--no-tags', '--quiet', remote, `refs/heads/${branch}`]);
    if (fetched.ok) tip = git(['rev-parse', 'FETCH_HEAD']).stdout.trim();
  }
  return { tip, ...decideReleaseFreshness({ sha, tip, paths, git }) };
}

function main() {
  const sha = (process.env.RELEASE_SHA || process.env.GITHUB_SHA || '').trim();
  const branch = (process.env.RELEASE_BRANCH || 'main').trim();
  const paths = (process.env.RELEASE_PATHS || '').split(/\s+/).filter(Boolean);

  const result = checkReleaseFreshness({ cwd: process.cwd(), sha, branch, paths });
  const line = `fresh=${result.fresh ? 'true' : 'false'}`;
  console.log(line);
  console.log(`reason: ${result.reason}`);
  if (!result.fresh) {
    console.log(`::warning title=Superseded release::${result.reason}. No production change was made.`);
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const verdict = result.fresh ? 'Release is current. Deploying.' : 'Release is superseded. Skipping production changes.';
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Release freshness\n\n${verdict}\n\nReason: ${result.reason}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`::error title=Release freshness check failed::${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
