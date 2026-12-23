#!/usr/bin/env node
/**
 * Verified artifact promotion for Firebase Hosting.
 *
 * Pull request verification builds the deploy artifact once and records where it came from. After the merge,
 * production deploys that same artifact instead of rebuilding or retesting, but only after proving that it is the
 * artifact of a successful, trusted verification of exactly the source tree that landed on main.
 *
 * Commands:
 *   record   (verify.yml static job) Pack dist/ into release/site-dist.tar.gz and write release/provenance.json:
 *            repository, workflow, event, run, tested commit and tree (GitHub's merge candidate for a pull request),
 *            pull request head and base, the public Firebase and organization build configuration, and the archive's
 *            SHA-256.
 *   unpack   Check an archive against its manifest (and optionally an expected SHA-256), then extract it to dist/.
 *   promote  (firebase-hosting.yml, main) Find the verification that covers this main commit and fail closed unless
 *            every check passes. Writes the checked bundle to verified-release/ and unpacks it to dist/.
 *              --source pull-request  the merged pull request's latest firebase-hosting.yml verification run
 *              --source same-run      this run's own verification (explicitly authorized rebuild recovery)
 *   inspect  Read-only dry run of the pull-request checks for an open pull request against an expected tree.
 *
 * The merge commit's SHA differs from the commit verification checked out (refs/pull/N/merge), and a squash or
 * rebase merge differs again. What must match is the source tree: the tree of the main commit has to equal the
 * tree that was tested. A pull request head match alone is not enough, because main may have moved since.
 *
 * Run attempts: a rerun can leave earlier attempts' artifacts on the run, so bundles are named site-release-attempt-<n>.
 * Promotion takes the attempt of the latest static job execution, requires the aggregate to have passed at that
 * attempt or later, exactly one artifact of that name, and a manifest recording that attempt.
 *
 * The artifact zip is held in memory and its SHA-256 compared with GitHub's recorded digest before any entry is
 * read; archives are parsed and validated by release-archive.mjs before anything is written.
 *
 * Fails closed on anything missing, expired, altered, mismatched, unsuccessful or untrusted. It never substitutes
 * another artifact and never rebuilds. Recovery is a separate, explicitly confirmed workflow_dispatch.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTarGz, extractEntries, readArtifactZip, readTarGz } from './release-archive.mjs';

export const MANIFEST_SCHEMA = '1907.fyi/site-release@1';
/** Release bundles are named per run attempt: a rerun can leave earlier attempts' artifacts on the same run. */
export const ARTIFACT_PREFIX = 'site-release-attempt-';
export const STATIC_JOB_NAME = 'verify / Static checks and builds';
export const ARCHIVE_FILE = 'site-dist.tar.gz';
export const MANIFEST_FILE = 'provenance.json';
export const HOSTING_WORKFLOW_PATH = '.github/workflows/firebase-hosting.yml';
export const VERIFY_JOB_NAME = 'verify / verify';
export const CONFIG_KEYS = [
  'PUBLIC_FIREBASE_API_KEY',
  'PUBLIC_FIREBASE_AUTH_DOMAIN',
  'PUBLIC_FIREBASE_PROJECT_ID',
  'PUBLIC_FIREBASE_STORAGE_BUCKET',
  'PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
  'PUBLIC_FIREBASE_APP_ID',
  'PUBLIC_FIREBASE_VAPID_KEY',
  'PUBLIC_ORGANIZATION_OPERATIONS',
];

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export function artifactName(attempt) {
  return `${ARTIFACT_PREFIX}${attempt}`;
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** Public Firebase web configuration and build flags used by the deploy build. Public client config, not secrets. */
export function buildConfig(env) {
  const values = Object.fromEntries(CONFIG_KEYS.map((key) => [key, String(env[key] ?? '').trim()]));
  return { values, sha256: sha256(JSON.stringify(CONFIG_KEYS.map((key) => [key, values[key]]))) };
}

// ---------------------------------------------------------------------------------------------------------------
// Selection

/**
 * The pull request that produced this main commit. Exactly one merged pull request into main whose merge commit is
 * this commit; anything else (a direct push, an ambiguous association) has no verified artifact.
 */
export function selectMergedPullRequest(pulls, { mainSha }) {
  if (!Array.isArray(pulls)) return { failure: 'the pull requests for this commit could not be listed' };
  const merged = pulls.filter(
    (pr) => pr && pr.merged_at && pr.base?.ref === 'main' && pr.merge_commit_sha === mainSha,
  );
  if (merged.length === 0) {
    return { failure: `no pull request into main was merged as ${mainSha.slice(0, 7)} (a direct push has no verified artifact)` };
  }
  if (merged.length > 1) return { failure: `several pull requests claim ${mainSha.slice(0, 7)}` };
  return { pr: merged[0] };
}

/**
 * The latest Hosting verification run for the pull request's final head. Older runs are never used as a fallback:
 * if the newest run for that head failed or is still running, there is nothing to promote.
 */
export function selectVerificationRun(runs, { headSha }) {
  if (!Array.isArray(runs)) return { failure: 'verification runs could not be listed' };
  const candidates = runs
    .filter((run) => run && run.event === 'pull_request' && run.path === HOSTING_WORKFLOW_PATH && run.head_sha === headSha)
    .sort((a, b) => Number(b.id) - Number(a.id));
  if (candidates.length === 0) {
    return { failure: `no pull request verification run exists for the final head ${String(headSha).slice(0, 7)}` };
  }
  return { run: candidates[0] };
}

// ---------------------------------------------------------------------------------------------------------------
// Evaluation (pure)

/**
 * Every check that decides whether an artifact may be promoted. Returns all failures, not just the first.
 *
 * @param {{
 *   source: 'pull-request' | 'same-run' | 'inspect',
 *   repository: string,
 *   mainSha?: string,
 *   mainTree: string,
 *   currentRunId?: string | number,
 *   pr?: any,
 *   run: any,
 *   jobs: any[] | null,
 *   artifacts: any[] | null,
 *   zipSha256?: string | null,
 *   manifest?: any,
 *   archiveSha256?: string | null,
 *   config: { sha256: string },
 * }} input
 * @returns {{ ok: boolean, failures: string[], artifact: any }}
 */
export function evaluateRelease(input) {
  const failures = [];
  const fail = (message) => failures.push(message);
  const { source, repository, mainTree, run, manifest, config } = input;

  if (!SHA_PATTERN.test(String(mainTree))) fail('the main source tree could not be resolved');

  // Pull request identity and trust.
  if (source === 'pull-request' || source === 'inspect') {
    const pr = input.pr;
    if (!pr) fail('no pull request');
    else {
      if (source === 'pull-request') {
        if (!pr.merged_at) fail(`pull request #${pr.number} is not merged`);
        if (pr.merge_commit_sha !== input.mainSha) fail(`pull request #${pr.number} was not merged as this commit`);
      }
      if (pr.base?.ref !== 'main') fail(`pull request #${pr.number} does not target main`);
      if (pr.base?.repo?.full_name !== repository) fail(`pull request #${pr.number} base is not ${repository}`);
      if (pr.head?.repo?.full_name !== repository) {
        fail(`pull request #${pr.number} comes from ${pr.head?.repo?.full_name ?? 'an unknown repository'}; only same-repository verification is trusted`);
      }
      if (!SHA_PATTERN.test(String(pr.head?.sha))) fail(`pull request #${pr.number} head is unknown`);
    }
  }

  // Verification run.
  if (!run) fail('no verification run');
  else {
    if (run.path !== HOSTING_WORKFLOW_PATH) fail(`run ${run.id} is not ${HOSTING_WORKFLOW_PATH}`);
    if (run.repository?.full_name !== repository) fail(`run ${run.id} belongs to another repository`);
    if (run.head_repository?.full_name !== repository) fail(`run ${run.id} ran untrusted code from ${run.head_repository?.full_name ?? 'an unknown repository'}`);
    if (source === 'same-run') {
      if (String(run.id) !== String(input.currentRunId)) fail(`run ${run.id} is not this run`);
      if (run.event !== 'workflow_dispatch') fail(`run ${run.id} is not a manual recovery run`);
      if (run.head_sha !== input.mainSha) fail(`run ${run.id} did not check out this main commit`);
    } else {
      if (run.event !== 'pull_request') fail(`run ${run.id} is a ${run.event} run, not pull request verification`);
      if (input.pr && run.head_sha !== input.pr.head?.sha) fail(`run ${run.id} verified ${String(run.head_sha).slice(0, 7)}, not the final head`);
      if (run.status !== 'completed') fail(`verification run ${run.id} has not completed`);
      if (run.conclusion !== 'success') fail(`verification run ${run.id} concluded ${run.conclusion ?? 'without a result'}`);
    }
  }

  // The latest execution of each verification job (jobs?filter=latest). The bundle comes from the static job's
  // latest attempt; the aggregate must have passed at that attempt or later, so it covers that build. An earlier
  // attempt's bundle, left on the run by a rerun, is never eligible.
  let attempt = null;
  if (!Array.isArray(input.jobs)) fail('the verification jobs could not be listed');
  else {
    const verifyJob = input.jobs.filter((job) => job?.name === VERIFY_JOB_NAME);
    const staticJob = input.jobs.filter((job) => job?.name === STATIC_JOB_NAME);
    if (verifyJob.length !== 1) fail(`the run has ${verifyJob.length === 0 ? 'no' : 'more than one latest'} ${VERIFY_JOB_NAME} job`);
    else if (verifyJob[0].conclusion !== 'success') fail(`${VERIFY_JOB_NAME} concluded ${verifyJob[0].conclusion ?? 'without a result'}`);
    if (staticJob.length !== 1) fail(`the run has ${staticJob.length === 0 ? 'no' : 'more than one latest'} ${STATIC_JOB_NAME} job`);
    else if (staticJob[0].conclusion !== 'success') fail(`${STATIC_JOB_NAME} concluded ${staticJob[0].conclusion ?? 'without a result'}`);
    else if (!Number.isInteger(staticJob[0].run_attempt) || staticJob[0].run_attempt < 1) fail('the static job has no run attempt');
    else {
      attempt = staticJob[0].run_attempt;
      if (verifyJob.length === 1 && !(verifyJob[0].run_attempt >= attempt)) {
        fail(`${VERIFY_JOB_NAME} (attempt ${verifyJob[0].run_attempt}) predates the static build of attempt ${attempt}`);
      }
      if (run && Number.isInteger(run.run_attempt) && run.run_attempt < attempt) fail(`run ${run.id} has no attempt ${attempt}`);
    }
  }

  // Artifact presence and integrity: exactly one bundle with the verified attempt's name.
  let artifact = null;
  if (!Array.isArray(input.artifacts)) fail('the run artifacts could not be listed');
  else if (attempt !== null) {
    const expected = artifactName(attempt);
    const named = input.artifacts.filter((item) => item?.name === expected);
    if (named.length === 0) {
      const others = input.artifacts.filter((item) => String(item?.name).startsWith('site-release')).map((item) => item.name);
      fail(`run ${run?.id} has no ${expected} artifact${others.length ? ` (only ${others.join(', ')}, from other attempts or an older workflow)` : ''}`);
    } else if (named.length > 1) fail(`run ${run?.id} has more than one ${expected} artifact`);
    else {
      artifact = named[0];
      if (artifact.expired) fail(`the ${expected} artifact of run ${run?.id} has expired`);
      if (run && String(artifact.workflow_run?.id) !== String(run.id)) fail('the artifact belongs to another run');
      const digest = String(artifact.digest ?? '');
      if (!/^sha256:[0-9a-f]{64}$/.test(digest)) fail('the artifact has no SHA-256 digest');
      else if (input.zipSha256 !== undefined && input.zipSha256 !== digest.slice('sha256:'.length)) {
        fail('the downloaded artifact does not match its recorded digest (corrupted or altered)');
      }
    }
  }

  // Manifest.
  if (manifest !== undefined) {
    if (!manifest || typeof manifest !== 'object') fail('the provenance manifest is missing or unreadable');
    else {
      if (manifest.schema !== MANIFEST_SCHEMA) fail(`unknown provenance schema ${manifest.schema}`);
      if (manifest.repository !== repository) fail('the manifest names another repository');
      if (run && String(manifest.runId) !== String(run.id)) fail('the manifest was written by another run');
      if (attempt !== null && String(manifest.runAttempt) !== String(attempt)) {
        fail(`the manifest was written by attempt ${manifest.runAttempt}, not the verified attempt ${attempt}`);
      }
      if (!String(manifest.workflowRef ?? '').startsWith(`${repository}/${HOSTING_WORKFLOW_PATH}@`)) {
        fail('the manifest was not written by the Hosting workflow');
      }
      if (manifest.tested?.tree !== mainTree) {
        fail(`the tested source tree ${String(manifest.tested?.tree).slice(0, 7)} differs from main's ${String(mainTree).slice(0, 7)} (main changed after verification, or the wrong pull request)`);
      }
      if (source === 'same-run') {
        if (manifest.event !== 'workflow_dispatch') fail('the manifest is not from the recovery run');
        if (manifest.ref !== 'refs/heads/main') fail('the recovery manifest is not from main');
        if (manifest.tested?.commit !== input.mainSha) fail('the recovery run tested another commit');
      } else {
        const pr = input.pr;
        if (manifest.event !== 'pull_request') fail('the manifest is not from pull request verification');
        if (pr) {
          if (manifest.pullRequest?.number !== pr.number) fail('the manifest names another pull request');
          if (manifest.pullRequest?.headSha !== pr.head?.sha) fail('the manifest tested another pull request head');
          if (manifest.pullRequest?.baseRef !== 'main') fail('the manifest was not verified against main');
          if (manifest.pullRequest?.headRepository !== repository) fail('the manifest names an untrusted head repository');
          const parents = manifest.tested?.parents;
          if (!Array.isArray(parents) || parents.length !== 2 || parents[1] !== pr.head?.sha) {
            fail('the tested commit is not the merge candidate of the final head');
          }
        }
      }
      if (!SHA256_PATTERN.test(String(manifest.dist?.sha256))) fail('the manifest has no archive digest');
      else if (input.archiveSha256 !== undefined && input.archiveSha256 !== manifest.dist.sha256) {
        fail('the site archive does not match the manifest (tampered or corrupted)');
      }
      if (manifest.config?.sha256 !== config.sha256) {
        fail('the build configuration differs from the current production configuration; the artifact was built for other settings');
      }
    }
  }

  return { ok: failures.length === 0, failures, artifact, attempt };
}

// ---------------------------------------------------------------------------------------------------------------
// Archive helpers (parsing and extraction live in release-archive.mjs; no external tar or unzip is used)

function run(cmd, args, options = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...options });
}

