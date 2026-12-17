import { describe, expect, it } from 'vitest';
import { electionNotificationBlockReason, looksLikeElectionContent } from './shared/election-filter.js';

describe('election filter', () => {
  it('blocks candidate, nomination, and election-schedule wording', () => {
    expect(looksLikeElectionContent('Kitchen help')).toBe(false);
    expect(looksLikeElectionContent('Candidate breakfast')).toBe(true);
    expect(looksLikeElectionContent('Board nominations are posted')).toBe(true);
    expect(looksLikeElectionContent('Election results')).toBe(true);
    expect(electionNotificationBlockReason('Vote for the slate')).toMatch(/permanent election editorial policy/i);
    expect(electionNotificationBlockReason('Lodge breakfast')).toBeNull();
  });
});
