import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkReleaseFreshness } from '../scripts/release-freshness.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const directory = tempDirs.pop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
});

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * A bare "origin" plus a working clone. `land` commits and pushes to origin main, like a merge.
 * `checkout` makes a second clone at an older commit, like a workflow run that started earlier.
 */
function createOrigin() {
  const base = mkdtempSync(path.join(tmpdir(), 'release-freshness-'));
  tempDirs.push(base);
  const origin = path.join(base, 'origin.git');
  const work = path.join(base, 'work');
  git(base, ['init', '-q', '--bare', '-b', 'main', origin]);
  git(base, ['clone', '-q', origin, work]);
  for (const [key, value] of [
    ['user.email', 'ci@example.com'],
    ['user.name', 'CI'],
    ['commit.gpgsign', 'false'],
  ]) {
    git(work, ['config', key, value]);
  }
  git(work, ['checkout', '-q', '-b', 'main']);

  const land = (files: Record<string, string>, message: string): string => {
    for (const [file, contents] of Object.entries(files)) {
      const target = path.join(work, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, contents);
    }
    git(work, ['add', '-A']);
    git(work, ['commit', '-q', '-m', message]);
    git(work, ['push', '-q', 'origin', 'HEAD:main', '--force']);
    return git(work, ['rev-parse', 'HEAD']);
  };

  /** Clone of origin checked out at `sha`, as a runner would check out GITHUB_SHA. */
  const runnerAt = (sha: string): string => {
    const runner = mkdtempSync(path.join(base, 'runner-'));
    git(base, ['clone', '-q', origin, runner]);
    git(runner, ['checkout', '-q', sha]);
    return runner;
  };

  return { work, origin, land, runnerAt };
}

// Each case builds real git fixtures on disk. Under full-suite parallel load that can exceed the
// 5s default, so the budget is raised for this file only. Assertions are unchanged.
const GIT_FIXTURE_TIMEOUT_MS = 30_000;

describe('production release freshness', { timeout: GIT_FIXTURE_TIMEOUT_MS }, () => {
  it('deploys the current tip', () => {
    const repo = createOrigin();
    const tip = repo.land({ 'src/a.md': 'a' }, 'release');
    const result = checkReleaseFreshness({ cwd: repo.runnerAt(tip), sha: tip });
    expect(result.fresh).toBe(true);
  });

  it('skips an out-of-order release whose newer commit already landed', () => {
    // Merge N starts first but verifies slowly. Merge N+1 lands before N reaches its deploy job.
    const repo = createOrigin();
    const older = repo.land({ 'src/a.md': 'n' }, 'merge N');
    const newer = repo.land({ 'src/a.md': 'n+1' }, 'merge N+1');
    const olderRun = checkReleaseFreshness({ cwd: repo.runnerAt(older), sha: older });
    expect(olderRun.fresh).toBe(false);
    expect(olderRun.tip).toBe(newer);
    expect(olderRun.reason).toContain('superseded');
    expect(checkReleaseFreshness({ cwd: repo.runnerAt(newer), sha: newer }).fresh).toBe(true);
  });

  it('refuses a rerun of an older commit after newer releases', () => {
    const repo = createOrigin();
    const firstRelease = repo.land({ 'firestore.rules': 'v1' }, 'release 1');
    repo.land({ 'firestore.rules': 'v2' }, 'release 2');
    repo.land({ 'src/a.md': 'editorial' }, 'release 3');
    // "Re-run all jobs" on release 1's workflow run checks out release 1 again.
    const rerun = checkReleaseFreshness({ cwd: repo.runnerAt(firstRelease), sha: firstRelease });
    expect(rerun.fresh).toBe(false);
  });

  it('refuses even when the newer commit only reverted the older change (exact mode)', () => {
    const repo = createOrigin();
    repo.land({ 'firestore.rules': 'v1' }, 'base');
    const change = repo.land({ 'firestore.rules': 'v2' }, 'rules v2');
    const revert = repo.land({ 'firestore.rules': 'v1' }, 'revert rules v2');
    expect(checkReleaseFreshness({ cwd: repo.runnerAt(change), sha: change }).fresh).toBe(false);
    expect(checkReleaseFreshness({ cwd: repo.runnerAt(revert), sha: revert }).fresh).toBe(true);
  });

  it('fails closed when the release branch tip cannot be resolved', () => {
    const repo = createOrigin();
    const tip = repo.land({ 'src/a.md': 'a' }, 'release');
    expect(() => checkReleaseFreshness({ cwd: repo.runnerAt(tip), sha: tip, branch: 'missing-branch' })).toThrow(
      /Could not resolve/,
    );
    expect(() =>
      checkReleaseFreshness({ cwd: repo.runnerAt(tip), sha: tip, remote: 'no-such-remote' }),
    ).toThrow(/Could not resolve/);
  });

  it('rejects a malformed release commit', () => {
    const repo = createOrigin();
    const tip = repo.land({ 'src/a.md': 'a' }, 'release');
    expect(() => checkReleaseFreshness({ cwd: repo.runnerAt(tip), sha: 'abc' })).toThrow(/full SHA/);
  });
});

describe('path-scoped release freshness (notification service)', { timeout: GIT_FIXTURE_TIMEOUT_MS }, () => {
  const paths = ['services/notifications', '.github/workflows/firebase-notifications.yml'];

  it('stays fresh when newer commits do not touch the service', () => {
    const repo = createOrigin();
    const service = repo.land({ 'services/notifications/index.js': 'v1' }, 'service change');
    repo.land({ 'src/content/a.md': 'editorial' }, 'editorial merge');
    const result = checkReleaseFreshness({ cwd: repo.runnerAt(service), sha: service, paths });
    expect(result.fresh).toBe(true);
  });

  it('is superseded by a newer service change', () => {
    const repo = createOrigin();
    const older = repo.land({ 'services/notifications/index.js': 'v1' }, 'service v1');
    repo.land({ 'services/notifications/index.js': 'v2' }, 'service v2');
    const result = checkReleaseFreshness({ cwd: repo.runnerAt(older), sha: older, paths });
    expect(result.fresh).toBe(false);
    expect(result.reason).toContain('services/notifications/index.js');
  });

  it('is superseded by a newer notification workflow change', () => {
    const repo = createOrigin();
    const older = repo.land({ 'services/notifications/index.js': 'v1' }, 'service v1');
    repo.land({ '.github/workflows/firebase-notifications.yml': 'changed' }, 'workflow change');
    expect(checkReleaseFreshness({ cwd: repo.runnerAt(older), sha: older, paths }).fresh).toBe(false);
  });

  it('refuses a commit that is no longer in main history', () => {
    const repo = createOrigin();
    const base = repo.land({ 'src/a.md': 'base' }, 'base');
    const dropped = repo.land({ 'services/notifications/index.js': 'v1' }, 'later dropped');
    const runner = repo.runnerAt(dropped);
    // Rewrite main to drop the commit (force push), then add new history.
    git(repo.work, ['reset', '-q', '--hard', base]);
    repo.land({ 'src/b.md': 'b' }, 'rewritten history');
    const result = checkReleaseFreshness({ cwd: runner, sha: dropped, paths });
    expect(result.fresh).toBe(false);
    expect(result.reason).toContain('not an ancestor');
  });
});
