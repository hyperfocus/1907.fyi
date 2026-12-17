import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio, palette } from '../src/lib/brand';

/** Permanent navy chrome must use fixed light tokens, not theme-dependent cream. */
const navyChromeSources = [
  'src/components/Header.astro',
  'src/components/ThemeToggle.astro',
  'src/components/InstallBanner.astro',
  'src/components/AccountControls.astro',
  'src/components/Footer.astro',
] as const;

/** Light foregrounds intended for deep navy / footer navy plates. */
const lightOnNavyText: Array<[string, string]> = [
  [palette.coastalSand, palette.deepNavy],
  [palette.white, palette.deepNavy],
  [palette.mist, palette.deepNavy],
  [palette.coastalSand, palette.footer],
  [palette.mist, palette.footer],
];

const installButton: Array<[string, string]> = [[palette.deepNavy, palette.coastalSand]];

describe('navy chrome contrast', () => {
  it('keeps fixed light foregrounds WCAG AA on permanent navy', () => {
    for (const [foreground, background] of lightOnNavyText) {
      expect(contrastRatio(foreground, background), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the Install button navy text WCAG AA on fog', () => {
    for (const [foreground, background] of installButton) {
      expect(contrastRatio(foreground, background), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('rejects theme-dark surface as a light foreground on navy', () => {
    expect(
      contrastRatio(palette.surfaceDark, palette.deepNavy),
      'surfaceDark on deepNavy must fail text AA so cream cannot stand in for fog',
    ).toBeLessThan(4.5);
  });

  it('keeps cream aliased to theme surface without redefining the fog token', () => {
    const css = readFileSync(new URL('../src/styles/global.css', import.meta.url), 'utf8');
    expect(css).toMatch(/--color-cream:\s*var\(--surface\)/);
    expect(css).toMatch(/--color-fog:\s*#f8f6f1/i);
    expect(css).toMatch(/\.dark\s*\{[\s\S]*--surface:\s*#2a3642/i);
  });

  it('does not use theme-dependent cream on permanent navy chrome components', () => {
    for (const relative of navyChromeSources) {
      const source = readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');
      expect(source, `${relative} must not use text-cream on navy chrome`).not.toMatch(/\btext-cream\b/);
      expect(source, `${relative} must not use hover:text-cream on navy chrome`).not.toMatch(/\bhover:text-cream\b/);
      expect(source, `${relative} must not use bg-cream for light plates on navy`).not.toMatch(/\bbg-cream\b/);
      expect(source, `${relative} must not use focus:bg-cream for light focus plates`).not.toMatch(/\bfocus:bg-cream\b/);
    }
  });

  it('keeps Install Banner on a fixed light Install control', () => {
    const source = readFileSync(new URL('../src/components/InstallBanner.astro', import.meta.url), 'utf8');
    expect(source).toMatch(/data-install-prompt[\s\S]*?\bbg-fog\b[\s\S]*?\btext-navy-900\b/);
    expect(source).toMatch(/\btext-fog\b/);
    expect(source).toMatch(/\btext-mist\b/);
  });

  it('keeps ThemeToggle and Header icon controls on fog', () => {
    const toggle = readFileSync(new URL('../src/components/ThemeToggle.astro', import.meta.url), 'utf8');
    const header = readFileSync(new URL('../src/components/Header.astro', import.meta.url), 'utf8');
    const account = readFileSync(new URL('../src/components/AccountControls.astro', import.meta.url), 'utf8');
    expect(toggle).toMatch(/\btext-fog\b/);
    expect(header).toMatch(/\btext-fog\b/);
    expect(account).toMatch(/\btext-fog\b/);
  });
});
