import { describe, expect, it } from 'vitest';
import { parseAnnouncementBody, parseInlines } from '../src/lib/announcements/render';

describe('announcement body rendering model', () => {
  it('parses headings, paragraphs, and lists', () => {
    const blocks = parseAnnouncementBody('# Title\n\nFirst line\nsecond line\n\n- one\n- two\n\n1. first\n2. second');
    expect(blocks.map((block) => block.type)).toEqual(['heading', 'paragraph', 'list', 'list']);
    expect(blocks[0]).toEqual({ type: 'heading', level: 2, inlines: [{ type: 'text', text: 'Title' }] });
    expect(blocks[1]).toEqual({ type: 'paragraph', inlines: [{ type: 'text', text: 'First line\nsecond line' }] });
    expect(blocks[2]).toMatchObject({ type: 'list', ordered: false, items: [[{ text: 'one' }], [{ text: 'two' }]] });
    expect(blocks[3]).toMatchObject({ type: 'list', ordered: true });
  });

  it('keeps raw HTML as literal text', () => {
    const blocks = parseAnnouncementBody('<b>not bold</b>');
    expect(blocks).toEqual([{ type: 'paragraph', inlines: [{ type: 'text', text: '<b>not bold</b>' }] }]);
  });

  it('links only http(s) targets and keeps other link syntax literal', () => {
    expect(parseInlines('See [notice](https://example.org/a) now')).toEqual([
      { type: 'text', text: 'See ' },
      { type: 'link', text: 'notice', href: 'https://example.org/a' },
      { type: 'text', text: ' now' },
    ]);
    expect(parseInlines('[x](javascript:alert(1))')).toEqual([{ type: 'text', text: '[x](javascript:alert(1))' }]);
    expect(parseInlines('[x](/relative)')).toEqual([{ type: 'text', text: '[x](/relative)' }]);
  });

  it('supports bold spans', () => {
    expect(parseInlines('Bring **a dish**.')).toEqual([
      { type: 'text', text: 'Bring ' },
      { type: 'strong', text: 'a dish' },
      { type: 'text', text: '.' },
    ]);
  });
});
