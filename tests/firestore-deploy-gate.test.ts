import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decideFirestoreDeploy, gitRunner } from '../scripts/firestore-deploy-gate.mjs';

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

/** Creates a throwaway repository and returns a helper that commits file changes. */
function createRepo() {
  const cwd = mkdtempSync(path.join(tmpdir(), 'firestore-gate-'));
  tempDirs.push(cwd);
  git(cwd, ['init', '-q']);
  git(cwd, ['config', 'user.email', 'ci@example.com']);
  git(cwd, ['config', 'user.name', 'CI']);
  git(cwd, ['config', 'commit.gpgsign', 'false']);

  const commit = (files: Record<string, string>, message: string): string => {
    for (const [file, contents] of Object.entries(files)) {
      const target = path.join(cwd, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, contents);
    }
    git(cwd, ['add', '-A']);
    git(cwd, ['commit', '-q', '-m', message]);
    return git(cwd, ['rev-parse', 'HEAD']);
  };

  return { cwd, commit, run: gitRunner(cwd) };
}

function decide(repo: ReturnType<typeof createRepo>, options: { force?: boolean; baseline: string }) {
  return decideFirestoreDeploy({
    force: options.force ?? false,
    baseline: options.baseline,
    head: git(repo.cwd, ['rev-parse', 'HEAD']),
    git: repo.run,
  });
}

describe('Firestore production deploy gate', () => {
  it('deploys when there is no baseline', () => {
    const repo = createRepo();
    repo.commit({ 'src/page.md': 'one' }, 'initial');
    const decision = decide(repo, { baseline: '' });
    expect(decision.required).toBe(true);
    expect(decision.reason).toContain('no last-successful Firestore deploy baseline');
  });

  it('deploys when the baseline is not a full commit SHA', () => {
    const repo = createRepo();
    repo.commit({ 'src/page.md': 'one' }, 'initial');
    expect(decide(repo, { baseline: 'not-a-sha' }).required).toBe(true);
  });

  it('deploys when the baseline commit is missing from the checkout', () => {
    const repo = createRepo();
    repo.commit({ 'src/page.md': 'one' }, 'initial');
    const missing = '0123456789abcdef0123456789abcdef01234567';
    expect(decide(repo, { baseline: missing }).required).toBe(true);
  });

  it('deploys when the baseline is not an ancestor of HEAD', () => {
    const repo = createRepo();
    const base = repo.commit({ 'src/page.md': 'one' }, 'base');
    git(repo.cwd, ['checkout', '-q', '-b', 'other', base]);
    repo.commit({ 'firestore.rules': 'rules' }, 'other branch');
    git(repo.cwd, ['checkout', '-q', '-']);
    const head = repo.commit({ 'src/page.md': 'two' }, 'main line');
    expect(head).not.toBe(base);
    // Baseline on the other branch; HEAD on main line is not a descendant of it.
    const otherTip = git(repo.cwd, ['rev-parse', 'other']);
    const decision = decide(repo, { baseline: otherTip });
    expect(decision.required).toBe(true);
    expect(decision.reason).toContain('not an ancestor');
  });

  it('skips when HEAD is the baseline commit', () => {
    const repo = createRepo();
    const head = repo.commit({ 'firestore.rules': 'rules' }, 'deployed');
    const decision = decide(repo, { baseline: head });
    expect(decision.required).toBe(false);
  });

  it('skips for editorial changes after the baseline', () => {
    const repo = createRepo();
    const base = repo.commit({ 'firestore.rules': 'rules', 'src/content/a.md': 'a' }, 'deployed');
    repo.commit({ 'src/content/a.md': 'a edited' }, 'editorial');
    repo.commit({ 'src/content/b.md': 'b' }, 'more editorial');
    const decision = decide(repo, { baseline: base });
    expect(decision.required).toBe(false);
    expect(decision.reason).toContain(base.slice(0, 7));
  });

  it('deploys when firestore.rules changed after the baseline', () => {
    const repo = createRepo();
    const base = repo.commit({ 'firestore.rules': 'v1' }, 'deployed');
    repo.commit({ 'firestore.rules': 'v2' }, 'rules change');
    const decision = decide(repo, { baseline: base });
    expect(decision.required).toBe(true);
    expect(decision.reason).toContain('firestore.rules');
  });

  it('deploys when firestore.indexes.json changed after the baseline', () => {
    const repo = createRepo();
    const base = repo.commit({ 'firestore.indexes.json': '{}' }, 'deployed');
    repo.commit({ 'firestore.indexes.json': '{"indexes":[]}' }, 'index change');
    expect(decide(repo, { baseline: base }).required).toBe(true);
  });

  it('deploys for firebase.json, deployment scripts, and deploy workflow changes', () => {
    for (const file of [
      'firebase.json',
      '.firebaserc',
      'scripts/bootstrap-admin.mjs',
      '.github/workflows/deploy-firestore.yml',
      '.github/workflows/firebase-hosting.yml',
    ]) {
      const repo = createRepo();
      const base = repo.commit({ [file]: 'before' }, 'deployed');
      repo.commit({ [file]: 'after' }, `change ${file}`);
      expect(decide(repo, { baseline: base }).required, file).toBe(true);
    }
  });

  it('keeps firestore changes from a failed earlier deploy pending for a later editorial merge', () => {
    // Deploy of commit B succeeded. Commit C changed rules, but its Firestore deploy failed, so the
    // baseline stayed at B. Commit D is editorial only. The gate must still see C's rules change.
    const repo = createRepo();
    const deployed = repo.commit({ 'firestore.rules': 'v1' }, 'last good deploy');
    repo.commit({ 'firestore.rules': 'v2' }, 'rules change whose deploy failed');
    repo.commit({ 'src/content/editorial.md': 'new article' }, 'editorial merge');
    const decision = decide(repo, { baseline: deployed });
    expect(decision.required).toBe(true);
    expect(decision.reason).toContain('firestore.rules');
  });

  it('honours a manual force request even when nothing changed', () => {
    const repo = createRepo();
    const head = repo.commit({ 'src/page.md': 'one' }, 'only');
    const decision = decide(repo, { baseline: head, force: true });
    expect(decision.required).toBe(true);
    expect(decision.reason).toContain('force_firestore');
  });
});
