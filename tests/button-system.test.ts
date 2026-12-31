import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../src/lib/brand';

const css = readFileSync('src/styles/global.css', 'utf8').replace(/\r\n/g, '\n');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(astro|ts)$/.test(entry.name) ? [path] : [];
  });
}

type ClassList = { where: string; classes: string[] };

/** Every quoted string in the source, split into words. Template expressions keep their quoted parts. */
function classLists(): ClassList[] {
  return sources('src').flatMap((path) => {
    const text = readFileSync(path, 'utf8');
    return [...text.matchAll(/(["'`])((?:(?!\1)[^\n])*)\1/g)].map((match) => ({
      where: `${path.replaceAll('\\', '/')}:${text.slice(0, match.index).split('\n').length}`,
      classes: (match[2] ?? '').split(/[\s'"`${}]+/),
    }));
  });
}

function block(selector: string): string {
  const start = css.indexOf(`${selector} {\n`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('\n}', start));
}

function rule(selector: string): string {
  const start = css.indexOf(`  ${selector} {\n`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('\n  }', start));
}

const VARIANTS = ['btn-primary', 'btn-secondary', 'btn-danger'];

describe('button system', () => {
  const lists = classLists();

  it('gives every .btn a variant', () => {
    const buttons = lists.filter(({ classes }) => classes.includes('btn'));
    expect(buttons.length).toBeGreaterThan(100);
    const bare = buttons.filter(({ classes }) => !VARIANTS.some((variant) => classes.includes(variant)));
    expect(bare.map(({ where }) => where)).toEqual([]);
  });

  it('has no hand-styled copies of the filled or outlined button', () => {
    const copies = lists.filter(
      ({ where, classes }) =>
        // Sits on the navy install banner in both themes, where the shared fills would not contrast.
        !where.startsWith('src/components/InstallBanner.astro') &&
        !classes.includes('btn') &&
        !classes.includes('cursor-pointer') &&
        classes.includes('inline-flex') &&
        classes.includes('font-bold') &&
        classes.some((name) => /^min-h-1[12]$/.test(name)) &&
        classes.some((name) => /^rounded/.test(name)) &&
        classes.some((name) => /^(border|border-2|bg-.+)$/.test(name)),
    );
    expect(copies.map(({ where }) => where)).toEqual([]);
  });

  it('keeps a visible fill, border and text color on the base class', () => {
    const base = rule('.btn');
    expect(base).toContain('border: 2px solid var(--btn-line)');
    expect(base).toContain('background: var(--btn-bg)');
    expect(base).toContain('color: var(--btn-fg)');
    expect(base).toContain('--btn-line: var(--border)');
    expect(base).not.toContain('transparent');
    expect(base).toContain('min-height: 3rem');
  });

  it('sets only color roles in variants, so theme and state rules cannot outrank each other', () => {
    for (const variant of VARIANTS) {
      const declarations = rule(`.${variant}`).split('\n').slice(1).filter((line) => line.trim());
      expect(declarations.length, variant).toBeGreaterThan(0);
      for (const line of declarations) expect(line.trim(), variant).toMatch(/^--btn-/);
      expect(css).not.toContain(`.dark .${variant}`);
      expect(css).not.toContain(`.${variant}:hover`);
    }
  });

  it('defines hover, pressed, disabled, loading and success states', () => {
    for (const selector of [
      '.btn:hover',
      '.btn:active',
      ".btn:is(:disabled, [aria-disabled='true']):not(.is-loading)",
      '.btn.is-loading',
      '.btn.is-success:not(.is-loading)',
    ]) {
      expect(css, selector).toContain(`${selector} {`);
    }
  });

  it.each([':root', '.dark'])('keeps button text at WCAG AA in %s', (theme) => {
    const tokens = Object.fromEntries(
      [...block(theme).matchAll(/--([\w-]+): (#[0-9a-f]{6});/gi)].map((match) => [match[1], match[2]!]),
    );
    const pairs: [string, string][] = [
      ['btn-on-primary', 'btn-primary'],
      ['btn-on-primary', 'btn-primary-hover'],
      ['btn-on-danger', 'btn-danger'],
      ['btn-on-success', 'btn-success'],
      ['btn-danger', 'surface'],
      ['heading', 'surface'],
      ['heading', 'surface-muted'],
      ['text-muted', 'surface-muted'],
    ];
    for (const [foreground, background] of pairs) {
      const ratio = contrastRatio(tokens[foreground]!, tokens[background]!);
      expect(ratio, `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
    // Edges that identify the control against the page.
    for (const edge of ['border', 'btn-primary', 'btn-danger']) {
      expect(contrastRatio(tokens[edge]!, tokens.bg!), `${edge} on page`).toBeGreaterThanOrEqual(3);
    }
  });
});
