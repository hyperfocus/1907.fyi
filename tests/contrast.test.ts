import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio, palette, textContrasts, uiContrasts } from '../src/lib/brand';

describe('palette contrast', () => {
  it('keeps text pairs at WCAG AA', () => {
    for (const [foreground, background] of textContrasts) {
      expect(contrastRatio(foreground, background), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps interface marks at WCAG AA for non-text', () => {
    for (const [foreground, background] of uiContrasts) {
      expect(contrastRatio(foreground, background), `${foreground} on ${background}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('does not treat brand amber or river blue as small text on sand', () => {
    expect(contrastRatio(palette.amber, palette.coastalSand)).toBeLessThan(4.5);
    expect(contrastRatio(palette.river, palette.coastalSand)).toBeLessThan(4.5);
    expect(contrastRatio(palette.river, palette.coastalSand)).toBeGreaterThanOrEqual(3);
  });

  it('uses the same hex values in the stylesheet', () => {
    const css = readFileSync(new URL('../src/styles/global.css', import.meta.url), 'utf8').toLowerCase();
    for (const hex of Object.values(palette)) {
      expect(css, hex).toContain(hex.toLowerCase());
    }
  });
});
