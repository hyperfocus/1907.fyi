import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARCHIVE_FILE,
  ARTIFACT_NAME,
  HOSTING_WORKFLOW_PATH,
  MANIFEST_FILE,
  MANIFEST_SCHEMA,
  VERIFY_JOB_NAME,
  buildConfig,
  collectRelease,
  evaluateRelease,
  githubClient,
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
      repository: { full_name: repository },
      head_repository: { full_name: repository },
    },
    jobs: [
      { name: 'verify / Static checks and builds', conclusion: 'success' },
      { name: VERIFY_JOB_NAME, conclusion: 'success' },
      { name: 'preview', conclusion: 'success' },
    ],
    artifacts: [
      { id: 77, name: ARTIFACT_NAME, expired: false, digest: `sha256:${ZIP_DIGEST}`, workflow_run: { id: runId } },
    ],
    zipSha256: ZIP_DIGEST,
    manifest: {
      schema: MANIFEST_SCHEMA,
      repository,
      workflowRef: `${repository}/${HOSTING_WORKFLOW_PATH}@refs/pull/32/merge`,
      event: 'pull_request',
      ref: 'refs/pull/32/merge',
      runId: String(runId),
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
      expect(refusal((input) => (input.artifacts = []))).toMatch(/no site-release artifact/);
    });

    it('from the previous workflow (site-dist only, no provenance)', () => {
      expect(
        refusal((input) => (input.artifacts = [{ ...input.artifacts![0], name: 'site-dist' }])),
      ).toMatch(/no site-release artifact/);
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
  function fakeGitHub({ zipBody, mutate }: { zipBody: Buffer; mutate?: (input: Input) => void }) {
    const input = structuredClone(eligible());
    input.artifacts![0].digest = `sha256:${sha256(zipBody)}`;
    mutate?.(input);
    const requests: Array<{ url: string; authorization: string | undefined }> = [];
    const routes: Record<string, unknown> = {
      [`/commits/${MAIN_SHA}/pulls?per_page=100`]: [input.pr],
      [`/actions/workflows/firebase-hosting.yml/runs?event=pull_request&head_sha=${input.pr.head.sha}&per_page=100`]: {
        workflow_runs: [input.run],
      },
      [`/actions/runs/${input.run.id}/jobs?filter=latest&per_page=100`]: { jobs: input.jobs },
      [`/actions/runs/${input.run.id}/artifacts?name=${ARTIFACT_NAME}&per_page=100`]: { artifacts: input.artifacts },
    };
    const api = 'https://api.github.test';
    const fetchImpl = async (url: string, init: { headers?: Record<string, string>; redirect?: string } = {}) => {
      requests.push({ url, authorization: init.headers?.Authorization });
      if (url.startsWith('https://storage.test/')) {
        return new Response(new Uint8Array(zipBody), { status: 200 });
      }
      const route = url.slice(`${api}/repos/${repository}`.length);
      if (route === `/actions/artifacts/${input.artifacts![0].id}/zip`) {
        return new Response(null, { status: 302, headers: { location: 'https://storage.test/artifact.zip' } });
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
