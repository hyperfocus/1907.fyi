import { createServer } from 'node:http';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
const root = process.cwd();
const dist = path.join(root, 'dist');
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

function contentTypeFor(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.json') || filePath.endsWith('.webmanifest')) return 'application/json; charset=utf-8';
  if (filePath.endsWith('.svg')) return 'image/svg+xml';
  if (filePath.endsWith('.png')) return 'image/png';
  if (filePath.endsWith('.wasm')) return 'application/wasm';
  if (filePath.endsWith('.ics')) return 'text/calendar; charset=utf-8';
  return 'application/octet-stream';
}

function hostingHeadersFor(pathname) {
  const firebase = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8'));
  const headers = {};
  for (const rule of firebase.hosting.headers ?? []) {
    const pattern = rule.source
      .replace(/\*\*/g, '.*')
      .replace(/\*/g, '[^/]*')
      .replace(/\./g, '\\.');
    if (new RegExp(`^${pattern}$`).test(pathname) || rule.source === '**') {
      for (const header of rule.headers) headers[header.key] = header.value;
    }
  }
  return headers;
}

if (!exists(path.join(dist, 'index.html'))) {
  console.error('dist/index.html is missing. Run npm run build first.');
  process.exit(1);
}

const htmlFiles = walk(dist).filter((file) => file.endsWith('.html'));
const linkPattern = /\s(?:href|src)="([^"]+)"/g;
const draftLeak = [/Draft template/, /Template:/, /not included in the production site/, /\bTODO\b/, /\bFIXME\b/];
// Flag leaked personal data shapes, not educational mentions of what the site refuses to publish.
const confidentialLeak = [/\b\d{3}-\d{2}-\d{4}\b/, /\b(?:member|home)\s+address:\s*\S+/i];

for (const file of htmlFiles) {
  const html = readFileSync(file, 'utf8');
  const relative = path.relative(dist, file);
  for (const pattern of draftLeak) {
    if (pattern.test(html)) failures.push(`${relative} contains unpublished draft text (${pattern})`);
  }
  for (const pattern of confidentialLeak) {
    if (pattern.test(html)) failures.push(`${relative} appears to contain confidential personal data (${pattern})`);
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
      failures.push(`${relative} -> ${value}`);
    }
  }
}

for (const page of ['index.html', path.join('about', 'index.html')]) {
  const html = readFileSync(path.join(dist, page), 'utf8');
  if (!html.includes(disclaimer)) failures.push(`${page} is missing the independence disclaimer`);
}

for (const required of ['sitemap-index.xml', '404.html', path.join('pagefind', 'pagefind-ui.js'), 'sw.js', 'manifest.webmanifest', 'apple-touch-icon.png']) {
  if (!exists(path.join(dist, required))) failures.push(`Missing build output: ${required}`);
}

