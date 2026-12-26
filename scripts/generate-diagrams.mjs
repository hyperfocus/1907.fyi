import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { assertSafeDiagramSvg, uniquifySvgIds } from './diagram-svg-safety.mjs';

const require = createRequire(import.meta.url);
const root = process.cwd();
const sourceDir = path.join(root, 'src/lib/diagrams/mermaid');
const outputDir = path.join(root, 'src/generated/diagrams');
const mermaidPath = require.resolve('mermaid/dist/mermaid.min.js');
const fontPath = path.join(root, 'node_modules/@fontsource/source-sans-3/files/source-sans-3-latin-400-normal.woff2');
const fontData = readFileSync(fontPath).toString('base64');

const diagrams = [
  { id: 'lodge-governance', source: 'lodge-governance.mmd', mobileWrappingWidth: 120 },
  { id: 'written-new-business', source: 'written-new-business.mmd' },
  { id: 'membership-meeting', source: 'membership-meeting.mmd' },
  { id: 'committee-decision', source: 'committee-decision.mmd' },
  { id: 'financial-oversight', source: 'financial-oversight.mmd' },
  { id: 'financial-review', source: 'financial-review.mmd' },
  { id: 'one-moose', source: 'one-moose.mmd', mobileWrappingWidth: 120 },
  { id: 'volunteer-participation', source: 'volunteer-participation.mmd' },
];

const variants = [
  { layout: 'mobile', theme: 'light', rankSpacing: 32, nodeSpacing: 20, wrappingWidth: 110, fontSize: '15px' },
  { layout: 'mobile', theme: 'dark', rankSpacing: 32, nodeSpacing: 20, wrappingWidth: 110, fontSize: '15px' },
  { layout: 'desktop', theme: 'light', rankSpacing: 64, nodeSpacing: 72, wrappingWidth: 150, fontSize: '16px' },
  { layout: 'desktop', theme: 'dark', rankSpacing: 64, nodeSpacing: 72, wrappingWidth: 150, fontSize: '16px' },
];

const palettes = {
  light: {
    background: '#F8F6F1',
    text: '#16324F',
    line: '#16324F',
    edgeLabel: '#F8F6F1',
    cluster: '#F1ECE3',
    clusterBorder: '#245177',
  },
  dark: {
    background: '#1F2933',
    text: '#F8F6F1',
    line: '#D5D0C6',
    edgeLabel: '#2A3642',
    cluster: '#2A3642',
    clusterBorder: '#91B4C8',
  },
};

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

function sourceFor(diagram, layout, themeName) {
  const files = readdirSync(sourceDir);
  const variant = diagram.source.replace(/\.mmd$/, `-${layout}.mmd`);
  const file = files.includes(variant) ? variant : diagram.source;
  const themeFile = themeName === 'dark' ? 'theme-dark.mmd' : 'theme.mmd';
  const theme = readFileSync(path.join(sourceDir, themeFile), 'utf8').trim();
  return `${readFileSync(path.join(sourceDir, file), 'utf8').trim()}\n${theme}\n`;
}

function polishSvg(svg, prefix, palette, fontSize) {
  const vars = [
    `--_ff:Source Sans 3, sans-serif`,
    `--_fs:${fontSize}`,
    `--_l:${palette.line}`,
    `--_ah:${palette.line}`,
    `--_sw:1.5px`,
    `--_feb:${palette.edgeLabel}`,
    `--_fel:${palette.text}`,
    `--_bg:${palette.background}`,
    `--_cb:${palette.cluster}`,
    `--_cs:${palette.clusterBorder}`,
    `--_cw:1.5px`,
    `--_tc:${palette.text}`,
  ].join(';');
  return uniquifySvgIds(svg, prefix)
    .replace(/\swidth="100%"/, ' width="100%"')
    .replace(/style="[^"]*"/, `style="max-width:100%;height:auto;${vars}"`)
    .replace(/\srole="img"/, ' role="presentation"')
    .replace(/\saria-roledescription="[^"]*"/, '');
}

