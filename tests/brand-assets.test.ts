import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');
const publicDir = path.join(root, 'public');

describe('approved brand files', () => {
  it('keeps the supplied pine-and-river logos', () => {
    for (const name of ['logo-light.svg', 'logo-dark.svg', 'logo-navy.svg']) {
      const svg = readFileSync(path.join(publicDir, 'brand', name), 'utf8');
      expect(svg).toContain('M25 9 L8 38 H18 L4 57 H46 L32 38 H42 Z');
      expect(svg).toContain('Your Lodge. Your Membership.');
    }
    expect(readFileSync(path.join(publicDir, 'brand', 'logo-navy.svg'), 'utf8')).toContain('#16324F');
    expect(readFileSync(path.join(publicDir, 'brand', 'logo-light.svg'), 'utf8')).toContain('#3F6B57');
    expect(readFileSync(path.join(publicDir, 'brand', 'logo-dark.svg'), 'utf8')).toContain('#8DB39A');
  });

  it('does not publish the developer asset note or a nested public copy', () => {
    expect(existsSync(path.join(publicDir, 'README.md'))).toBe(false);
    expect(existsSync(path.join(publicDir, 'public'))).toBe(false);
    const markdown = readdirSync(publicDir).filter((name) => name.endsWith('.md'));
    expect(markdown).toEqual([]);
  });
});

describe('derived images', () => {
  it('uses the expected pixel sizes', async () => {
    const sizes: Record<string, [number, number]> = {
      'og.png': [1200, 630],
      'favicon-32x32.png': [32, 32],
      'favicon-16x16.png': [16, 16],
      'favicon-48x48.png': [48, 48],
      'apple-touch-icon.png': [180, 180],
      'icons/icon-192.png': [192, 192],
      'icons/icon-512.png': [512, 512],
      'icons/icon-maskable-512.png': [512, 512],
    };
    for (const [file, [width, height]] of Object.entries(sizes)) {
      const metadata = await sharp(path.join(publicDir, file)).metadata();
      expect(metadata.width, file).toBe(width);
      expect(metadata.height, file).toBe(height);
    }
    expect(existsSync(path.join(publicDir, 'icons', 'apple-touch-icon.png'))).toBe(false);
  });
});

describe('layout references', () => {
  const layout = readFileSync(path.join(root, 'src', 'layouts', 'BaseLayout.astro'), 'utf8');
  const wordmark = readFileSync(path.join(root, 'src', 'components', 'Wordmark.astro'), 'utf8');

  it('points at the supplied icons and the dark logo', () => {
    expect(layout).toContain('href="/favicon.svg"');
    expect(layout).toContain('href="/favicon.ico"');
    expect(layout).toContain('href="/apple-touch-icon.png"');
    expect(layout).not.toContain('/icons/apple-touch-icon.png');
    expect(wordmark).toContain('/brand/logo-dark.svg');
    expect(existsSync(path.join(root, 'src', 'assets', 'brand', 'wordmark.svg'))).toBe(false);
    expect(existsSync(path.join(root, 'src', 'assets', 'og.svg'))).toBe(false);
  });
});
