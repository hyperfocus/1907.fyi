import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const dist = path.join(process.cwd(), 'dist');
const failures = [];
const disclaimer =
  '1907.fyi is an independent educational and community resource created for members of Lacey Moose Lodge #1907. It is not an official website of Lacey Moose Lodge or Moose International and is not affiliated with or endorsed by either organization.';

function walk(directory) {
  const files = [];
  for (const entry of readdirSync(directory)) {
    const fullPath = path.join(directory, entry);
    if (statSync(fullPath).isDirectory()) files.push(...walk(fullPath));
    else files.push(fullPath);
  }
  return files;
}

function localPath(url) {
  const [withoutHash] = url.split('#');
  const [pathname] = withoutHash.split('?');
  if (!pathname.startsWith('/')) return null;
  if (pathname === '/') return path.join(dist, 'index.html');
  const relative = pathname.replace(/^\/+/, '').replace(/\/+$/, '');
  return path.join(dist, relative, 'index.html');
}

function exists(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

if (!exists(path.join(dist, 'index.html'))) {
  console.error('dist/index.html is missing. Run npm run build first.');
  process.exit(1);
}

const htmlFiles = walk(dist).filter((file) => file.endsWith('.html'));
const linkPattern = /\s(?:href|src)="([^"]+)"/g;

for (const file of htmlFiles) {
  const html = readFileSync(file, 'utf8');
  if (html.includes('Draft template') || html.includes('Template:') || html.includes('not included in the production site')) {
    failures.push(`${path.relative(dist, file)} contains unpublished draft text`);
  }
  for (const match of html.matchAll(linkPattern)) {
    const value = match[1];
    if (
      value.startsWith('http://') ||
      value.startsWith('https://') ||
      value.startsWith('mailto:') ||
      value.startsWith('tel:') ||
      value.startsWith('data:') ||
      value.startsWith('#')
    ) {
      continue;
    }
    const target = localPath(value);
    if (!target) continue;
    const asset = path.join(dist, value.replace(/^\/+/, '').split('#')[0].split('?')[0]);
    if (!exists(target) && !exists(asset)) {
      failures.push(`${path.relative(dist, file)} -> ${value}`);
    }
  }
}

for (const page of ['index.html', path.join('about', 'index.html')]) {
  const html = readFileSync(path.join(dist, page), 'utf8');
  if (!html.includes(disclaimer)) failures.push(`${page} is missing the independence disclaimer`);
}

for (const required of ['sitemap-index.xml', '404.html', path.join('pagefind', 'pagefind-ui.js'), 'sw.js', 'manifest.webmanifest']) {
  if (!exists(path.join(dist, required))) failures.push(`Missing build output: ${required}`);
}

if (failures.length > 0) {
  console.error(`Internal link check failed (${failures.length}):`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Checked ${htmlFiles.length} HTML files.`);