export function packDist({ dist, archive }) {
  if (!existsSync(dist)) throw new Error(`${dist} is missing`);
  const { buffer, files } = createTarGz(dist);
  writeFileSync(archive, buffer);
  return { sha256: sha256(buffer), bytes: buffer.length, files };
}

/**
 * Checks the archive's digest against the manifest (and an expected digest) before parsing it, then validates every
 * entry before writing any of them into a fresh dist.
 * @param {{ bundle: string, out: string, expectSha256?: string }} input
 */
export function unpackBundle({ bundle, out, expectSha256 }) {
  const present = existsSync(bundle) ? readdirSync(bundle).sort() : [];
  const expected = [ARCHIVE_FILE, MANIFEST_FILE].sort();
  if (present.join('\n') !== expected.join('\n')) {
    throw new Error(`${bundle} must contain exactly ${expected.join(' and ')}`);
  }
  for (const file of expected) {
    if (!lstatSync(path.join(bundle, file)).isFile()) throw new Error(`${file} in ${bundle} is not a regular file`);
  }
  const manifest = JSON.parse(readFileSync(path.join(bundle, MANIFEST_FILE), 'utf8'));
  const archive = readFileSync(path.join(bundle, ARCHIVE_FILE));
  const actual = sha256(archive);
  if (!SHA256_PATTERN.test(String(manifest.dist?.sha256)) || actual !== manifest.dist.sha256) {
    throw new Error('the site archive does not match its manifest');
  }
  if (expectSha256 !== undefined && actual !== expectSha256) {
    throw new Error('the site archive is not the one promotion verified');
  }
  const entries = readTarGz(archive);
  const files = entries.filter((entry) => entry.type === 'file').length;
  if (files !== manifest.dist.files) throw new Error(`the archive holds ${files} files; the manifest lists ${manifest.dist.files}`);
  rmSync(out, { recursive: true, force: true });
  extractEntries(entries, out);
  return { manifest, sha256: actual };
}

