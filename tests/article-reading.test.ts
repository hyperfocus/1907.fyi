import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');

function read(relative: string) {
  return readFileSync(path.join(root, relative), 'utf8');
}

describe('article reading experience', () => {
  it('uses a compact disclosure toolbar instead of an expanded metadata block', () => {
    const layout = read('src/layouts/DocumentLayout.astro');
    expect(layout).toContain('data-article-details');
    expect(layout).toContain('Article details');
    expect(layout).toContain('data-article-toc');
    expect(layout).toContain('data-print');
    expect(layout).toContain('data-article-details-panel');
    expect(layout).toContain('article-masthead');
    expect(layout).toContain('data-article-title');
    expect(layout).not.toContain('Print this page');
    expect(layout).toMatch(/details[\s\S]*data-article-details/);
    expect(layout).not.toMatch(/class="article-toolbar no-print/);
  });

  it('keeps Sources as a single anchored section', () => {
    const sources = read('src/components/Sources.astro');
    expect(sources).toContain('id="sources"');
    expect(sources).toContain('tabindex="-1"');
  });

  it('removes Install from the footer while More still offers install', () => {
    const footer = read('src/components/Footer.astro');
    expect(footer).not.toMatch(/href="\/install\/"/);
    expect(footer).toContain('Privacy');
    expect(footer).toContain('/about/privacy/');
    expect(footer).toContain('/about/terms/');
    expect(footer).toMatch(/aria-label="Privacy Policy"/);
    expect(footer).toMatch(/aria-label="Terms of Service"/);

    const site = read('src/lib/site.ts');
    expect(site).toContain("href: '/install/'");
    expect(site).toContain('Install the app');
  });

  it('defines outline info and print icons', () => {
    const icon = read('src/components/Icon.astro');
    expect(icon).toContain("'info'");
    expect(icon).toContain("'print'");
  });

  it('opens article details for print even when collapsed on screen', () => {
    const layout = read('src/layouts/DocumentLayout.astro');
    expect(layout).toContain('beforeprint');
    expect(layout).toContain('data-print-opened');
  });
});
