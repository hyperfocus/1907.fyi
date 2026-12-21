#!/usr/bin/env node
/**
 * Decides whether a branch push needs its own full verification.
 *
 * Every push to the head branch of an open pull request also triggers that pull request's verification, which is
 * the authoritative run (firebase-hosting.yml for pull requests into main, ci.yml for other bases). Verifying the
 * push as well would run the same suite twice for the same change, so the push run is skipped.
 *
 * Fails safe: if the open pull requests cannot be listed, the push is verified.
 *
 * Environment (GitHub Actions): GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_REF_NAME, GITHUB_EVENT_NAME,
 * GITHUB_API_URL, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY.
 */

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * @param {{ eventName: string, repository: string, branch: string, openPullRequests: unknown }} input
 * @returns {{ verify: boolean, reason: string }}
 */
export function decideBranchVerification({ eventName, repository, branch, openPullRequests }) {
  if (eventName !== 'push') return { verify: true, reason: `${eventName} events are verified directly` };
  if (!Array.isArray(openPullRequests)) {
    return { verify: true, reason: 'open pull requests could not be listed; verifying this push' };
  }
  const covering = openPullRequests.filter(
    (pr) =>
      pr &&
      pr.state === 'open' &&
      pr.head?.ref === branch &&
      pr.head?.repo?.full_name === repository &&
      pr.base?.repo?.full_name === repository,
  );
  if (covering.length === 0) return { verify: true, reason: `no open pull request from ${branch}` };
  const numbers = covering.map((pr) => `#${pr.number}`).join(', ');
  return { verify: false, reason: `pull request ${numbers} verifies this push; skipping duplicate verification` };
}

async function listOpenPullRequests({ api, token, repository, branch }) {
  const owner = repository.split('/')[0];
  const url = `${api}/repos/${repository}/pulls?state=open&per_page=100&head=${encodeURIComponent(`${owner}:${branch}`)}`;
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function main() {
  const eventName = process.env.GITHUB_EVENT_NAME || '';
  const repository = process.env.GITHUB_REPOSITORY || '';
  const branch = process.env.GITHUB_REF_NAME || '';
  const token = process.env.GITHUB_TOKEN || '';
  const api = process.env.GITHUB_API_URL || 'https://api.github.com';
  const openPullRequests =
    eventName === 'push' && repository && branch && token
      ? await listOpenPullRequests({ api, token, repository, branch })
      : null;
  const result = decideBranchVerification({ eventName, repository, branch, openPullRequests });
  console.log(`verify=${result.verify}`);
  console.log(`reason: ${result.reason}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `verify=${result.verify}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Branch verification\n\n${result.reason}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