const swSource = readFileSync(path.join(dist, 'sw.js'), 'utf8');
const precacheMatch = swSource.match(/PRECACHE_URLS\s*=\s*\[([\s\S]*?)\];/);
if (!precacheMatch) {
  failures.push('sw.js is missing PRECACHE_URLS');
} else {
  const urls = [...precacheMatch[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  if (urls.length === 0) failures.push('sw.js PRECACHE_URLS is empty');
  for (const url of urls) {
    if (url.endsWith('/')) {
      const offline = path.join(dist, url.replace(/^\/+/, ''), 'index.html');
      if (!exists(offline)) failures.push(`Service worker precache missing from dist: ${url}`);
    } else {
      const asset = path.join(dist, url.replace(/^\/+/, ''));
      if (!exists(asset)) failures.push(`Service worker precache missing from dist: ${url}`);
    }
  }
  if (urls.includes('/icons/apple-touch-icon.png')) {
    failures.push('sw.js still precaches the removed /icons/apple-touch-icon.png path');
  }
}

// Demonstration listings are draft-only development fixtures. A production build must not publish their routes,
// the demonstration calendar feed, sitemap entries or links to them.
for (const file of walk(dist)) {
  if (/demonstration/i.test(path.relative(dist, file))) {
    failures.push(`${path.relative(dist, file)} publishes a demonstration fixture in the production build`);
  }
}
for (const file of htmlFiles) {
  if (/href="\/(?:calendar|volunteer)\/demonstration[-.]/.test(readFileSync(file, 'utf8'))) {
    failures.push(`${path.relative(dist, file)} links to a demonstration listing or feed`);
  }
}
for (const sitemap of readdirSync(dist).filter((name) => /^sitemap.*\.xml$/.test(name))) {
  if (/demonstration/i.test(readFileSync(path.join(dist, sitemap), 'utf8'))) {
    failures.push(`${sitemap} lists a demonstration URL`);
  }
}

const csp = JSON.parse(readFileSync(path.join(root, 'firebase.json'), 'utf8'))
  .hosting.headers.flatMap((rule) => rule.headers)
  .find((header) => header.key === 'Content-Security-Policy')?.value;
if (!csp?.includes("'wasm-unsafe-eval'")) {
  failures.push('firebase.json CSP must allow Pagefind WASM via wasm-unsafe-eval');
}
if (csp?.includes("'unsafe-eval'") && !csp.includes("'wasm-unsafe-eval'")) {
  failures.push('firebase.json CSP must not rely on unrestricted unsafe-eval');
}
if (/\bunsafe-eval\b/.test(csp?.replaceAll("'wasm-unsafe-eval'", '') ?? '')) {
  failures.push('firebase.json CSP contains unrestricted unsafe-eval');
}

async function withHostingServer(run) {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    if (pathname === '/') pathname = '/index.html';
    const filePath = path.join(dist, pathname.replace(/^\/+/, ''));
    if (!filePath.startsWith(dist) || !existsSync(filePath) || !statSync(filePath).isFile()) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('missing');
      return;
    }
    const headers = {
      'Content-Type': contentTypeFor(filePath),
      ...hostingHeadersFor(pathname),
    };
    response.writeHead(200, headers);
    response.end(readFileSync(filePath));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

await withHostingServer(async (origin) => {
  const search = await fetch(`${origin}/search/`);
  const searchCsp = search.headers.get('content-security-policy') ?? '';
  if (!search.ok) failures.push(`Search page failed under Hosting headers: ${search.status}`);
  if (!searchCsp.includes('wasm-unsafe-eval')) {
    failures.push('Search response is missing wasm-unsafe-eval CSP under Hosting-equivalent headers');
  }
  const searchHtml = await search.text();
  if (!searchHtml.includes('pagefind')) failures.push('Search page is missing Pagefind under Hosting-equivalent headers');

  const sw = await fetch(`${origin}/sw.js`);
  if (!sw.ok) failures.push(`Service worker failed under Hosting headers: ${sw.status}`);
  if ((sw.headers.get('cache-control') ?? '').includes('max-age=31536000')) {
    failures.push('Service worker must not be served with a long immutable cache');
  }
  const swText = await sw.text();
  if (!swText.includes("CACHE_VERSION = 'v5'")) failures.push('Service worker CACHE_VERSION was not bumped with precache URL changes');
  if (!swText.includes('/apple-touch-icon.png')) failures.push('Service worker must precache /apple-touch-icon.png');
  if (!swText.includes("pathname.startsWith('/admin/')")) {
    failures.push('Service worker must exclude /admin/ from the page cache');
  }
  if (!swText.includes("pathname.startsWith('/account/')")) {
    failures.push('Service worker must exclude /account/ from the page cache');
  }
});

if (failures.length > 0) {
  console.error(`Production validation failed (${failures.length}):`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Checked ${htmlFiles.length} HTML files, service worker precache URLs, and Hosting-equivalent headers.`);
