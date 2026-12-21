import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyChanges, classifyEvent, mergeCandidatePaths } from '../scripts/classify-changes.mjs';

describe('conditional testing classification', () => {
  it.each([
    [['README.md']],
    [['ROADMAP.md', 'CONTRIBUTING.md', 'AGENTS.md']],
    [['docs/DEPLOYMENT.md', 'docs/ARCHITECTURE.md']],
    [['docs/editorial/Source-review.md']],
  ])('treats repository documentation %j as docs-only', (paths) => {
    expect(classifyChanges(paths).scope).toBe('docs-only');
  });

  it.each([
    ['published website content', ['src/content/learn/officer-training.md']],
    ['application code', ['src/scripts/volunteer-opportunity.ts']],
    ['security rules', ['firestore.rules']],
    ['indexes', ['firestore.indexes.json']],
    ['dependencies', ['package-lock.json']],
    ['notification dependencies', ['services/notifications/package.json']],
    ['configuration', ['firebase.json']],
    ['astro configuration', ['astro.config.mjs']],
    ['workflows', ['.github/workflows/verify.yml']],
    ['test infrastructure', ['tests/browser/volunteer.spec.ts']],
    ['scripts', ['scripts/run-browser-tests.mjs']],
    ['public assets', ['public/sw.js']],
    ['non-Markdown docs', ['docs/ui/article-reading-after-390.png']],
    ['an unknown docs subfolder', ['docs/new-area/notes.md']],
    ['a lowercase lookalike', ['readme.md']],
    ['a Markdown file outside docs', ['src/pages/notes.md']],
    ['a mix of docs and code', ['docs/DEPLOYMENT.md', 'src/lib/site.ts']],
  ])('requires full verification for %s', (_label, paths) => {
    expect(classifyChanges(paths).scope).toBe('full');
  });

  it.each([
    ['an empty diff', []],
    ['an unknown diff', null],
    ['a malformed entry', [42]],
  ])('fails safe to full verification for %s', (_label, paths) => {
    expect(classifyChanges(paths as never).scope).toBe('full');
  });

  it('runs full verification for anything but a pull request', () => {
    const git = () => {
      throw new Error('git must not be consulted');
    };
    for (const eventName of ['push', 'workflow_dispatch', '']) {
      expect(classifyEvent({ eventName, git }).scope).toBe('full');
    }
  });

  it('runs full verification when the checkout is not a two-parent merge candidate', () => {
    const single = (args: string[]) => (args[0] === 'rev-list' ? 'aaa bbb\n' : 'README.md\0');
    expect(mergeCandidatePaths(single)).toBeNull();
    expect(classifyEvent({ eventName: 'pull_request', git: single }).scope).toBe('full');
  });

  it('runs full verification when git fails', () => {
    const failing = () => {
      throw new Error('fatal: bad revision');
    };
    expect(classifyEvent({ eventName: 'pull_request', git: failing }).scope).toBe('full');
  });
});

describe('classification of a real merge candidate', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  function repo() {
    const dir = mkdtempSync(path.join(tmpdir(), 'classify-'));
    dirs.push(dir);
    const git = (args: string[]) =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git(['init', '-q', '-b', 'main']);
    for (const [key, value] of [
      ['user.email', 'ci@example.com'],
      ['user.name', 'CI'],
      ['commit.gpgsign', 'false'],
    ]) {
      git(['config', key, value]);
    }
    mkdirSync(path.join(dir, 'docs'));
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(path.join(dir, 'docs', 'DEPLOYMENT.md'), 'one\n');
    writeFileSync(path.join(dir, 'src', 'site.ts'), 'export {};\n');
    git(['add', '.']);
    git(['commit', '-q', '-m', 'base']);
    return { dir, git };
  }

  /** Builds GitHub's merge candidate: main (first parent) merged with the pull request branch (second parent). */
  function mergeCandidate(change: (dir: string) => void) {
    const { dir, git } = repo();
    git(['checkout', '-q', '-b', 'feature']);
    change(dir);
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'change']);
    git(['checkout', '-q', 'main']);
    writeFileSync(path.join(dir, 'docs', 'ARCHITECTURE.md'), 'main moved\n');
    git(['add', '.']);
    git(['commit', '-q', '-m', 'main moved']);
    git(['merge', '-q', '--no-ff', '--no-edit', 'feature']);
    return git;
  }

  it('classifies a documentation-only pull request as docs-only, ignoring changes already on main', () => {
    const git = mergeCandidate((dir) => writeFileSync(path.join(dir, 'docs', 'DEPLOYMENT.md'), 'two\n'));
    expect(classifyEvent({ eventName: 'pull_request', git })).toMatchObject({ scope: 'docs-only' });
  });

  it('counts both sides of a rename, so moving code into docs is not docs-only', () => {
    const git = mergeCandidate((dir) => {
      rmSync(path.join(dir, 'src', 'site.ts'));
      writeFileSync(path.join(dir, 'docs', 'site.md'), 'export {};\n');
    });
    expect(classifyEvent({ eventName: 'pull_request', git }).scope).toBe('full');
  });

  it('classifies a pull request that touches code as full', () => {
    const git = mergeCandidate((dir) => writeFileSync(path.join(dir, 'src', 'site.ts'), 'export const x = 1;\n'));
    expect(classifyEvent({ eventName: 'pull_request', git }).scope).toBe('full');
  });
});
