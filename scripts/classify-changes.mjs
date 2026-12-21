#!/usr/bin/env node
/**
 * Decides whether a pull request may skip the emulator rules and browser suites.
 *
 * Only repository documentation that the site, the rules and the browser suites never read qualifies, through an
 * explicit allowlist. Everything else, and every uncertain case, gets full verification:
 * - an event other than a pull request,
 * - a checkout that is not GitHub's two-parent merge candidate,
 * - an empty or unreadable diff,
 * - any path outside the allowlist (including published content, code, dependencies, configuration, rules,
 *   workflows, tests and scripts).
 *
 * A docs-only pull request still runs the static job: type check, lint, unit tests (some read docs/), the
 * notification tests, every build and assertion, and the link and header checks. Only rules and browser are skipped.
 *
 * Environment (GitHub Actions): GITHUB_EVENT_NAME, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Repository documentation only. Published site content lives in src/content/ and never matches. */
export const DOCS_ONLY_ALLOWLIST = [
  /^README\.md$/,
  /^CONTRIBUTING\.md$/,
  /^ROADMAP\.md$/,
  /^AGENTS\.md$/,
  /^docs\/[A-Za-z0-9._-]+\.md$/,
  /^docs\/editorial\/[A-Za-z0-9._-]+\.md$/,
];

/**
 * @param {string[] | null | undefined} paths changed paths (both sides of a rename)
 * @returns {{ scope: 'full' | 'docs-only', reason: string }}
 */
export function classifyChanges(paths) {
  if (!Array.isArray(paths) || paths.length === 0) {
    return { scope: 'full', reason: 'no changed paths could be determined' };
  }
  const outside = paths.filter(
    (file) => typeof file !== 'string' || !DOCS_ONLY_ALLOWLIST.some((pattern) => pattern.test(file)),
  );
  if (outside.length > 0) {
    const shown = outside.slice(0, 5).map(String).join(', ');
    return { scope: 'full', reason: `changes outside repository documentation: ${shown}${outside.length > 5 ? ', …' : ''}` };
  }
  return { scope: 'docs-only', reason: `${paths.length} repository documentation file(s) only` };
}

/**
 * Changed paths of a pull request merge candidate (HEAD) against its base (first parent).
 * Returns null when HEAD is not a two-parent merge or git fails, so the caller runs full verification.
 * @param {(args: string[]) => string} git
 * @returns {string[] | null}
 */
export function mergeCandidatePaths(git) {
  try {
    const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/);
    if (parents.length !== 3) return null;
    const output = git(['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD']);
    return output.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * @param {{ eventName: string, git: (args: string[]) => string }} input
 */
export function classifyEvent({ eventName, git }) {
  if (eventName !== 'pull_request') {
    return { scope: 'full', reason: `${eventName || 'unknown'} events always run full verification` };
  }
  const paths = mergeCandidatePaths(git);
  if (paths === null) return { scope: 'full', reason: 'the checkout is not a readable pull request merge candidate' };
  return classifyChanges(paths);
}

function main() {
  const git = (args) =>
    execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 10 * 1024 * 1024 });
  let result;
  try {
    result = classifyEvent({ eventName: process.env.GITHUB_EVENT_NAME || '', git });
  } catch (error) {
    result = { scope: 'full', reason: `classification failed (${error instanceof Error ? error.message : error})` };
  }
  console.log(`scope=${result.scope}`);
  console.log(`reason: ${result.reason}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `scope=${result.scope}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const verdict =
      result.scope === 'docs-only'
        ? 'Repository documentation only. Static checks, builds and link checks run; rules and browser suites are skipped.'
        : 'Full verification.';
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Change classification\n\n${verdict}\n\nReason: ${result.reason}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
