import { describe, expect, it } from 'vitest';
import {
  isSavedItemType,
  savedItemDocumentId,
} from '../src/lib/saved/types';

describe('saved item identifiers', () => {
  it('builds deterministic ids and rejects unsafe source ids', () => {
    expect(savedItemDocumentId('article', 'privacy')).toBe('article_privacy');
    expect(savedItemDocumentId('calendar', 'evt1', '2026-12-20')).toBe('calendar_evt1_2026-12-20');
    expect(() => savedItemDocumentId('article', '../evil')).toThrow(/invalid/i);
    expect(() => savedItemDocumentId('calendar', 'evt1', 'not-a-date')).toThrow(/occurrence/i);
    expect(isSavedItemType('volunteer')).toBe(true);
    expect(isSavedItemType('membership')).toBe(false);
  });
});
