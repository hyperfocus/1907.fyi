/**
 * Extract the upper-left moose line art from the identity concept board
 * onto a transparent luminance mask for currentColor theming.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const root = path.resolve(import.meta.dirname, '..');
const source = path.resolve(
  root,
  '../.cursor/projects/c-Users-scott-1907-fyi/assets/Lacey_Moose_Identity_Concept_Board-9cc86856-9a30-4f52-af1e-2942a5154a27.png',
);
const outDir = path.join(root, 'public', 'brand');
const previewDir = path.resolve(
  root,
  '../.cursor/projects/c-Users-scott-1907-fyi/agent-tools/moose-extract',
);

mkdirSync(outDir, { recursive: true });
mkdirSync(previewDir, { recursive: true });

const meta = await sharp(source).metadata();
const width = meta.width ?? 1024;
const height = meta.height ?? 682;

const left = Math.round(width * 0.03);
const top = Math.round(height * 0.035);
const panelWidth = Math.round(width * 0.445);
const panelHeight = Math.round(height * 0.45);

// Upscale before thresholding so JPEG fringe softens into usable alpha.
const scale = 3;
const panel = await sharp(source)
  .extract({ left, top, width: panelWidth, height: panelHeight })
  .resize(panelWidth * scale, panelHeight * scale, { kernel: 'lanczos3' })
  .ensureAlpha()
  .raw()
  .toBuffer({ resolveWithObject: true });

const { data, info } = panel;
const pixels = Buffer.alloc(info.width * info.height * 4);
let minX = info.width;
let minY = info.height;
let maxX = 0;
let maxY = 0;

for (let i = 0; i < info.width * info.height; i += 1) {
  const src = i * info.channels;
  const dst = i * 4;
  const r = data[src];
  const g = data[src + 1];
  const b = data[src + 2];
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Keep only clearly darker ink; soft falloff for antialiased edges.
  const ink = Math.max(0, Math.min(1, (155 - luminance) / 70));
  const alpha = Math.round(ink * 255);
  // White luminance mask — CSS mask + currentColor supplies theme color.
  pixels[dst] = 255;
  pixels[dst + 1] = 255;
  pixels[dst + 2] = 255;
  pixels[dst + 3] = alpha;

  if (alpha > 20) {
    const x = i % info.width;
    const y = Math.floor(i / info.width);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
}

const pad = 18;
const cropLeft = Math.max(0, minX - pad);
const cropTop = Math.max(0, minY - pad);
const cropWidth = Math.min(info.width - cropLeft, maxX - minX + 1 + pad * 2);
const cropHeight = Math.min(info.height - cropTop, maxY - minY + 1 + pad * 2);

const maskBuffer = await sharp(pixels, {
  raw: { width: info.width, height: info.height, channels: 4 },
})
  .extract({ left: cropLeft, top: cropTop, width: cropWidth, height: cropHeight })
  .png()
  .toBuffer();

const maskPath = path.join(outDir, 'moose-outline-mask.png');
await sharp(maskBuffer).png().toFile(maskPath);

// Navy preview asset for side-by-side review and non-mask fallbacks.
const navyRaw = await sharp(maskBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
for (let i = 0; i < navyRaw.info.width * navyRaw.info.height; i += 1) {
  const o = i * 4;
  if (navyRaw.data[o + 3] === 0) continue;
  navyRaw.data[o] = 22;
  navyRaw.data[o + 1] = 50;
  navyRaw.data[o + 2] = 79;
}
const navyPath = path.join(outDir, 'moose-outline.png');
await sharp(navyRaw.data, {
  raw: { width: navyRaw.info.width, height: navyRaw.info.height, channels: 4 },
})
  .png()
  .toFile(navyPath);

const fogRaw = Buffer.from(navyRaw.data);
for (let i = 0; i < navyRaw.info.width * navyRaw.info.height; i += 1) {
  const o = i * 4;
  if (fogRaw[o + 3] === 0) continue;
  fogRaw[o] = 248;
  fogRaw[o + 1] = 246;
  fogRaw[o + 2] = 241;
}
const fogPath = path.join(outDir, 'moose-outline-fog.png');
await sharp(fogRaw, {
  raw: { width: navyRaw.info.width, height: navyRaw.info.height, channels: 4 },
})
  .png()
  .toFile(fogPath);

const reference = await sharp(source)
  .extract({ left, top, width: panelWidth, height: panelHeight })
  .resize(440, null)
  .png()
  .toBuffer();
const extracted = await sharp(navyPath)
  .flatten({ background: '#F8F6F1' })
  .resize(440, null)
  .png()
  .toBuffer();
const refMeta = await sharp(reference).metadata();
const extMeta = await sharp(extracted).metadata();
const compareHeight = Math.max(refMeta.height ?? 0, extMeta.height ?? 0) + 48;
const compareWidth = (refMeta.width ?? 0) + (extMeta.width ?? 0) + 72;

await sharp({
  create: {
    width: compareWidth,
    height: compareHeight,
    channels: 3,
    background: '#F8F6F1',
  },
})
  .composite([
    { input: reference, left: 24, top: 24 },
    {
      input: extracted,
      left: (refMeta.width ?? 0) + 48,
      top: 24 + Math.max(0, Math.round(((refMeta.height ?? 0) - (extMeta.height ?? 0)) / 2)),
    },
  ])
  .png()
  .toFile(path.join(previewDir, 'reference-vs-extract.png'));

console.log(
  JSON.stringify(
    {
      maskPath,
      navyPath,
      fogPath,
      size: { width: navyRaw.info.width, height: navyRaw.info.height },
      compare: path.join(previewDir, 'reference-vs-extract.png'),
    },
    null,
    2,
  ),
);