mkdirSync(outputDir, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(`<!doctype html><html><head><style>
@font-face {
  font-family: "Source Sans 3";
  font-style: normal;
  font-weight: 400;
  src: url("data:font/woff2;base64,${fontData}") format("woff2");
}
body, svg, svg text { font-family: "Source Sans 3", sans-serif; }
</style></head><body></body></html>`);
await page.evaluate(async () => {
  await globalThis.document.fonts.load('16px "Source Sans 3"');
  await globalThis.document.fonts.ready;
});
await page.addScriptTag({ path: mermaidPath });

try {
  for (const diagram of diagrams) {
    for (const variant of variants) {
      const palette = palettes[variant.theme];
      const definition = sourceFor(diagram, variant.layout, variant.theme);
      const renderId = `${diagram.id}-${variant.layout}-${variant.theme}`.replace(/[^a-z0-9-]/gi, '');
      const svg = await page.evaluate(
        async ({ source, renderId, palette, rankSpacing, nodeSpacing, wrappingWidth, fontSize }) => {
          globalThis.mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            theme: 'base',
            flowchart: {
              htmlLabels: false,
              curve: 'linear',
              padding: 10,
              nodeSpacing,
              rankSpacing,
              wrappingWidth,
            },
            themeVariables: {
              fontFamily: 'Source Sans 3, sans-serif',
              fontSize,
              primaryColor: '#16324F',
              primaryTextColor: '#F8F6F1',
              primaryBorderColor: '#16324F',
              lineColor: palette.line,
              secondaryColor: '#245177',
              tertiaryColor: '#3F6B57',
              background: palette.background,
              mainBkg: '#16324F',
              nodeBorder: '#16324F',
              clusterBkg: palette.cluster,
              clusterBorder: palette.clusterBorder,
              titleColor: palette.text,
              edgeLabelBackground: palette.edgeLabel,
              textColor: palette.text,
            },
          });
          const rendered = await globalThis.mermaid.render(renderId, source);
          const host = globalThis.document.createElement('div');
          host.innerHTML = rendered.svg;
          globalThis.document.body.appendChild(host);
          const svgEl = host.querySelector('svg');
          svgEl.style.fontFamily = 'Source Sans 3, sans-serif';
          svgEl.style.fontSize = fontSize;
          for (const text of svgEl.querySelectorAll('text')) {
            text.style.fontFamily = 'Source Sans 3, sans-serif';
            text.style.fontSize = fontSize;
          }
          for (const node of svgEl.querySelectorAll('.node')) {
            const text = node.querySelector('text');
            const rect = node.querySelector('rect');
            if (!text || !rect) continue;
            const textBox = text.getBBox();
            const width = Number(rect.getAttribute('width'));
            const x = Number(rect.getAttribute('x'));
            const needed = textBox.width + 20;
            if (needed > width) {
              const extra = needed - width;
              rect.setAttribute('width', String(width + extra));
              rect.setAttribute('x', String(x - extra / 2));
            }
          }
          for (const node of svgEl.querySelectorAll('.node')) {
            const text = node.querySelector('text');
            const polygon = node.querySelector('polygon');
            if (!text || !polygon) continue;
            const textBox = text.getBBox();
            const points = polygon
              .getAttribute('points')
              .trim()
              .split(/\s+/)
              .map((pair) => pair.split(',').map(Number));
            const xs = points.map(([x]) => x);
            const ys = points.map(([, y]) => y);
            const minX = Math.min(...xs);
            const maxX = Math.max(...xs);
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);
            const width = maxX - minX;
            const height = maxY - minY;
            const cx = (minX + maxX) / 2;
            const cy = (minY + maxY) / 2;
            const scale = Math.max(1, (textBox.width + 36) / width, (textBox.height + 36) / height);
            if (scale > 1) {
              polygon.setAttribute(
                'points',
                points.map(([x, y]) => `${cx + (x - cx) * scale},${cy + (y - cy) * scale}`).join(' '),
              );
            }
          }
          for (const label of svgEl.querySelectorAll('.edgeLabel')) {
            const text = label.querySelector('text');
            const rect = label.querySelector('rect');
            if (!text || !rect) continue;
            const textBox = text.getBBox();
            const width = Number(rect.getAttribute('width'));
            const needed = Math.max(textBox.width + 12, width);
            if (needed > width) {
              const extra = needed - width;
              rect.setAttribute('width', String(width + extra));
              rect.setAttribute('x', String(Number(rect.getAttribute('x')) - extra / 2));
            }
          }
          const box = svgEl.getBBox();
          svgEl.setAttribute('viewBox', `${box.x - 4} ${box.y - 4} ${box.width + 8} ${box.height + 8}`);
          const fitted = svgEl.outerHTML;
          host.remove();
          return fitted;
        },
        {
          source: definition,
          renderId,
          palette,
          rankSpacing: variant.rankSpacing,
          nodeSpacing: variant.nodeSpacing,
          wrappingWidth: variant.layout === 'mobile' ? (diagram.mobileWrappingWidth ?? variant.wrappingWidth) : variant.wrappingWidth,
          fontSize: variant.fontSize,
        },
      );
      const polished = polishSvg(svg, renderId, palette, variant.fontSize);
      const label = `${diagram.id}-${variant.layout}-${variant.theme}.svg`;
      assertSafeDiagramSvg(polished, label);
      writeFileSync(path.join(outputDir, label), `${polished.trim()}\n`);
      console.log(`wrote ${label}`);
    }
  }
} finally {
  await browser.close();
}

writeFileSync(
  path.join(outputDir, 'manifest.json'),
  `${JSON.stringify({ mermaid: '13.0.0', sourceHash: hashSources() }, null, 2)}\n`,
);
