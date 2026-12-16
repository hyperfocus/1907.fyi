import { describe, expect, it } from 'vitest';
import { isVisible } from '../src/lib/publish';

describe('isVisible', () => {
  it('hides drafts in production', () => {
    expect(isVisible(true, true)).toBe(false);
    expect(isVisible(false, true)).toBe(true);
  });

  it('shows drafts during local development', () => {
    expect(isVisible(true, false)).toBe(true);
    expect(isVisible(false, false)).toBe(true);
  });
});
