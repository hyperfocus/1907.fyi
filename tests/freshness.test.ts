import { describe, expect, it } from 'vitest';
import { freshnessGuidance, freshnessNote, freshnessNotice } from '../src/lib/freshness';

describe('freshness helpers', () => {
  it('keeps the dated note for details while notice omits the repeated date', () => {
    expect(freshnessNote('site-editorial', '2026-12-16')).toContain('Last verified');
    expect(freshnessNotice('site-editorial', '2026-12-16')).toBe(
      'This page explains the website. It is not a lodge rule.',
    );
    expect(freshnessNotice('site-editorial', '2026-12-16')).not.toContain('Last verified');
  });

  it('surfaces unverified drafts as a visible notice', () => {
    expect(freshnessNotice('moose-international', undefined)).toMatch(/not been verified/i);
  });

  it('keeps recommendation and official-source guidance available without dates', () => {
    expect(freshnessGuidance('recommended-practice')).toMatch(/recommendation/i);
    expect(freshnessGuidance('moose-international')).toMatch(/official source/i);
  });
});
