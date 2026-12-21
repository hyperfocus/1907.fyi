import { describe, expect, it } from 'vitest';
import { decideBranchVerification } from '../scripts/branch-verification.mjs';

const repository = 'hyperfocus/1907.fyi';

function pr(number: number, overrides: Record<string, unknown> = {}) {
  return {
    number,
    state: 'open',
    head: { ref: 'develop', repo: { full_name: repository } },
    base: { ref: 'main', repo: { full_name: repository } },
    ...overrides,
  };
}

describe('develop push verification routing', () => {
  it('skips a push that an open pull request verifies', () => {
    const result = decideBranchVerification({ eventName: 'push', repository, branch: 'develop', openPullRequests: [pr(32)] });
    expect(result.verify).toBe(false);
    expect(result.reason).toContain('#32');
  });

  it('verifies a push with no open pull request', () => {
    expect(decideBranchVerification({ eventName: 'push', repository, branch: 'develop', openPullRequests: [] }).verify).toBe(true);
  });

  it('fails safe and verifies when pull requests cannot be listed', () => {
    expect(decideBranchVerification({ eventName: 'push', repository, branch: 'develop', openPullRequests: null }).verify).toBe(true);
  });

  it('ignores pull requests from other branches, forks, closed pull requests and other repositories', () => {
    const unrelated = [
      pr(1, { head: { ref: 'feature/x', repo: { full_name: repository } } }),
      pr(2, { head: { ref: 'develop', repo: { full_name: 'someone/1907.fyi' } } }),
      pr(3, { state: 'closed' }),
      pr(4, { base: { ref: 'main', repo: { full_name: 'someone/1907.fyi' } } }),
    ];
    expect(decideBranchVerification({ eventName: 'push', repository, branch: 'develop', openPullRequests: unrelated }).verify).toBe(true);
  });

  it('always verifies pull request events directly', () => {
    expect(
      decideBranchVerification({ eventName: 'pull_request', repository, branch: 'develop', openPullRequests: [pr(32)] }).verify,
    ).toBe(true);
  });
});
