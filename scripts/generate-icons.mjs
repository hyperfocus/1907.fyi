import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import opentype from 'opentype.js';
import sharp from 'sharp';

const root = process.cwd();
const sourcePublicDir = path.join(root, 'public');
const fontPath = path.join(root, 'scripts', 'fonts', 'SourceSans3-Regular.otf');

function pngFrame(ico, size) {
  if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) {
    throw new Error('favicon.ico is not an icon file');
  }
  const count = ico.readUInt16LE(4);
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    const width = ico[entry] || 256;
    const bytes = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    if (width !== size) continue;
    const frame = ico.subarray(offset, offset + bytes);
    if (frame[0] !== 0x89 || frame[1] !== 0x50) {
      throw new Error(`favicon.ico ${size}px frame is not a PNG`);
    }
    return frame;
  }
  throw new Error(`favicon.ico has no ${size}px frame`);
}

export function outlinedCaption(font, lines, { width = 1040, lineHeight = 48, fontSize = 32, fill = '#F1ECE3' } = {}) {
  const paths = lines
    .map((line, index) => {
      const y = 42 + index * lineHeight;
      return font.getPath(line, 0, y, fontSize).toPathData(2);
    })
    .map((data) => `<path d="${data}" fill="${fill}"/>`)
    .join('');
  return Buffer.from(
    `<svg width="${width}" height="${lineHeight * lines.length + 24}" xmlns="http://www.w3.org/2000/svg">${paths}</svg>`,
  );
}

/**
 * Android paints a notification badge solid white and keeps only its transparency, so an icon with a
 * background becomes a blank tile. This keeps just the pines from the approved icon, on no background.
 */
export function notificationBadgeSvg(iconSvg) {
  const pines = iconSvg.match(/<path d="([^"]+)" fill="#8DB39A"\/>/)?.[1];
  if (!pines) throw new Error('icon.svg no longer contains the pine path used for the notification badge');
  // The pines span x 4-78 and y 9-61. The square view box centers them with a small margin.
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -6 82 82"><path d="${pines}" fill="#FFFFFF"/></svg>`,
  );
}

export async function generateIcons(outputPublicDir = sourcePublicDir) {
  const outputDir = path.resolve(outputPublicDir);
  const iconsDir = path.join(outputDir, 'icons');
  mkdirSync(iconsDir, { recursive: true });

  const iconSource = readFileSync(path.join(sourcePublicDir, 'icons', 'icon.svg'));
  const maskableSource = readFileSync(path.join(sourcePublicDir, 'icons', 'icon-maskable.svg'));
  const faviconIco = readFileSync(path.join(sourcePublicDir, 'favicon.ico'));
  const font = opentype.parse(readFileSync(fontPath).buffer);

  await sharp(iconSource).resize(192, 192).png().toFile(path.join(iconsDir, 'icon-192.png'));
  await sharp(iconSource).resize(512, 512).png().toFile(path.join(iconsDir, 'icon-512.png'));
  await sharp(maskableSource).resize(512, 512).png().toFile(path.join(iconsDir, 'icon-maskable-512.png'));
  await sharp(notificationBadgeSvg(iconSource.toString('utf8')))
    .resize(96, 96)
    .png()
    .toFile(path.join(iconsDir, 'notification-badge-96.png'));
  writeFileSync(path.join(outputDir, 'favicon-32x32.png'), pngFrame(faviconIco, 32));

  const staleApple = path.join(iconsDir, 'apple-touch-icon.png');
  if (existsSync(staleApple)) unlinkSync(staleApple);

  const logo = await sharp(readFileSync(path.join(sourcePublicDir, 'brand', 'logo-dark.svg')))
    .resize({ width: 760 })
    .png()
    .toBuffer();

  const caption = outlinedCaption(font, [
    'An independent educational and community resource',
    'for members of Lacey Moose Lodge #1907 in New Jersey.',
  ]);
  const captionPng = await sharp(caption).png().toBuffer();

  await sharp({
    create: { width: 1200, height: 630, channels: 4, background: '#16324F' },
  })
    .composite([
      { input: logo, left: 72, top: 100 },
      { input: captionPng, left: 80, top: 430 },
    ])
    .png()
    .toFile(path.join(outputDir, 'og.png'));

  return {
    outputDir,
    files: [
      'og.png',
      'favicon-32x32.png',
      'icons/icon-192.png',
      'icons/icon-512.png',
      'icons/icon-maskable-512.png',
      'icons/notification-badge-96.png',
    ],
  };
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  const output = process.argv[2] ? path.resolve(process.argv[2]) : sourcePublicDir;
  const result = await generateIcons(output);
  console.log(
    output === sourcePublicDir
      ? 'Generated icons and social image from the approved brand files (outlined Source Sans 3 caption).'
      : `Generated icons and social image into ${result.outputDir}`,
  );
}
