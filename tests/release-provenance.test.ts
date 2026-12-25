import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARCHIVE_FILE,
  STATIC_JOB_NAME,
  artifactName,
  HOSTING_WORKFLOW_PATH,
  MANIFEST_FILE,
  MANIFEST_SCHEMA,
  METADATA_EDIT_JOB_NAME,
  VERIFY_JOB_NAME,
  buildConfig,
  checkHostingVerification,
  collectRelease,
  evaluateRelease,
  githubClient,
  isMetadataEditRun,
  packDist,
  selectMergedPullRequest,
  selectVerificationRun,
  sha256,
  unpackBundle,
} from '../scripts/release-provenance.mjs';

const repository = 'hyperfocus/1907.fyi';
const fork = 'someone/1907.fyi';
const sha = (c: string) => c.repeat(40);
const MAIN_SHA = sha('a');
const HEAD_SHA = sha('b');
const BASE_SHA = sha('c');
const TESTED_SHA = sha('d');
const TREE = sha('e');
const OTHER_TREE = sha('f');
const ZIP_DIGEST = '1'.repeat(64);
const ARCHIVE_DIGEST = '2'.repeat(64);

const productionEnv = {
  PUBLIC_FIREBASE_API_KEY: 'public-key',
  PUBLIC_FIREBASE_AUTH_DOMAIN: 'fyi-7fa4a.firebaseapp.com',
  PUBLIC_FIREBASE_PROJECT_ID: 'fyi-7fa4a',
  PUBLIC_FIREBASE_STORAGE_BUCKET: 'fyi-7fa4a.appspot.com',
  PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '314903008502',
  PUBLIC_FIREBASE_APP_ID: '1:314903008502:web:abc',
  PUBLIC_FIREBASE_VAPID_KEY: 'public-vapid',
};
const config = buildConfig(productionEnv);

type Input = Parameters<typeof evaluateRelease>[0];

/** A merged pull request whose latest verification passed and whose artifact matches main exactly. */
function eligible(): Input {
  const runId = 9001;
  return {
    source: 'pull-request',
    repository,
    mainSha: MAIN_SHA,
    mainTree: TREE,
    pr: {
      number: 32,
      merged_at: '2026-12-22T00:00:00Z',
      merge_commit_sha: MAIN_SHA,
      base: { ref: 'main', sha: BASE_SHA, repo: { full_name: repository } },
      head: { ref: 'develop', sha: HEAD_SHA, repo: { full_name: repository } },
    },
    run: {
      id: runId,
      path: HOSTING_WORKFLOW_PATH,
      event: 'pull_request',
      head_sha: HEAD_SHA,
      status: 'completed',
      conclusion: 'success',
      run_attempt: 1,
      repository: { full_name: repository },
      head_repository: { full_name: repository },
    },
    jobs: [
      { name: STATIC_JOB_NAME, conclusion: 'success', run_attempt: 1 },
      { name: VERIFY_JOB_NAME, conclusion: 'success', run_attempt: 1 },
      { name: 'preview', conclusion: 'success', run_attempt: 1 },
    ],
    artifacts: [
      { id: 77, name: artifactName(1), expired: false, digest: `sha256:${ZIP_DIGEST}`, workflow_run: { id: runId } },
    ],
    zipSha256: ZIP_DIGEST,
    manifest: {
      schema: MANIFEST_SCHEMA,
      repository,
      workflowRef: `${repository}/${HOSTING_WORKFLOW_PATH}@refs/pull/32/merge`,
      event: 'pull_request',
      ref: 'refs/pull/32/merge',
      runId: String(runId),
      runAttempt: '1',
      tested: { commit: TESTED_SHA, tree: TREE, parents: [BASE_SHA, HEAD_SHA] },
      pullRequest: { number: 32, headSha: HEAD_SHA, headRef: 'develop', headRepository: repository, baseSha: BASE_SHA, baseRef: 'main' },
      config,
      dist: { file: ARCHIVE_FILE, sha256: ARCHIVE_DIGEST, bytes: 10, files: 1 },
    },
    archiveSha256: ARCHIVE_DIGEST,
    config,
  };
}

function refusal(mutate: (input: Input) => void) {
  const input = structuredClone(eligible());
  mutate(input);
  const result = evaluateRelease(input);
  expect(result.ok).toBe(false);
  return result.failures.join('\n');
}