// ---------------------------------------------------------------------------------------------------------------
// GitHub API

export function githubClient({ api, token, repository, fetchImpl = fetch }) {
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  async function get(route) {
    const response = await fetchImpl(`${api}/repos/${repository}${route}`, { headers });
    if (!response.ok) throw new Error(`GitHub API ${route} returned ${response.status}`);
    return response.json();
  }
  async function getOrNull(route) {
    try {
      return await get(route);
    } catch {
      return null;
    }
  }
  /** Artifact zip. The API redirects to storage; the token is never sent to the storage host. */
  async function downloadArtifact(id) {
    const response = await fetchImpl(`${api}/repos/${repository}/actions/artifacts/${id}/zip`, { headers, redirect: 'manual' });
    let body = response;
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('artifact download returned no location');
      body = await fetchImpl(location);
    }
    if (!body.ok) throw new Error(`artifact download returned ${body.status}`);
    return Buffer.from(await body.arrayBuffer());
  }
  return { get, getOrNull, downloadArtifact };
}

/**
 * Collects everything evaluateRelease needs, downloading and opening the artifact only once the run looks eligible.
 * Returns the evaluation plus the extracted bundle directory.
 * @param {{
 *   client: ReturnType<typeof githubClient>,
 *   source: string,
 *   repository: string,
 *   mainSha?: string,
 *   mainTree: string,
 *   currentRunId?: string,
 *   prNumber?: number,
 *   config: { sha256: string },
 *   workDir: string,
 * }} input
 */
