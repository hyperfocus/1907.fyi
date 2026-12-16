import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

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

const root = process.cwd();
const publicDir = path.join(root, 'public');
const iconsDir = path.join(publicDir, 'icons');

const icon = readFileSync(path.join(iconsDir, 'icon.svg'));
const maskable = readFileSync(path.join(iconsDir, 'icon-maskable.svg'));
const faviconIco = readFileSync(path.join(publicDir, 'favicon.ico'));

await sharp(icon).resize(192, 192).png().toFile(path.join(iconsDir, 'icon-192.png'));
await sharp(icon).resize(512, 512).png().toFile(path.join(iconsDir, 'icon-512.png'));
await sharp(maskable).resize(512, 512).png().toFile(path.join(iconsDir, 'icon-maskable-512.png'));
writeFileSync(path.join(publicDir, 'favicon-32x32.png'), pngFrame(faviconIco, 32));

const staleApple = path.join(iconsDir, 'apple-touch-icon.png');
if (existsSync(staleApple)) unlinkSync(staleApple);

const logo = await sharp(readFileSync(path.join(publicDir, 'brand', 'logo-dark.svg')))
  .resize({ width: 760 })
  .png()
  .toBuffer();

// librsvg does not load the self-hosted WOFF face. Use a system sans so the
 // social card stays readable; the live site still uses Source Sans 3.
const caption = Buffer.from(`<svg width="1040" height="120" xmlns="http://www.w3.org/2000/svg">
  <text x="0" y="42" font-family="Segoe UI, Arial, Helvetica, sans-serif" font-size="32" fill="#F1ECE3">An independent educational and community resource</text>
  <text x="0" y="90" font-family="Segoe UI, Arial, Helvetica, sans-serif" font-size="32" fill="#F1ECE3">for members of Lacey Moose Lodge #1907 in New Jersey.</text>
</svg>`);
const captionPng = await sharp(caption).png().toBuffer();

await sharp({
  create: { width: 1200, height: 630, channels: 4, background: '#16324F' },
})
  .composite([
    { input: logo, left: 72, top: 100 },
    { input: captionPng, left: 80, top: 430 },
  ])
  .png()
  .toFile(path.join(publicDir, 'og.png'));

console.log('Generated icons and social image from the approved brand files.');
