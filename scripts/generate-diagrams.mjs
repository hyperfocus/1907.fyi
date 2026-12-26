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
  {
    id: 'lodge-governance',
    source: 'lodge-governance.mmd',
    mobileWrappingWidth: 108,
    mobileRankSpacing: 64,
    mobileNodeSpacing: 20,
    desktopRankSpacing: 72,
    desktopNodeSpacing: 80,
  },
  { id: 'written-new-business', source: 'written-new-business.mmd' },
  { id: 'membership-meeting', source: 'membership-meeting.mmd' },
  { id: 'committee-decision', source: 'committee-decision.mmd', desktopRankSpacing: 48 },
  { id: 'financial-oversight', source: 'financial-oversight.mmd', desktopNodeSpacing: 64 },
  { id: 'financial-review', source: 'financial-review.mmd' },
  { id: 'one-moose', source: 'one-moose.mmd', mobileWrappingWidth: 108, desktopRankSpacing: 44 },
  {
    id: 'volunteer-participation',
    source: 'volunteer-participation.mmd',
    mobileRankSpacing: 36,
    desktopRankSpacing: 52,
  },
];

const variants = [
  { layout: 'mobile', theme: 'light', rankSpacing: 28, nodeSpacing: 18, wrappingWidth: 118, fontSize: '15px' },
  { layout: 'mobile', theme: 'dark', rankSpacing: 28, nodeSpacing: 18, wrappingWidth: 118, fontSize: '15px' },
  { layout: 'desktop', theme: 'light', rankSpacing: 40, nodeSpacing: 44, wrappingWidth: 180, fontSize: '16px' },
  { layout: 'desktop', theme: 'dark', rankSpacing: 40, nodeSpacing: 44, wrappingWidth: 180, fontSize: '16px' },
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
    .replace(/\swidth="100%"/, '')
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
        async ({ source, renderId, palette, rankSpacing, nodeSpacing, wrappingWidth, fontSize, layout }) => {
          globalThis.mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            theme: 'base',
            flowchart: {
              htmlLabels: false,
              curve: 'linear',
              padding: 12,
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
          const fontPx = Number.parseFloat(fontSize);
          const lineHeight = Math.round(fontPx * 1.3);
          for (const text of svgEl.querySelectorAll('text')) {
            text.style.fontFamily = 'Source Sans 3, sans-serif';
            text.style.fontSize = fontSize;
            const tspans = [...text.querySelectorAll(':scope > tspan')];
            if (tspans.length < 2) continue;
            const ys = tspans.map((tspan) => Number(tspan.getAttribute('y') ?? text.getAttribute('y') ?? 0));
            const mid = (ys[0] + ys[ys.length - 1]) / 2;
            const start = mid - ((tspans.length - 1) * lineHeight) / 2;
            tspans.forEach((tspan, index) => {
              tspan.setAttribute('y', String(start + index * lineHeight));
              tspan.removeAttribute('dy');
            });
          }
          for (const node of svgEl.querySelectorAll('.node')) {
            const text = node.querySelector('text');
            const rect = node.querySelector('rect');
            if (!text || !rect) continue;
            const textBox = text.getBBox();
            const width = Number(rect.getAttribute('width'));
            const height = Number(rect.getAttribute('height'));
            const x = Number(rect.getAttribute('x'));
            const y = Number(rect.getAttribute('y'));
            const neededWidth = textBox.width + 16;
            const neededHeight = textBox.height + 16;
            if (neededWidth > width) {
              const extra = neededWidth - width;
              rect.setAttribute('width', String(width + extra));
              rect.setAttribute('x', String(x - extra / 2));
            }
            if (neededHeight > height) {
              const extra = neededHeight - height;
              rect.setAttribute('height', String(height + extra));
              rect.setAttribute('y', String(y - extra / 2));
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
            const neededWidth = textBox.width + 32;
            const neededHeight = textBox.height + 28;
            const scale = Math.max(1, neededWidth / width + neededHeight / height);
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
            rect.setAttribute('fill', palette.edgeLabel);
            const textBox = text.getBBox();
            const width = Number(rect.getAttribute('width'));
            const height = Number(rect.getAttribute('height'));
            const neededWidth = Math.max(textBox.width + 12, width);
            const neededHeight = Math.max(textBox.height + 8, height);
            if (neededWidth > width) {
              const extra = neededWidth - width;
              rect.setAttribute('width', String(width + extra));
              rect.setAttribute('x', String(Number(rect.getAttribute('x')) - extra / 2));
            }
            if (neededHeight > height) {
              const extra = neededHeight - height;
              rect.setAttribute('height', String(height + extra));
              rect.setAttribute('y', String(Number(rect.getAttribute('y')) - extra / 2));
            }
          }
          for (const cluster of svgEl.querySelectorAll('.cluster')) {
            const rect = cluster.querySelector('rect');
            const label = cluster.querySelector('text');
            if (!rect || !label) continue;
            const x = Number(rect.getAttribute('x'));
            const y = Number(rect.getAttribute('y'));
            const width = Number(rect.getAttribute('width'));
            label.setAttribute('x', String(x + width / 2));
            label.setAttribute('text-anchor', 'middle');
            label.setAttribute('y', String(y + 18));
          }
          const labels = [...svgEl.querySelectorAll('.edgeLabel')];
          for (let i = 0; i < labels.length; i += 1) {
            for (let j = i + 1; j < labels.length; j += 1) {
              const a = labels[i].querySelector('rect');
              const b = labels[j].querySelector('rect');
              if (!a || !b) continue;
              const ax = Number(a.getAttribute('x'));
              const ay = Number(a.getAttribute('y'));
              const aw = Number(a.getAttribute('width'));
              const ah = Number(a.getAttribute('height'));
              const bx = Number(b.getAttribute('x'));
              const by = Number(b.getAttribute('y'));
              const bw = Number(b.getAttribute('width'));
              const bh = Number(b.getAttribute('height'));
              const overlapX = Math.min(ax + aw, bx + bw) - Math.max(ax, bx);
              const overlapY = Math.min(ay + ah, by + bh) - Math.max(ay, by);
              if (overlapX <= 0 || overlapY <= 0) continue;
              const shift = overlapX / 2 + 4;
              const left = ax <= bx ? labels[i] : labels[j];
              const right = ax <= bx ? labels[j] : labels[i];
              for (const [label, dx] of [
                [left, -shift],
                [right, shift],
              ]) {
                const rect = label.querySelector('rect');
                rect.setAttribute('x', String(Number(rect.getAttribute('x')) + dx));
                for (const text of label.querySelectorAll('text, tspan')) {
                  if (text.hasAttribute('x')) text.setAttribute('x', String(Number(text.getAttribute('x')) + dx));
                }
              }
            }
          }
          if (layout === 'mobile') {
            const limit = 352;
            for (const label of svgEl.querySelectorAll('.edgeLabel')) {
              const rect = label.querySelector('rect');
              if (!rect) continue;
              const right = Number(rect.getAttribute('x')) + Number(rect.getAttribute('width'));
              const overflow = right - limit;
              if (overflow <= 0) continue;
              rect.setAttribute('x', String(Number(rect.getAttribute('x')) - overflow));
              for (const text of label.querySelectorAll('text, tspan')) {
                if (text.hasAttribute('x')) text.setAttribute('x', String(Number(text.getAttribute('x')) - overflow));
              }
            }
          }
          const shiftLabel = (label, dx, dy) => {
            const rect = label.querySelector('rect');
            if (rect) {
              rect.setAttribute('x', String(Number(rect.getAttribute('x')) + dx));
              rect.setAttribute('y', String(Number(rect.getAttribute('y')) + dy));
            }
            for (const text of label.querySelectorAll('text, tspan')) {
              if (text.hasAttribute('x')) text.setAttribute('x', String(Number(text.getAttribute('x')) + dx));
              if (text.hasAttribute('y')) text.setAttribute('y', String(Number(text.getAttribute('y')) + dy));
            }
          };
          for (const label of svgEl.querySelectorAll('.edgeLabel')) {
            const rect = label.querySelector('rect');
            if (!rect || Number(rect.getAttribute('width')) === 0) continue;
            for (const node of svgEl.querySelectorAll('.node')) {
              const shape = node.querySelector('rect, polygon');
              if (!shape) continue;
              const nodeBox = shape.getBBox();
              const labelBox = {
                x: Number(rect.getAttribute('x')),
                y: Number(rect.getAttribute('y')),
                width: Number(rect.getAttribute('width')),
                height: Number(rect.getAttribute('height')),
              };
              const overlapX = Math.min(labelBox.x + labelBox.width, nodeBox.x + nodeBox.width) - Math.max(labelBox.x, nodeBox.x);
              const overlapY = Math.min(labelBox.y + labelBox.height, nodeBox.y + nodeBox.height) - Math.max(labelBox.y, nodeBox.y);
              if (overlapX <= 0 || overlapY <= 0) continue;
              if (overlapY <= overlapX) {
                const dy = labelBox.y + labelBox.height / 2 < nodeBox.y + nodeBox.height / 2 ? -(overlapY + 6) : overlapY + 6;
                shiftLabel(label, 0, dy);
              } else {
                const dx = labelBox.x + labelBox.width / 2 < nodeBox.x + nodeBox.width / 2 ? -(overlapX + 6) : overlapX + 6;
                shiftLabel(label, dx, 0);
              }
            }
          }
          const parsePolyline = (d) => {
            if (/[CcSsQqTtAa]/.test(d)) return null;
            const parts = [];
            const pattern = /([ML])\s*([+-]?\d*\.?\d+)[,\s]+([+-]?\d*\.?\d+)/gi;
            let match = pattern.exec(d);
            while (match) {
              parts.push({ cmd: match[1].toUpperCase(), x: Number(match[2]), y: Number(match[3]) });
              match = pattern.exec(d);
            }
            return parts.length >= 2 ? parts : null;
          };
          const clipInterval = (a, b, box) => {
            let t0 = 0;
            let t1 = 1;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const checks = [
              [-dx, a.x - box.x],
              [dx, box.x + box.width - a.x],
              [-dy, a.y - box.y],
              [dy, box.y + box.height - a.y],
            ];
            for (const [p, q] of checks) {
              if (p === 0) {
                if (q < 0) return null;
              } else {
                const t = q / p;
                if (p < 0) {
                  if (t > t1) return null;
                  if (t > t0) t0 = t;
                } else {
                  if (t < t0) return null;
                  if (t < t1) t1 = t;
                }
              }
            }
            return t0 <= t1 ? [t0, t1] : null;
          };
          const gapPath = (d, boxes) => {
            const parts = parsePolyline(d);
            if (!parts) return d;
            const commands = [];
            const inside = (point) =>
              boxes.some(
                (box) =>
                  point.x >= box.x &&
                  point.x <= box.x + box.width &&
                  point.y >= box.y &&
                  point.y <= box.y + box.height,
              );
            const pointAt = (start, end, t) => ({
              x: start.x + (end.x - start.x) * t,
              y: start.y + (end.y - start.y) * t,
            });
            let drawing = false;
            const startAt = (point) => {
              commands.push(`M${point.x},${point.y}`);
              drawing = true;
            };
            const lineAt = (point) => {
              if (!drawing) startAt(point);
              else if (!commands[commands.length - 1].endsWith(`${point.x},${point.y}`)) {
                commands.push(`L${point.x},${point.y}`);
              }
            };
            let previous = null;
            for (let i = 0; i < parts.length; i += 1) {
              const point = { x: parts[i].x, y: parts[i].y };
              if (!previous || parts[i].cmd === 'M') {
                drawing = false;
                if (!inside(point)) startAt(point);
                previous = point;
                continue;
              }
              const intervals = [];
              for (const box of boxes) {
                const hit = clipInterval(previous, point, box);
                if (hit && hit[1] - hit[0] > 0.01) intervals.push(hit);
              }
              intervals.sort((left, right) => left[0] - right[0]);
              const merged = [];
              for (const interval of intervals) {
                const last = merged[merged.length - 1];
                if (!last || interval[0] > last[1]) merged.push([...interval]);
                else last[1] = Math.max(last[1], interval[1]);
              }
              if (merged.length === 0) {
                if (inside(previous) || inside(point)) drawing = false;
                else {
                  lineAt(previous);
                  lineAt(point);
                }
                previous = point;
                continue;
              }
              if (!inside(previous)) lineAt(previous);
              else drawing = false;
              let t = 0;
              for (const [enter, exit] of merged) {
                if (enter > t + 0.001) lineAt(pointAt(previous, point, enter));
                drawing = false;
                t = Math.max(t, exit);
              }
              if (!inside(point) && t < 0.999) {
                startAt(pointAt(previous, point, t));
                lineAt(point);
              }
              previous = point;
            }
            return commands.join('');
          };
          const obstacles = [];
          for (const label of svgEl.querySelectorAll('.edgeLabel')) {
            const rect = label.querySelector('rect');
            if (!rect || Number(rect.getAttribute('width')) === 0) continue;
            obstacles.push({
              x: Number(rect.getAttribute('x')) - 2,
              y: Number(rect.getAttribute('y')) - 2,
              width: Number(rect.getAttribute('width')) + 4,
              height: Number(rect.getAttribute('height')) + 4,
            });
          }
          for (const cluster of svgEl.querySelectorAll('.cluster text')) {
            const titleBox = cluster.getBBox();
            obstacles.push({
              x: titleBox.x - 3,
              y: titleBox.y - 3,
              width: titleBox.width + 6,
              height: titleBox.height + 6,
            });
          }
          for (const edge of svgEl.querySelectorAll('.edgePaths path:not(.marker)')) {
            edge.setAttribute('d', gapPath(edge.getAttribute('d') ?? '', obstacles));
          }
          const box = svgEl.getBBox();
          svgEl.setAttribute('viewBox', `${box.x - 2} ${box.y - 2} ${box.width + 4} ${box.height + 4}`);
          svgEl.setAttribute('width', String(Math.ceil(box.width + 4)));
          svgEl.setAttribute('height', String(Math.ceil(box.height + 4)));
          const fitted = svgEl.outerHTML;
          host.remove();
          return fitted;
        },
        {
          source: definition,
          renderId,
          palette,
          rankSpacing:
            variant.layout === 'mobile'
              ? (diagram.mobileRankSpacing ?? variant.rankSpacing)
              : (diagram.desktopRankSpacing ?? variant.rankSpacing),
          nodeSpacing:
            variant.layout === 'mobile'
              ? (diagram.mobileNodeSpacing ?? variant.nodeSpacing)
              : (diagram.desktopNodeSpacing ?? variant.nodeSpacing),
          wrappingWidth: variant.layout === 'mobile' ? (diagram.mobileWrappingWidth ?? variant.wrappingWidth) : variant.wrappingWidth,
          fontSize: variant.fontSize,
          layout: variant.layout,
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