export async function collectRelease({ client, source, repository, mainSha, mainTree, currentRunId, prNumber, config, workDir }) {
  let pr;
  let runInfo = null;
  const early = [];
  if (source === 'same-run') {
    runInfo = await client.getOrNull(`/actions/runs/${currentRunId}`);
  } else {
    if (source === 'pull-request') {
      const selected = selectMergedPullRequest(await client.getOrNull(`/commits/${mainSha}/pulls?per_page=100`), { mainSha });
      if (selected.failure) early.push(selected.failure);
      pr = selected.pr;
    } else {
      pr = await client.getOrNull(`/pulls/${prNumber}`);
      if (!pr) early.push(`pull request #${prNumber} could not be read`);
    }
    if (pr) {
      const runs = await client.getOrNull(
        `/actions/workflows/firebase-hosting.yml/runs?event=pull_request&head_sha=${pr.head?.sha}&per_page=100`,
      );
      const selected = selectVerificationRun(runs?.workflow_runs ?? null, { headSha: pr.head?.sha });
      if (selected.failure) early.push(selected.failure);
      runInfo = selected.run ?? null;
    }
  }

  // A partial listing could hide a second candidate, so anything beyond one page is treated as unreadable.
  const complete = (listing, key) =>
    listing && Array.isArray(listing[key]) && !(Number(listing.total_count) > listing[key].length) ? listing[key] : null;
  const jobs = runInfo ? complete(await client.getOrNull(`/actions/runs/${runInfo.id}/jobs?filter=latest&per_page=100`), 'jobs') : null;
  const artifacts = runInfo
    ? complete(await client.getOrNull(`/actions/runs/${runInfo.id}/artifacts?per_page=100`), 'artifacts')
    : null;

  const base = { source, repository, mainSha, mainTree, currentRunId, pr, run: runInfo, jobs, artifacts, config };
  const preliminary = evaluateRelease(base);
  if (early.length > 0 || !preliminary.ok) {
    return { ok: false, failures: [...early, ...preliminary.failures] };
  }

  // The zip stays in memory. Its digest is compared with GitHub's record before a single entry is read.
  const zip = await client.downloadArtifact(preliminary.artifact.id);
  const zipSha256 = sha256(zip);
  const digestCheck = evaluateRelease({ ...base, zipSha256 });
  if (!digestCheck.ok) return { ok: false, failures: digestCheck.failures };

  let contents;
  try {
    contents = readArtifactZip(zip, [MANIFEST_FILE, ARCHIVE_FILE]);
  } catch (error) {
    return { ok: false, failures: [`the artifact is unsafe or malformed: ${error instanceof Error ? error.message : error}`] };
  }
  let manifest = null;
  try {
    manifest = JSON.parse(contents.get(MANIFEST_FILE).toString('utf8'));
  } catch {
    // Reported below as a missing or unreadable manifest.
  }
  const archive = contents.get(ARCHIVE_FILE);
  const result = evaluateRelease({ ...base, zipSha256, manifest, archiveSha256: sha256(archive) });
  if (!result.ok) return { ...result, manifest, pr, run: runInfo };

  const bundle = path.join(workDir, 'bundle');
  mkdirSync(bundle, { recursive: true });
  writeFileSync(path.join(bundle, MANIFEST_FILE), contents.get(MANIFEST_FILE));
  writeFileSync(path.join(bundle, ARCHIVE_FILE), archive);
  return { ...result, manifest, pr, run: runInfo, bundle };
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

function argument(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

function output(values) {
  if (!process.env.GITHUB_OUTPUT) return;
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(''));
}

function summary(markdown) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

function record() {
  const dist = argument('dist') ?? 'dist';
  const out = argument('out') ?? 'release';
  const env = process.env;
  const commit = run('git', ['rev-parse', 'HEAD']).trim();
  if (env.GITHUB_SHA && commit !== env.GITHUB_SHA) throw new Error(`checked out ${commit}, expected ${env.GITHUB_SHA}`);
  const tree = run('git', ['rev-parse', 'HEAD^{tree}']).trim();
  const parents = run('git', ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/).slice(1);
  const event = env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH) ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) : {};
  const pr = event.pull_request;

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const archive = packDist({ dist, archive: path.join(out, ARCHIVE_FILE) });
  const manifest = {
    schema: MANIFEST_SCHEMA,
    repository: env.GITHUB_REPOSITORY ?? '',
    repositoryId: env.GITHUB_REPOSITORY_ID ?? '',
    workflowRef: env.GITHUB_WORKFLOW_REF ?? '',
    event: env.GITHUB_EVENT_NAME ?? '',
    ref: env.GITHUB_REF ?? '',
    runId: env.GITHUB_RUN_ID ?? '',
    runAttempt: env.GITHUB_RUN_ATTEMPT ?? '',
    tested: { commit, tree, parents },
    pullRequest: pr
      ? {
          number: pr.number,
          headSha: pr.head?.sha,
          headRef: pr.head?.ref,
          headRepository: pr.head?.repo?.full_name,
          baseSha: pr.base?.sha,
          baseRef: pr.base?.ref,
        }
      : null,
    config: buildConfig(env),
    dist: { file: ARCHIVE_FILE, ...archive },
    createdAt: new Date().toISOString(),
  };
  writeFileSync(path.join(out, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Recorded ${archive.files} files (${archive.bytes} bytes, sha256 ${archive.sha256}) for tree ${tree}.`);
  summary(`### Release provenance\n\nTested ${commit} (tree ${tree}). Archive sha256 \`${archive.sha256}\`, ${archive.files} files.`);
}

function unpack() {
  const result = unpackBundle({
    bundle: argument('bundle') ?? 'release',
    out: argument('out') ?? 'dist',
    expectSha256: argument('expect-sha256'),
  });
  console.log(`Unpacked verified archive ${result.sha256} (tree ${result.manifest.tested?.tree}).`);
}

async function promote(inspectOnly) {
  const env = process.env;
  const repository = env.GITHUB_REPOSITORY ?? '';
  const token = env.GITHUB_TOKEN ?? '';
  if (!repository || !token) throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are required');
  const source = inspectOnly ? 'inspect' : argument('source');
  if (!['pull-request', 'same-run', 'inspect'].includes(String(source))) throw new Error('--source must be pull-request or same-run');
  const mainSha = inspectOnly ? undefined : (env.RELEASE_SHA || env.GITHUB_SHA || '').trim();
  if (!inspectOnly && !SHA_PATTERN.test(String(mainSha))) throw new Error('the main commit is unknown');
  const mainTree = inspectOnly ? String(argument('tree')) : run('git', ['rev-parse', `${mainSha}^{tree}`]).trim();
  const out = argument('out') ?? 'verified-release';
  const dist = argument('dist') ?? 'dist';
  const workDir = mkdtempSync(path.join(env.RUNNER_TEMP || tmpdir(), 'release-'));
  try {
    const client = githubClient({ api: env.GITHUB_API_URL || 'https://api.github.com', token, repository });
    const result = await collectRelease({
      client,
      source,
      repository,
      mainSha,
      mainTree,
      currentRunId: env.GITHUB_RUN_ID,
      prNumber: Number(argument('pr')),
      config: buildConfig(env),
      workDir,
    });
    if (!result.ok) {
      for (const failure of result.failures) console.error(`::error title=Release promotion refused::${failure}`);
      summary(`### Release promotion refused\n\n${result.failures.map((failure) => `- ${failure}`).join('\n')}\n\nNothing was deployed. See docs/DEPLOYMENT.md, "Recovering a missing or rejected artifact".`);
      process.exitCode = 1;
      return;
    }
    const verifiedSha = result.manifest.dist.sha256;
    const identity = result.pr ? `pull request #${result.pr.number}, ` : '';
    console.log(`Eligible: ${identity}run ${result.run.id} attempt ${result.attempt} (${result.artifact.name}), tree ${mainTree}, archive ${verifiedSha}.`);
    if (inspectOnly) return;
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    for (const file of [MANIFEST_FILE, ARCHIVE_FILE]) copyFileSync(path.join(result.bundle, file), path.join(out, file));
    unpackBundle({ bundle: out, out: dist, expectSha256: verifiedSha });
    output({
      dist_sha256: verifiedSha,
      verification_run: result.run.id,
      verification_attempt: result.attempt,
      pull_request: result.pr?.number ?? '',
    });
    summary(
      [
        '### Verified artifact promoted',
        '',
        '| | |',
        '| --- | --- |',
        `| Main commit | \`${mainSha}\` |`,
        `| Source tree (main = tested) | \`${mainTree}\` |`,
        result.pr ? `| Pull request | #${result.pr.number}, head \`${result.pr.head.sha}\` |` : '| Source | explicitly authorized recovery run |',
        `| Tested commit | \`${result.manifest.tested.commit}\` |`,
        `| Verification run | ${result.run.html_url ?? result.run.id}, attempt ${result.attempt} (\`${result.artifact.name}\`) |`,
        `| Archive sha256 | \`${verifiedSha}\` |`,
        `| Firebase project | \`${result.manifest.config.values.PUBLIC_FIREBASE_PROJECT_ID || '(unset)'}\` |`,
      ].join('\n'),
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const command = process.argv[2];
  if (command === 'record') record();
  else if (command === 'unpack') unpack();
  else if (command === 'promote') await promote(false);
  else if (command === 'inspect') await promote(true);
  else throw new Error('Usage: release-provenance.mjs record|unpack|promote|inspect');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(`::error title=Release provenance failed::${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
