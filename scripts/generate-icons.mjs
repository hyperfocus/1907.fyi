import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const root = process.cwd();
const iconsDir = path.join(root, 'public', 'icons');
await mkdir(iconsDir, { recursive: true });

const icon = readFileSync(path.join(root, 'src', 'assets', 'icon.svg'));
const maskable = readFileSync(path.join(root, 'src', 'assets', 'icon-maskable.svg'));
const og = readFileSync(path.join(root, 'src', 'assets', 'og.svg'));

const sizes = [
  ['icon-192.png', icon, 192],
  ['icon-512.png', icon, 512],
  ['apple-touch-icon.png', icon, 180],
  ['icon-maskable-512.png', maskable, 512],
];

for (const [name, source, size] of sizes) {
  await sharp(source).resize(size, size).png().toFile(path.join(iconsDir, name));
}

await sharp(og).resize(1200, 630).png().toFile(path.join(root, 'public', 'og.png'));
await sharp(icon).resize(32, 32).png().toFile(path.join(root, 'public', 'favicon-32x32.png'));

console.log('Generated icons and social image.');
