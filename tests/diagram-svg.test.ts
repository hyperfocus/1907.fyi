import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertSafeDiagramSvg } from '../scripts/diagram-svg-safety.mjs';

const root = process.cwd();
const sourceDir = path.join(root, 'src/lib/diagrams/mermaid');
const outputDir = path.join(root, 'src/generated/diagrams');

function hashSources() {
  const hash = createHash('sha256');
  for (const file of readdirSync(sourceDir).sort()) {
    hash.update(file);
    hash.update(readFileSync(path.join(sourceDir, file)));
  }
  hash.update(readFileSync(path.join(root, 'scripts/generate-diagrams.mjs')));
  hash.update(readFileSync(path.join(root, 'scripts/diagram-svg-safety.mjs')));
  hash.update('mermaid@13.0.0');
  return hash.digest('hex');
}

describe('generated educational diagram SVGs', () => {
  const files = readdirSync(outputDir).filter((file) => file.endsWith('.svg')).sort();

  it('commits a pinned Mermaid renderer and matching generated graphics', () => {
    const manifest = JSON.parse(readFileSync(path.join(outputDir, 'manifest.json'), 'utf8')) as {
      mermaid: string;
      sourceHash: string;
    };
    expect(manifest.mermaid).toBe('13.0.0');
    expect(manifest.sourceHash).toBe(hashSources());
    expect(files).toHaveLength(32);
    expect(readFileSync(path.join(root, 'package.json'), 'utf8')).toContain('"mermaid": "13.0.0"');
    expect(readFileSync(path.join(root, 'src/components/diagrams/FlowchartGraphic.astro'), 'utf8')).not.toMatch(
      /cdn|mermaid\.min|jsdelivr/i,
    );
  });

  it('keeps generated SVGs free of executable content and external resources', () => {
    for (const file of files) {
      const svg = readFileSync(path.join(outputDir, file), 'utf8');
      expect(() => assertSafeDiagramSvg(svg, file)).not.toThrow();
      expect(svg).toContain('<svg');
      expect(svg).not.toMatch(/<script|foreignObject|javascript:/i);
    }
  });

  it('keeps mobile graphics narrow enough to read without shrinking a desktop tree', () => {
    for (const file of files.filter((name) => name.includes('-mobile-'))) {
      const svg = readFileSync(path.join(outputDir, file), 'utf8');
      const width = Number(svg.match(/viewBox="[^"]*? ([0-9.]+) ([0-9.]+)"/)?.[1]);
      expect(width, file).toBeLessThanOrEqual(360);
    }
    const committeeDesktop = readFileSync(path.join(outputDir, 'committee-decision-desktop-light.svg'), 'utf8');
    expect(committeeDesktop).toContain('polygon');
    expect(committeeDesktop).toContain('Routine planning');
    const written = readFileSync(path.join(outputDir, 'written-new-business-desktop-light.svg'), 'utf8');
    expect(written).toContain('polygon');
    expect(written).toContain('Membership decision');
    expect(written).toContain('required?');
  });

  it('keeps multiline labels spaced and diagrams at intrinsic size', () => {
    for (const file of files) {
      const svg = readFileSync(path.join(outputDir, file), 'utf8');
      expect(svg, file).not.toMatch(/\swidth="100%"/);
      const fontSize = file.includes('-mobile-') ? 15 : 16;
      for (const text of svg.matchAll(/<text[\s\S]*?<\/text>/g)) {
        const tspans = [...text[0].matchAll(/<tspan[^>]*\sy="([^"]+)"/g)].map((match) => Number(match[1]));
        for (let i = 1; i < tspans.length; i += 1) {
          expect(tspans[i] - tspans[i - 1], file).toBeGreaterThanOrEqual(fontSize * 1.2);
        }
      }
    }
    const lodge = readFileSync(path.join(sourceDir, 'lodge-governance.mmd'), 'utf8');
    expect(lodge).toContain('Elects applicable');
    expect(lodge).toContain('Appoints committee');
    expect(lodge).toContain('Considers lodge business');
    expect(lodge).toContain('Reports to');
    expect(lodge).toContain('B --- Considers');
    expect(lodge).toContain('B --- P');
    expect(lodge).not.toMatch(/Considers\s*-->\s*P/);
    expect(lodge).not.toMatch(/Appoints\s*-->/);
    expect(lodge).not.toMatch(/Elects applicable officers\]/);
  });
});
