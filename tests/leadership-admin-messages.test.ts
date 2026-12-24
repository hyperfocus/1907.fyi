import { describe, expect, it } from 'vitest';
import { leadershipAdminText } from '../src/lib/leadership/admin-messages';

const claimsPublicDisplay = /public (leadership )?(directory|page) now shows|on the public page\.|shows it after you publish|show it on the public page/i;

describe('leadership administrator wording', () => {
  it('in static mode never says the public page shows a published entry or photo', () => {
    const text = leadershipAdminText('static');
    const messages = [
      text.saved,
      text.photoAttached,
      text.photoSaved,
      text.altSaved,
      text.photoRemovedPublished,
      text.notePublished,
      text.notePending,
      text.published(true),
      text.published(false),
      text.unpublished,
      text.confirmPublish('Sam Example', 'Administrator'),
    ];
    for (const message of messages) expect(message).not.toMatch(claimsPublicDisplay);
    expect(text.published(true)).toContain('still shows the reviewed roster');
    expect(text.published(true)).toContain('and its photo will appear when the live directory is released');
    expect(text.releaseNote).toContain('nothing you publish appears on the public page until the live directory is released');
  });

  it('in live mode says the public directory shows the entry and has no release note', () => {
    const text = leadershipAdminText('live');
    expect(text.releaseNote).toBe('');
    expect(text.published(true)).toBe('Published with the photo. The public leadership directory now shows this entry.');
    expect(text.published(false)).toBe('Published. The public leadership directory now shows this entry.');
    expect(text.notePublished).toBe('This entry is on the public page.');
  });
});