describe('verified artifact promotion', () => {
  it('promotes the matching verified artifact of the merged pull request', () => {
    expect(evaluateRelease(eligible())).toMatchObject({ ok: true, failures: [] });
  });

  it('accepts a merge commit whose SHA differs from the tested merge candidate when the trees match', () => {
    const input = eligible();
    expect(input.manifest.tested.commit).not.toBe(input.mainSha);
    expect(evaluateRelease(input).ok).toBe(true);
  });

  describe('rejects missing, expired, corrupted and mismatched artifacts', () => {
    it('missing', () => {
      expect(refusal((input) => (input.artifacts = []))).toMatch(/no site-release-attempt-1 artifact/);
    });

    it('from the previous workflows (site-dist without provenance, or site-release without an attempt)', () => {
      expect(
        refusal((input) => (input.artifacts = [{ ...input.artifacts![0], name: 'site-dist' }])),
      ).toMatch(/no site-release-attempt-1 artifact/);
      expect(
        refusal((input) => (input.artifacts = [{ ...input.artifacts![0], name: 'site-release' }])),
      ).toMatch(/no site-release-attempt-1 artifact \(only site-release, from other attempts or an older workflow\)/);
    });

    it('expired', () => {
      expect(refusal((input) => (input.artifacts![0].expired = true))).toMatch(/expired/);
    });

    it('corrupted in transit or storage (zip digest)', () => {
      expect(refusal((input) => (input.zipSha256 = '3'.repeat(64)))).toMatch(/does not match its recorded digest/);
    });

    it('without a digest', () => {
      expect(refusal((input) => delete input.artifacts![0].digest)).toMatch(/no SHA-256 digest/);
    });

    it('tampered site archive', () => {
      expect(refusal((input) => (input.archiveSha256 = '4'.repeat(64)))).toMatch(/does not match the manifest/);
    });

    it('unreadable manifest', () => {
      expect(refusal((input) => (input.manifest = null))).toMatch(/manifest is missing or unreadable/);
    });

    it('belonging to another run', () => {
      expect(refusal((input) => (input.artifacts![0].workflow_run.id = 1))).toMatch(/belongs to another run/);
      expect(refusal((input) => (input.manifest.runId = '1'))).toMatch(/written by another run/);
    });

    it('built for another configuration', () => {
      expect(
        refusal((input) => (input.config = buildConfig({ ...productionEnv, PUBLIC_FIREBASE_APP_ID: 'changed' }))),
      ).toMatch(/build configuration differs/);
    });

    it('built with a different organization operations flag', () => {
      expect(
        refusal((input) => (input.config = buildConfig({ ...productionEnv, PUBLIC_ORGANIZATION_OPERATIONS: 'true' }))),
      ).toMatch(/build configuration differs/);
    });

    it('for another pull request or head', () => {
      expect(refusal((input) => (input.manifest.pullRequest.number = 31))).toMatch(/another pull request/);
      expect(refusal((input) => (input.manifest.pullRequest.headSha = sha('9')))).toMatch(/another pull request head/);
      expect(refusal((input) => (input.manifest.tested.parents = [BASE_SHA, sha('9')]))).toMatch(/merge candidate/);
    });

    it('from an unknown schema', () => {
      expect(refusal((input) => (input.manifest.schema = 'other'))).toMatch(/unknown provenance schema/);
    });
  });

  describe('rejects failed or untrusted verification runs', () => {
    it('failed', () => {
      expect(refusal((input) => (input.run.conclusion = 'failure'))).toMatch(/concluded failure/);
    });

    it('cancelled', () => {
      expect(refusal((input) => (input.run.conclusion = 'cancelled'))).toMatch(/concluded cancelled/);
    });

    it('still running', () => {
      expect(refusal((input) => (input.run.status = 'in_progress'))).toMatch(/has not completed/);
    });

    it('whose aggregate verification job did not pass', () => {
      expect(refusal((input) => (input.jobs![1].conclusion = 'failure'))).toMatch(/verify \/ verify concluded failure/);
      expect(refusal((input) => (input.jobs = input.jobs!.filter((job) => job.name !== VERIFY_JOB_NAME)))).toMatch(
        /has no verify \/ verify job/,
      );
    });

    it('from a fork', () => {
      expect(refusal((input) => (input.pr.head.repo.full_name = fork))).toMatch(/only same-repository verification is trusted/);
      expect(refusal((input) => (input.run.head_repository.full_name = fork))).toMatch(/untrusted code/);
      expect(refusal((input) => (input.manifest.pullRequest.headRepository = fork))).toMatch(/untrusted head repository/);
    });

    it('from another workflow or event', () => {
      expect(refusal((input) => (input.run.path = '.github/workflows/ci.yml'))).toMatch(/is not \.github\/workflows\/firebase-hosting\.yml/);
      expect(refusal((input) => (input.run.event = 'push'))).toMatch(/push run/);
      expect(refusal((input) => (input.manifest.workflowRef = `${repository}/.github/workflows/ci.yml@refs/heads/develop`))).toMatch(
        /not written by the Hosting workflow/,
      );
    });

    it('when the run or jobs cannot be read', () => {
      expect(refusal((input) => (input.run = null))).toMatch(/no verification run/);
      expect(refusal((input) => (input.jobs = null))).toMatch(/jobs could not be listed/);
      expect(refusal((input) => (input.artifacts = null))).toMatch(/artifacts could not be listed/);
    });
  });

  describe('run attempts: reruns can leave earlier attempts’ artifacts on the same run', () => {
    const bundle = (attempt: number, id: number) => ({
      id,
      name: artifactName(attempt),
      expired: false,
      digest: `sha256:${ZIP_DIGEST}`,
      workflow_run: { id: 9001 },
    });
    function rerun(staticAttempt: number, verifyAttempt: number, runAttempt: number, artifacts: ReturnType<typeof bundle>[]): Input {
      const input = structuredClone(eligible());
      input.run.run_attempt = runAttempt;
      input.jobs = [
        { name: STATIC_JOB_NAME, conclusion: 'success', run_attempt: staticAttempt },
        { name: VERIFY_JOB_NAME, conclusion: 'success', run_attempt: verifyAttempt },
        { name: 'preview', conclusion: 'success', run_attempt: runAttempt },
      ];
      input.artifacts = artifacts;
      input.manifest.runAttempt = String(staticAttempt);
      return input;
    }

    it('full rerun: selects the latest attempt’s bundle, never the earlier one', () => {
      const result = evaluateRelease(rerun(2, 2, 2, [bundle(1, 71), bundle(2, 72)]));
      expect(result).toMatchObject({ ok: true, attempt: 2 });
      expect(result.artifact.id).toBe(72);
    });

    it('partial rerun of another job: keeps the static attempt’s bundle, which the later aggregate vouched for', () => {
      const result = evaluateRelease(rerun(1, 2, 2, [bundle(1, 71)]));
      expect(result).toMatchObject({ ok: true, attempt: 1 });
      expect(result.artifact.id).toBe(71);
    });

    it('refuses a stale attempt: the latest static build uploaded nothing', () => {
      expect(evaluateRelease(rerun(2, 2, 2, [bundle(1, 71)])).failures.join('\n')).toMatch(
        /no site-release-attempt-2 artifact \(only site-release-attempt-1/,
      );
    });

    it('refuses an ambiguous attempt with two bundles of the same name', () => {
      expect(evaluateRelease(rerun(2, 2, 2, [bundle(2, 72), bundle(2, 73)])).failures.join('\n')).toMatch(
        /more than one site-release-attempt-2 artifact/,
      );
    });

    it('refuses a manifest written by another attempt', () => {
      const input = rerun(2, 2, 2, [bundle(1, 71), bundle(2, 72)]);
      input.manifest.runAttempt = '1';
      expect(evaluateRelease(input).failures.join('\n')).toMatch(/written by attempt 1, not the verified attempt 2/);
    });

    it('refuses an aggregate verdict older than the static build it would vouch for', () => {
      expect(evaluateRelease(rerun(2, 1, 2, [bundle(2, 72)])).failures.join('\n')).toMatch(
        /verify \/ verify \(attempt 1\) predates the static build of attempt 2/,
      );
    });

    it('refuses when the latest attempt failed, even though an earlier attempt passed and left its bundle', () => {
      const input = rerun(1, 1, 2, [bundle(1, 71)]);
      input.run.conclusion = 'failure';
      expect(evaluateRelease(input).ok).toBe(false);
    });

    it('refuses a static job that did not pass or has no attempt, and duplicate latest jobs', () => {
      expect(refusal((input) => (input.jobs![0].conclusion = 'failure'))).toMatch(/Static checks and builds concluded failure/);
      expect(refusal((input) => delete input.jobs![0].run_attempt)).toMatch(/static job has no run attempt/);
      expect(refusal((input) => (input.jobs = input.jobs!.filter((job) => job.name !== STATIC_JOB_NAME)))).toMatch(/no verify \/ Static/);
      expect(refusal((input) => input.jobs!.push({ ...input.jobs![1] }))).toMatch(/more than one latest verify \/ verify/);
    });

    it('rebuild recovery rerun (same run): selects the current attempt’s bundle', () => {
      const input = rerun(2, 2, 2, [bundle(1, 71), bundle(2, 72)]);
      input.source = 'same-run';
      input.currentRunId = '9001';
      delete input.pr;
      Object.assign(input.run, { event: 'workflow_dispatch', head_sha: MAIN_SHA, status: 'in_progress', conclusion: null });
      Object.assign(input.manifest, {
        event: 'workflow_dispatch',
        ref: 'refs/heads/main',
        workflowRef: `${repository}/${HOSTING_WORKFLOW_PATH}@refs/heads/main`,
        pullRequest: null,
        tested: { commit: MAIN_SHA, tree: TREE, parents: [sha('7')] },
      });
      const result = evaluateRelease(input);
      expect(result).toMatchObject({ ok: true, attempt: 2 });
      expect(result.artifact.id).toBe(72);
    });
  });

  describe('base branch changes and stale pull request verification', () => {
    it('refuses when main moved after verification (the merged tree differs from the tested tree)', () => {
      expect(refusal((input) => (input.mainTree = OTHER_TREE))).toMatch(/differs from main/);
    });

    it('refuses when the final head was pushed after the verified run', () => {
      expect(refusal((input) => (input.pr.head.sha = sha('9')))).toMatch(/not the final head/);
    });

    it('selects only runs for the final head, and never falls back to an older run', () => {
      const runs = [
        { id: 1, event: 'pull_request', path: HOSTING_WORKFLOW_PATH, head_sha: sha('9'), conclusion: 'success' },
        { id: 2, event: 'pull_request', path: HOSTING_WORKFLOW_PATH, head_sha: HEAD_SHA, conclusion: 'success' },
        { id: 3, event: 'pull_request', path: HOSTING_WORKFLOW_PATH, head_sha: HEAD_SHA, conclusion: 'failure' },
        { id: 4, event: 'pull_request', path: '.github/workflows/ci.yml', head_sha: HEAD_SHA, conclusion: 'success' },
      ];
      expect(selectVerificationRun(runs, { headSha: HEAD_SHA }).run?.id).toBe(3);
      expect(selectVerificationRun(runs, { headSha: sha('8') }).failure).toMatch(/no pull request verification run/);
      expect(selectVerificationRun(null, { headSha: HEAD_SHA }).failure).toMatch(/could not be listed/);
    });

    it('requires exactly one pull request merged as this main commit', () => {
      const merged = eligible().pr;
      expect(selectMergedPullRequest([merged], { mainSha: MAIN_SHA }).pr).toBe(merged);
      expect(selectMergedPullRequest([], { mainSha: MAIN_SHA }).failure).toMatch(/direct push has no verified artifact/);
      expect(selectMergedPullRequest([{ ...merged, merged_at: null }], { mainSha: MAIN_SHA }).failure).toBeDefined();
      expect(selectMergedPullRequest([{ ...merged, merge_commit_sha: sha('9') }], { mainSha: MAIN_SHA }).failure).toBeDefined();
      expect(selectMergedPullRequest([{ ...merged, base: { ...merged.base, ref: 'develop' } }], { mainSha: MAIN_SHA }).failure).toBeDefined();
      expect(selectMergedPullRequest([merged, { ...merged, number: 33 }], { mainSha: MAIN_SHA }).failure).toMatch(/several/);
      expect(selectMergedPullRequest(null, { mainSha: MAIN_SHA }).failure).toMatch(/could not be listed/);
    });

    it('refuses a pull request that was not merged as this commit', () => {
      expect(refusal((input) => (input.pr.merge_commit_sha = sha('9')))).toMatch(/not merged as this commit/);
      expect(refusal((input) => (input.pr.merged_at = null))).toMatch(/is not merged/);
    });
  });

  describe('explicitly authorized rebuild recovery (same run)', () => {
    function sameRun(): Input {
      const input = structuredClone(eligible());
      input.source = 'same-run';
      input.currentRunId = '9001';
      delete input.pr;
      input.run.event = 'workflow_dispatch';
      input.run.head_sha = MAIN_SHA;
      input.run.status = 'in_progress';
      input.run.conclusion = null;
      input.manifest.event = 'workflow_dispatch';
      input.manifest.ref = 'refs/heads/main';
      input.manifest.workflowRef = `${repository}/${HOSTING_WORKFLOW_PATH}@refs/heads/main`;
      input.manifest.pullRequest = null;
      input.manifest.tested = { commit: MAIN_SHA, tree: TREE, parents: [sha('7')] };
      return input;
    }

    it("promotes this run's own verified build of main", () => {
      expect(evaluateRelease(sameRun())).toMatchObject({ ok: true });
    });

    it('refuses another run, another commit or a failed verification', () => {
      for (const mutate of [
        (input: Input) => (input.currentRunId = '1'),
        (input: Input) => (input.manifest.tested.commit = sha('9')),
        (input: Input) => (input.run.event = 'push'),
        (input: Input) => (input.jobs![1].conclusion = 'failure'),
      ]) {
        const input = sameRun();
        mutate(input);
        expect(evaluateRelease(input).ok).toBe(false);
      }
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Real archives, a real zip and a fake GitHub API

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-provenance-'));
  dirs.push(dir);
  return dir;
}

/** A bundle as verify.yml records it: dist packed into site-dist.tar.gz plus provenance.json. */
function makeBundle(root: string, manifestOverrides: Record<string, unknown> = {}) {
  const dist = path.join(root, 'dist-src');
  mkdirSync(path.join(dist, 'calendar'), { recursive: true });
  writeFileSync(path.join(dist, 'index.html'), '<h1>1907.fyi</h1>');
  writeFileSync(path.join(dist, 'calendar', 'index.html'), '<h1>Calendar</h1>');
  const bundle = path.join(root, 'bundle');
  mkdirSync(bundle);
  const archive = packDist({ dist, archive: path.join(bundle, ARCHIVE_FILE) });
  const manifest = { ...eligible().manifest, dist: { file: ARCHIVE_FILE, ...archive }, ...manifestOverrides };
  writeFileSync(path.join(bundle, MANIFEST_FILE), JSON.stringify(manifest));
  return { bundle, manifest, archive };
}

/** Minimal stored (uncompressed) zip, the same container GitHub serves for an artifact. */
function zip(files: Record<string, Buffer>) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBuffer = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuffer, data);
    centrals.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe('release bundle integrity', () => {
  it('unpacks an intact bundle into dist', () => {
    const root = tempDir();
    const { bundle, archive } = makeBundle(root);
    const out = path.join(root, 'dist');
    expect(unpackBundle({ bundle, out, expectSha256: archive.sha256 }).sha256).toBe(archive.sha256);
    expect(readFileSync(path.join(out, 'calendar', 'index.html'), 'utf8')).toBe('<h1>Calendar</h1>');
  });

  it('refuses a tampered archive before extracting anything', () => {
    const root = tempDir();
    const { bundle } = makeBundle(root);
    appendFileSync(path.join(bundle, ARCHIVE_FILE), 'x');
    const out = path.join(root, 'dist');
    expect(() => unpackBundle({ bundle, out })).toThrow(/does not match its manifest/);
  });

  it('refuses an archive other than the one promotion verified', () => {
    const root = tempDir();
    const { bundle } = makeBundle(root);
    expect(() => unpackBundle({ bundle, out: path.join(root, 'dist'), expectSha256: '5'.repeat(64) })).toThrow(/not the one promotion verified/);
    expect(() => unpackBundle({ bundle, out: path.join(root, 'dist'), expectSha256: '' })).toThrow(/not the one promotion verified/);
  });

  it('refuses an incomplete bundle', () => {
    const root = tempDir();
    const { bundle } = makeBundle(root);
    rmSync(path.join(bundle, MANIFEST_FILE));
    expect(() => unpackBundle({ bundle, out: path.join(root, 'dist') })).toThrow(/must contain exactly/);
  });

  it('refuses a bundle with extra files', () => {
    const root = tempDir();
    const { bundle } = makeBundle(root);
    writeFileSync(path.join(bundle, 'extra.sh'), 'echo');
    expect(() => unpackBundle({ bundle, out: path.join(root, 'dist') })).toThrow(/must contain exactly/);
  });

  it('packs deterministically: the same files give the same archive digest', () => {
    const first = makeBundle(tempDir()).archive;
    const second = makeBundle(tempDir()).archive;
    expect(first.sha256).toBe(second.sha256);
    expect(first.files).toBe(2);
  });
});

describe('promotion against the GitHub API', () => {
  function fakeGitHub({
    zipBody,
    mutate,
    bodies = {},
    artifactTotal,
  }: {
    zipBody: Buffer;
    mutate?: (input: Input) => void;
    /** Zip bodies of further artifacts, by artifact id (artifact 77 serves zipBody). */
    bodies?: Record<number, Buffer>;
    /** total_count reported by the artifact listing, when it differs from the page. */
    artifactTotal?: number;
  }) {
    const input = structuredClone(eligible());
    input.artifacts![0].digest = `sha256:${sha256(zipBody)}`;
    mutate?.(input);
    const zips: Record<number, Buffer> = { 77: zipBody, ...bodies };
    const requests: Array<{ url: string; authorization: string | undefined }> = [];
    const routes: Record<string, unknown> = {
      [`/commits/${MAIN_SHA}/pulls?per_page=100`]: [input.pr],
      [`/actions/workflows/firebase-hosting.yml/runs?event=pull_request&head_sha=${input.pr.head.sha}&per_page=100`]: {
        workflow_runs: [input.run],
      },
      [`/actions/runs/${input.run.id}/jobs?filter=latest&per_page=100`]: { total_count: input.jobs!.length, jobs: input.jobs },
      [`/actions/runs/${input.run.id}/artifacts?per_page=100`]: {
        total_count: artifactTotal ?? input.artifacts!.length,
        artifacts: input.artifacts,
      },
    };
    const api = 'https://api.github.test';
    const fetchImpl = async (url: string, init: { headers?: Record<string, string>; redirect?: string } = {}) => {
      requests.push({ url, authorization: init.headers?.Authorization });
      const stored = url.match(/^https:\/\/storage\.test\/(\d+)\.zip$/);
      if (stored) return new Response(new Uint8Array(zips[Number(stored[1])]), { status: 200 });
      const route = url.slice(`${api}/repos/${repository}`.length);
      const download = route.match(/^\/actions\/artifacts\/(\d+)\/zip$/);
      if (download && Number(download[1]) in zips) {
        return new Response(null, { status: 302, headers: { location: `https://storage.test/${download[1]}.zip` } });
      }
      if (route in routes) return Response.json(routes[route]);
      return new Response('not found', { status: 404 });
    };
    const client = githubClient({ api, token: 'test-token', repository, fetchImpl: fetchImpl as typeof fetch });
    return { client, requests, input };
  }

  function bundleZip(manifestOverrides: Record<string, unknown> = {}) {
    const root = tempDir();
    const { bundle } = makeBundle(root, manifestOverrides);
    return zip({
      [MANIFEST_FILE]: readFileSync(path.join(bundle, MANIFEST_FILE)),
      [ARCHIVE_FILE]: readFileSync(path.join(bundle, ARCHIVE_FILE)),
    });
  }

  async function promote(client: ReturnType<typeof githubClient>) {
    return collectRelease({
      client,
      source: 'pull-request',
      repository,
      mainSha: MAIN_SHA,
      mainTree: TREE,
      config,
      workDir: tempDir(),
    });
  }

  it('downloads, checks and opens the verified bundle, without sending the token to artifact storage', async () => {
    const { client, requests } = fakeGitHub({ zipBody: bundleZip() });
    const result = await promote(client);
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(requests.find((request) => request.url.startsWith('https://storage.test/'))?.authorization).toBeUndefined();
    expect(requests.filter((request) => request.url.startsWith('https://api.github.test')).every((request) => request.authorization === 'Bearer test-token')).toBe(true);
  });

  it('after a full rerun, downloads only the latest attempt’s bundle although the first attempt’s is still listed', async () => {
    const firstAttempt = bundleZip({ runAttempt: '1' });
    const secondAttempt = bundleZip({ runAttempt: '2' });
    const { client, requests } = fakeGitHub({
      zipBody: firstAttempt,
      bodies: { 78: secondAttempt },
      mutate: (input) => {
        input.run.run_attempt = 2;
        for (const job of input.jobs!) job.run_attempt = 2;
        input.artifacts!.push({ ...input.artifacts![0], id: 78, name: artifactName(2), digest: `sha256:${sha256(secondAttempt)}` });
      },
    });
    const result = await promote(client);
    expect(result.failures).toEqual([]);
    expect(result).toMatchObject({ ok: true, attempt: 2, manifest: { runAttempt: '2' } });
    expect(requests.some((request) => request.url.endsWith('/actions/artifacts/78/zip'))).toBe(true);
    expect(requests.some((request) => request.url.endsWith('/actions/artifacts/77/zip'))).toBe(false);
  });

  it('after a partial rerun that did not rebuild, promotes the earlier attempt’s still-verified bundle', async () => {
    const { client } = fakeGitHub({
      zipBody: bundleZip({ runAttempt: '1' }),
      mutate: (input) => {
        input.run.run_attempt = 2;
        input.jobs![1].run_attempt = 2;
        input.jobs![2].run_attempt = 2;
      },
    });
    expect(await promote(client)).toMatchObject({ ok: true, attempt: 1 });
  });

  it('refuses when the artifact listing is incomplete, since a second candidate could be hidden', async () => {
    const { client, requests } = fakeGitHub({ zipBody: bundleZip(), artifactTotal: 150 });
    const result = await promote(client);
    expect(result.failures.join('\n')).toMatch(/artifacts could not be listed/);
    expect(requests.some((request) => request.url.includes('/zip'))).toBe(false);
  });

  it('refuses a download that does not match the artifact digest', async () => {
    const body = bundleZip();
    const { client } = fakeGitHub({ zipBody: body, mutate: (input) => (input.artifacts![0].digest = `sha256:${'6'.repeat(64)}`) });
    const result = await promote(client);
    expect(result.ok).toBe(false);
    expect(result.failures.join('\n')).toMatch(/does not match its recorded digest/);
  });

  it('checks the digest before reading any entry: a mismatched hostile zip is refused on the digest alone, writing nothing', async () => {
    const hostile = zip({ '../../escape.txt': Buffer.from('owned'), [MANIFEST_FILE]: Buffer.from('{}') });
    const { client } = fakeGitHub({ zipBody: hostile, mutate: (input) => (input.artifacts![0].digest = `sha256:${'6'.repeat(64)}`) });
    const workDir = tempDir();
    const result = await collectRelease({ client, source: 'pull-request', repository, mainSha: MAIN_SHA, mainTree: TREE, config, workDir });
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual(['the downloaded artifact does not match its recorded digest (corrupted or altered)']);
    expect(readdirSync(workDir)).toEqual([]);
  });

  it('refuses an unsafe zip whose digest matches, writing nothing', async () => {
    const hostile = zip({ '../../escape.txt': Buffer.from('owned'), [MANIFEST_FILE]: Buffer.from('{}') });
    const { client } = fakeGitHub({ zipBody: hostile });
    const workDir = tempDir();
    const result = await collectRelease({ client, source: 'pull-request', repository, mainSha: MAIN_SHA, mainTree: TREE, config, workDir });
    expect(result.ok).toBe(false);
    expect(result.failures.join('\n')).toMatch(/unsafe or malformed: unexpected artifact entry "..\/..\/escape.txt"/);
    expect(readdirSync(workDir)).toEqual([]);
    expect(existsSync(path.join(workDir, '..', '..', 'escape.txt'))).toBe(false);
  });

  it('writes the bundle only after every check passed', async () => {
    const { client } = fakeGitHub({ zipBody: bundleZip({ tested: { commit: TESTED_SHA, tree: OTHER_TREE, parents: [BASE_SHA, HEAD_SHA] } }) });
    const workDir = tempDir();
    const result = await collectRelease({ client, source: 'pull-request', repository, mainSha: MAIN_SHA, mainTree: TREE, config, workDir });
    expect(result.ok).toBe(false);
    expect(readdirSync(workDir)).toEqual([]);
  });

  it('refuses a bundle whose manifest describes another tree, without returning a bundle to deploy', async () => {
    const { client } = fakeGitHub({ zipBody: bundleZip({ tested: { commit: TESTED_SHA, tree: OTHER_TREE, parents: [BASE_SHA, HEAD_SHA] } }) });
    const result = await promote(client);
    expect(result.ok).toBe(false);
    expect(result.failures.join('\n')).toMatch(/differs from main/);
  });

  it('does not download anything from a failed verification run', async () => {
    const { client, requests } = fakeGitHub({ zipBody: bundleZip(), mutate: (input) => (input.run.conclusion = 'failure') });
    const result = await promote(client);
    expect(result.ok).toBe(false);
    expect(requests.some((request) => request.url.includes('/zip') || request.url.startsWith('https://storage.test/'))).toBe(false);
  });

  it('refuses a direct push with no merged pull request', async () => {
    const { client } = fakeGitHub({ zipBody: bundleZip(), mutate: (input) => (input.pr.merge_commit_sha = sha('9')) });
    const result = await promote(client);
    expect(result.ok).toBe(false);
    expect(result.failures.join('\n')).toMatch(/no pull request into main was merged/);
  });
});

describe('Hosting verification: the merge check for pull requests into main', () => {
  const VERIFY_RUN = 9001;
  const MERGE_CANDIDATE = sha('7');
  const otherConfig = buildConfig({ ...productionEnv, PUBLIC_FIREBASE_PROJECT_ID: 'another-project' });

  const openPr = () => ({
    number: 32,
    state: 'open',
    mergeable: true as boolean | null,
    merge_commit_sha: MERGE_CANDIDATE,
    base: { ref: 'main', sha: BASE_SHA, repo: { full_name: repository } },
    head: { ref: 'develop', sha: HEAD_SHA, repo: { full_name: repository } },
  });
  const hostingRun = (id: number, overrides: Record<string, unknown> = {}) => ({
    id,
    path: HOSTING_WORKFLOW_PATH,
    event: 'pull_request',
    head_sha: HEAD_SHA,
    status: 'completed',
    conclusion: 'success' as string | null,
    run_attempt: 1,
    repository: { full_name: repository },
    head_repository: { full_name: repository },
    ...overrides,
  });
  const ciRun = (id: number) => ({ ...hostingRun(id), path: '.github/workflows/ci.yml' });
  const verificationJobs = (conclusion = 'success') => [
    { name: 'Pull request update', conclusion: 'success', run_attempt: 1 },
    { name: STATIC_JOB_NAME, conclusion, run_attempt: 1 },
    { name: VERIFY_JOB_NAME, conclusion, run_attempt: 1 },
  ];
  const metadataJobs = () => [
    { name: METADATA_EDIT_JOB_NAME, conclusion: 'success', run_attempt: 1 },
    { name: 'verify', conclusion: 'skipped', run_attempt: 1 },
    { name: 'Hosting verification', conclusion: 'success', run_attempt: 1 },
  ];

  function verifiedZip(manifestOverrides: Record<string, unknown> = {}) {
    const { bundle } = makeBundle(tempDir(), manifestOverrides);
    return zip({
      [MANIFEST_FILE]: readFileSync(path.join(bundle, MANIFEST_FILE)),
      [ARCHIVE_FILE]: readFileSync(path.join(bundle, ARCHIVE_FILE)),
    });
  }

  type Run = ReturnType<typeof hostingRun>;
  type World = {
    pr?: ReturnType<typeof openPr> | (() => ReturnType<typeof openPr>);
    runs?: Array<Run | (() => Run)>;
    jobs?: Record<number, unknown[] | null>;
    artifacts?: Record<number, unknown[]>;
    candidateTree?: string;
    zipBody?: Buffer;
    mergedPulls?: unknown[];
  };

  /** A GitHub API double: routes resolve on every request, so a function value can change between polls. */
  function world(options: World = {}) {
    const zipBody = options.zipBody ?? verifiedZip();
    const pr = options.pr ?? openPr();
    const runs = options.runs ?? [hostingRun(VERIFY_RUN)];
    const resolve = <T,>(value: T | (() => T)): T => (typeof value === 'function' ? (value as () => T)() : value);
    const jobs: Record<number, unknown[] | null> = { [VERIFY_RUN]: verificationJobs(), ...options.jobs };
    const artifacts: Record<number, unknown[]> = {
      [VERIFY_RUN]: [{ id: 77, name: artifactName(1), expired: false, digest: `sha256:${sha256(zipBody)}`, workflow_run: { id: VERIFY_RUN } }],
      ...options.artifacts,
    };
    const requests: string[] = [];
    const route = (path: string): unknown => {
      requests.push(path);
      const livePr = resolve(pr);
      const liveRuns = runs.map(resolve);
      if (path === `/pulls/${livePr.number}`) return livePr;
      if (path === `/commits/${MAIN_SHA}/pulls?per_page=100`) return options.mergedPulls ?? null;
      if (path === `/git/commits/${livePr.merge_commit_sha}`) return { tree: { sha: options.candidateTree ?? TREE } };
      const listing = path.match(/^\/actions\/workflows\/firebase-hosting\.yml\/runs\?event=pull_request&head_sha=([0-9a-f]+)&per_page=100$/);
      if (listing) return { workflow_runs: liveRuns };
      const run = path.match(/^\/actions\/runs\/(\d+)$/);
      if (run) return liveRuns.find((item) => String(item.id) === run[1]) ?? null;
      const jobList = path.match(/^\/actions\/runs\/(\d+)\/jobs\?filter=latest&per_page=100$/);
      if (jobList) {
        const list = jobs[Number(jobList[1])];
        return list ? { total_count: list.length, jobs: list } : null;
      }
      const artifactList = path.match(/^\/actions\/runs\/(\d+)\/artifacts\?per_page=100$/);
      if (artifactList) {
        const list = artifacts[Number(artifactList[1])] ?? [];
        return { total_count: list.length, artifacts: list };
      }
      return null;
    };
    const client = {
      get: async (path: string) => {
        const value = route(path);
        if (value === null) throw new Error(`GitHub API ${path} returned 404`);
        return value;
      },
      getOrNull: async (path: string) => route(path),
      downloadArtifact: async (id: number) => {
        requests.push(`download ${id}`);
        if (id !== 77) throw new Error('artifact download returned 404');
        return zipBody;
      },
    } as unknown as ReturnType<typeof githubClient>;
    return { client, requests };
  }

  let sleeps = 0;
  const sleep = async () => {
    sleeps += 1;
  };
  type GateOptions = Partial<Parameters<typeof checkHostingVerification>[0]>;
  const gate = (client: ReturnType<typeof githubClient>, overrides: GateOptions = {}) =>
    checkHostingVerification({
      client,
      repository,
      source: 'this-run',
      prNumber: 32,
      runHead: HEAD_SHA,
      verifyResult: 'success',
      currentRunId: VERIFY_RUN,
      config,
      workDir: tempDir(),
      sleep,
      pollMs: 1,
      timeoutMs: 5,
      ...overrides,
    });
  /** A title or body edit: the check of run 9100, which verified nothing itself. */
  const metadataGate = (client: ReturnType<typeof githubClient>, overrides: GateOptions = {}) =>
    gate(client, { source: 'latest', verifyResult: 'skipped', currentRunId: 9100, ...overrides });
  const failures = (result: { failures: string[] }) => result.failures.join('\n');

  describe('a pull request created targeting main', () => {
    it('passes on its own run’s verification while that run is still in progress', async () => {
      const { client } = world({ runs: [hostingRun(VERIFY_RUN, { status: 'in_progress', conclusion: null })] });
      const result = await gate(client);
      expect(result.failures).toEqual([]);
      expect(result).toMatchObject({ ok: true, attempt: 1, run: { id: VERIFY_RUN } });
    });

    it('compares the tested tree with GitHub’s current merge candidate', async () => {
      const { client, requests } = world();
      await gate(client);
      expect(requests).toContain(`/git/commits/${MERGE_CANDIDATE}`);
    });
  });

  describe('retargeting an existing pull request to main', () => {
    it('passes once the retarget run verified the head that standalone CI had already passed', async () => {
      const { client } = world({ runs: [ciRun(8000), hostingRun(VERIFY_RUN, { status: 'in_progress', conclusion: null })] });
      expect(await gate(client)).toMatchObject({ ok: true, run: { id: VERIFY_RUN } });
    });

    it('fails when the head was verified only by standalone CI (the PR #49 failure)', async () => {
      const { client } = world({ runs: [ciRun(8000)] });
      const result = await metadataGate(client);
      expect(result.ok).toBe(false);
      expect(failures(result)).toMatch(/no pull request verification run exists for the final head/);
    });

    it('lets promotion find the retarget run after the merge, although CI ran first on the same head', async () => {
      const merged = { ...openPr(), state: 'closed', merged_at: '2026-12-25T00:00:00Z', merge_commit_sha: MAIN_SHA };
      const { client } = world({ runs: [ciRun(8000), hostingRun(VERIFY_RUN)], mergedPulls: [merged] });
      const result = await collectRelease({ client, source: 'pull-request', repository, mainSha: MAIN_SHA, mainTree: TREE, config, workDir: tempDir() });
      expect(result.failures).toEqual([]);
      expect(result).toMatchObject({ ok: true, run: { id: VERIFY_RUN } });
    });
  });

  describe('new commits after retargeting', () => {
    it('fails an older head’s check: the new head’s run reports instead', async () => {
      const { client } = world({ pr: { ...openPr(), head: { ...openPr().head, sha: sha('9') } } });
      const result = await gate(client);
      expect(result.ok).toBe(false);
      expect(failures(result)).toMatch(/head moved to 9999999/);
    });

    it('never accepts the previous head’s verification for the new head', async () => {
      const newHead = sha('9');
      const { client } = world({ pr: { ...openPr(), head: { ...openPr().head, sha: newHead } } });
      const result = await metadataGate(client, { runHead: newHead });
      expect(result.ok).toBe(false);
      expect(failures(result)).toMatch(/no pull request verification run exists for the final head 9999999/);
    });
  });

  describe('pull request metadata-only edits', () => {
    it('marks only a classified edit in which no verification job ran', () => {
      expect(isMetadataEditRun(metadataJobs())).toBe(true);
      expect(isMetadataEditRun(verificationJobs())).toBe(false);
      expect(isMetadataEditRun([...metadataJobs(), { name: VERIFY_JOB_NAME, conclusion: 'success' }])).toBe(false);
      expect(isMetadataEditRun([{ name: METADATA_EDIT_JOB_NAME, conclusion: 'failure' }])).toBe(false);
      expect(isMetadataEditRun(null)).toBe(false);
    });

    it('re-checks the existing verification instead of verifying again', async () => {
      const { client, requests } = world({
        runs: [hostingRun(VERIFY_RUN), hostingRun(9100, { status: 'in_progress', conclusion: null })],
        jobs: { 9100: metadataJobs() },
      });
      const result = await metadataGate(client);
      expect(result.failures).toEqual([]);
      expect(result).toMatchObject({ ok: true, run: { id: VERIFY_RUN } });
      expect(requests).not.toContain('/actions/runs/9100/artifacts?per_page=100');
    });

    it('waits for a verification still running, so its check never reports ahead of that run', async () => {
      let polls = 0;
      const running = () => (polls++ < 3 ? hostingRun(VERIFY_RUN, { status: 'in_progress', conclusion: null }) : hostingRun(VERIFY_RUN));
      const { client } = world({ runs: [running, hostingRun(9100, { status: 'in_progress', conclusion: null })], jobs: { 9100: metadataJobs() } });
      sleeps = 0;
      const result = await metadataGate(client, { timeoutMs: 60 });
      expect(result.failures).toEqual([]);
      expect(sleeps).toBeGreaterThan(0);
    });

    it('fails when the verification is still running at the time limit', async () => {
      const { client } = world({ runs: [hostingRun(VERIFY_RUN, { status: 'in_progress', conclusion: null })] });
      const result = await metadataGate(client, { timeoutMs: 2 });
      expect(failures(result)).toMatch(/still running/);
    });

    it('promotes the verified run although later title or body edits ran for the same head', async () => {
      const merged = { ...openPr(), state: 'closed', merged_at: '2026-12-25T00:00:00Z', merge_commit_sha: MAIN_SHA };
      const { client } = world({
        runs: [hostingRun(VERIFY_RUN), hostingRun(9100), hostingRun(9200)],
        jobs: { 9100: metadataJobs(), 9200: metadataJobs() },
        mergedPulls: [merged],
      });
      const result = await collectRelease({ client, source: 'pull-request', repository, mainSha: MAIN_SHA, mainTree: TREE, config, workDir: tempDir() });
      expect(result.failures).toEqual([]);
      expect(result).toMatchObject({ ok: true, run: { id: VERIFY_RUN } });
    });

    it('stays fail-closed: a newer run that is not a marked edit is never passed over', async () => {
      const merged = { ...openPr(), state: 'closed', merged_at: '2026-12-25T00:00:00Z', merge_commit_sha: MAIN_SHA };
      for (const jobs of [verificationJobs('failure'), null]) {
        const { client } = world({ runs: [hostingRun(VERIFY_RUN), hostingRun(9100, { conclusion: 'failure' })], jobs: { 9100: jobs }, mergedPulls: [merged] });
        const result = await collectRelease({ client, source: 'pull-request', repository, mainSha: MAIN_SHA, mainTree: TREE, config, workDir: tempDir() });
        expect(result.ok).toBe(false);
        expect(failures(result)).toMatch(/run 9100/);
      }
    });

    it('skips only identified edits when selecting', () => {
      const runs = [hostingRun(1), hostingRun(2), hostingRun(3)];
      expect(selectVerificationRun(runs, { headSha: HEAD_SHA, skip: new Set(['3']) }).run?.id).toBe(2);
      expect(selectVerificationRun(runs, { headSha: HEAD_SHA, skip: new Set(['1', '2', '3']) }).failure).toMatch(/only title or body edits ran/);
    });
  });

  describe('missing or stale verification artifacts', () => {
    it('fails without the verified attempt’s artifact', async () => {
      const { client } = world({ artifacts: { [VERIFY_RUN]: [] } });
      expect(failures(await gate(client))).toMatch(/has no site-release-attempt-1 artifact/);
    });

    it('fails with an expired artifact', async () => {
      const { client } = world({
        artifacts: { [VERIFY_RUN]: [{ id: 77, name: artifactName(1), expired: true, digest: `sha256:${'1'.repeat(64)}`, workflow_run: { id: VERIFY_RUN } }] },
      });
      expect(failures(await metadataGate(client))).toMatch(/has expired/);
    });

    it('fails when main moved after verification (the merge candidate’s tree differs)', async () => {
      const { client } = world({ candidateTree: OTHER_TREE });
      expect(failures(await gate(client))).toMatch(/differs from main/);
    });

    it('fails when the build configuration changed after verification', async () => {
      const { client } = world();
      expect(failures(await gate(client, { config: otherConfig }))).toMatch(/build configuration differs/);
    });

    it('fails when the artifact was altered', async () => {
      const { client } = world({
        artifacts: { [VERIFY_RUN]: [{ id: 77, name: artifactName(1), expired: false, digest: `sha256:${'6'.repeat(64)}`, workflow_run: { id: VERIFY_RUN } }] },
      });
      expect(failures(await gate(client))).toMatch(/does not match its recorded digest/);
    });

    it('fails on conflicts with main, or when GitHub has no merge candidate yet', async () => {
      expect(failures(await gate(world({ pr: { ...openPr(), mergeable: false } }).client))).toMatch(/conflicts with main/);
      expect(failures(await gate(world({ pr: { ...openPr(), mergeable: null } }).client))).toMatch(/has not computed the merge candidate/);
    });
  });

  describe('no merge without Hosting verification', () => {
    it.each(['skipped', 'cancelled', 'failure', ''])('fails when this run’s verification is %s', async (verifyResult) => {
      const { client, requests } = world();
      const result = await gate(client, { verifyResult });
      expect(result.ok).toBe(false);
      expect(requests).toEqual([]);
    });

    it('fails when the latest verification of the head failed', async () => {
      const { client } = world({ runs: [hostingRun(VERIFY_RUN, { conclusion: 'failure' })], jobs: { [VERIFY_RUN]: verificationJobs('failure') } });
      expect(failures(await metadataGate(client))).toMatch(/concluded failure/);
    });

    it('fails for a closed pull request and for a fork', async () => {
      expect(failures(await gate(world({ pr: { ...openPr(), state: 'closed' } }).client))).toMatch(/is not open/);
      const forked = openPr();
      forked.head.repo.full_name = fork;
      expect(failures(await gate(world({ pr: forked }).client))).toMatch(/only same-repository verification is trusted/);
    });

    it('accepts only the Hosting workflow’s own runs', async () => {
      const { client } = world({ runs: [{ ...hostingRun(VERIFY_RUN), path: '.github/workflows/ci.yml' }] });
      expect(failures(await gate(client))).toMatch(/is not \.github\/workflows\/firebase-hosting\.yml/);
    });
  });
});

describe('recorded tree matches git', () => {
  it('uses the tree object of the checked-out commit', () => {
    const dir = tempDir();
    const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 'ci@example.com']);
    git(['config', 'user.name', 'CI']);
    git(['config', 'commit.gpgsign', 'false']);
    writeFileSync(path.join(dir, 'a.txt'), 'a');
    git(['add', '.']);
    git(['commit', '-q', '-m', 'one']);
    const tree = git(['rev-parse', 'HEAD^{tree}']);
    // A different commit (another message, another parent) with the same content has the same tree.
    git(['commit', '-q', '--allow-empty', '-m', 'two']);
    expect(git(['rev-parse', 'HEAD^{tree}'])).toBe(tree);
    expect(git(['rev-parse', 'HEAD'])).not.toBe(git(['rev-parse', 'HEAD~1']));
  });
});
