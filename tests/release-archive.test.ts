import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  UnsafeArchiveError,
  createTarGz,
  extractEntries,
  readArtifactZip,
  readTarGz,
  safeRelativePath,
} from '../scripts/release-archive.mjs';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-archive-'));
  dirs.push(dir);
  return dir;
}

// ---------------------------------------------------------------------------------------------------------------
// Hand-built archives, so every hostile case is byte-for-byte deterministic.

type TarEntry = { name: string; type?: string; data?: string | Buffer; linkname?: string; prefix?: string; checksum?: 'bad' };

function tarHeader({ name, type = '0', size, linkname = '', prefix = '', checksum }: TarEntry & { size: number }) {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, 'utf8');
  block.write('0000644\0', 100, 'ascii');
  block.write('0000000\0', 108, 'ascii');
  block.write('0000000\0', 116, 'ascii');
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  block.write('00000000000\0', 136, 'ascii');
  block.fill(0x20, 148, 156);
  block.write(type, 156, 'ascii');
  block.write(linkname, 157, 100, 'utf8');
  block.write('ustar\0', 257, 'ascii');
  block.write('00', 263, 'ascii');
  block.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const byte of block) sum += byte;
  if (checksum === 'bad') sum += 1;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return block;
}

function tar(entries: TarEntry[], { terminate = true } = {}) {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? '');
    parts.push(tarHeader({ ...entry, size: data.length }));
    if (data.length) parts.push(Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)]));
  }
  if (terminate) parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

function pax(records: Record<string, string>) {
  return Object.entries(records)
    .map(([key, value]) => {
      const body = ` ${key}=${value}\n`;
      let length = body.length + 1;
      while (String(length).length + body.length !== length) length = String(length).length + body.length;
      return `${length}${body}`;
    })
    .join('');
}

type ZipEntry = { name: string; data: Buffer; method?: 0 | 8; flags?: number; unixMode?: number; crc?: number; size?: number };

function zip(entries: ZipEntry[]) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const method = entry.method ?? 0;
    const stored = method === 8 ? deflateRawSync(entry.data) : entry.data;
    const crc = entry.crc ?? crc32(entry.data);
    const size = entry.size ?? entry.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(entry.unixMode === undefined ? 20 : (3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.unixMode ?? 0) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, stored);
    centrals.push(central, name);
    offset += local.length + name.length + stored.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const EXPECTED = ['provenance.json', 'site-dist.tar.gz'];
const good = () => [
  { name: 'provenance.json', data: Buffer.from('{"ok":true}') },
  { name: 'site-dist.tar.gz', data: Buffer.from('archive-bytes'), method: 8 as const },
];

// ---------------------------------------------------------------------------------------------------------------

describe('archive entry names', () => {
  it.each([
    ['/etc/passwd', /absolute/],
    ['../escape', /unsafe/],
    ['a/../../escape', /unsafe/],
    ['a//b', /unsafe/],
    ['a/./b', /unsafe/],
    ['C:/Windows/x', /unsafe/],
    ['a\\..\\b', /unsafe/],
    ['nul\0byte', /unsafe/],
  ])('refuses %j', (name, message) => {
    expect(() => safeRelativePath(name)).toThrow(UnsafeArchiveError);
    expect(() => safeRelativePath(name)).toThrow(message);
  });

  it('accepts plain relative names and strips "./" and a trailing slash', () => {
    expect(safeRelativePath('./calendar/index.html')).toBe('calendar/index.html');
    expect(safeRelativePath('calendar/')).toBe('calendar');
    expect(safeRelativePath('./')).toBe('');
  });
});

describe('site archive (tar.gz)', () => {
  it('round-trips createTarGz, including long paths through a pax record', () => {
    const root = tempDir();
    const dist = path.join(root, 'dist');
    const deep = path.join(dist, 'a'.repeat(60), 'b'.repeat(60));
    mkdirSync(deep, { recursive: true });
    writeFileSync(path.join(dist, 'index.html'), 'home');
    writeFileSync(path.join(deep, 'page.html'), 'deep');
    const { buffer, files } = createTarGz(dist);
    expect(files).toBe(2);
    const entries = readTarGz(buffer);
    expect(entries.map((entry) => entry.path)).toEqual([`${'a'.repeat(60)}/${'b'.repeat(60)}/page.html`, 'index.html']);
    const out = path.join(root, 'out');
    expect(extractEntries(entries, out)).toBe(2);
    expect(readFileSync(path.join(out, 'a'.repeat(60), 'b'.repeat(60), 'page.html'), 'utf8')).toBe('deep');
  });

  it('accepts directory entries and a "./" prefix, as GNU tar writes them', () => {
    const entries = readTarGz(tar([{ name: './', type: '5' }, { name: './css/', type: '5' }, { name: './css/site.css', data: 'body{}' }]));
    expect(entries).toEqual([
      { path: 'css', type: 'directory', data: Buffer.alloc(0) },
      { path: 'css/site.css', type: 'file', data: Buffer.from('body{}') },
    ]);
  });

  describe('refuses hostile or malformed archives before writing anything', () => {
    it.each<[string, TarEntry[], RegExp]>([
      ['parent traversal', [{ name: '../escape.txt', data: 'x' }], /unsafe entry name/],
      ['nested traversal', [{ name: 'ok/../../escape.txt', data: 'x' }], /unsafe entry name/],
      ['absolute path', [{ name: '/tmp/escape.txt', data: 'x' }], /absolute entry name/],
      ['traversal in the ustar prefix', [{ name: 'escape.txt', prefix: '..', data: 'x' }], /unsafe entry name/],
      ['backslash traversal', [{ name: '..\\escape.txt', data: 'x' }], /unsafe entry name/],
      ['drive letter', [{ name: 'C:/escape.txt', data: 'x' }], /unsafe entry name/],
      ['symbolic link', [{ name: 'link', type: '2', linkname: '/etc/passwd' }], /unsupported entry type "2"/],
      ['hard link', [{ name: 'link', type: '1', linkname: '../outside' }], /unsupported entry type "1"/],
      ['character device', [{ name: 'dev', type: '3' }], /unsupported entry type "3"/],
      ['fifo', [{ name: 'fifo', type: '6' }], /unsupported entry type "6"/],
      ['GNU long link name', [{ name: '././@LongLink', type: 'K', data: '/etc/passwd' }], /unsupported entry type "K"/],
      ['pax traversal', [{ name: 'PaxHeader', type: 'x', data: pax({ path: '../escape.txt' }) }, { name: 'safe.txt', data: 'x' }], /unsafe entry name/],
      ['pax link', [{ name: 'PaxHeader', type: 'x', data: pax({ linkpath: '/etc/passwd' }) }, { name: 'safe.txt', data: 'x' }], /contains a link/],
      ['GNU long name traversal', [{ name: '././@LongLink', type: 'L', data: '../escape.txt' }, { name: 'safe.txt', data: 'x' }], /unsafe entry name/],
      ['duplicate file', [{ name: 'a.html', data: '1' }, { name: 'a.html', data: '2' }], /duplicate entry/],
      ['case-colliding file', [{ name: 'A.html', data: '1' }, { name: 'a.html', data: '2' }], /duplicate entry/],
      ['file under a file', [{ name: 'a', data: '1' }, { name: 'a/b', data: '2' }], /inside a file entry/],
      ['bad header checksum', [{ name: 'a.html', data: '1', checksum: 'bad' }], /checksum/],
    ])('%s', (_label, entries, message) => {
      const root = tempDir();
      const out = path.join(root, 'out');
      expect(() => extractEntries(readTarGz(tar(entries)), out)).toThrow(message);
      expect(existsSync(out)).toBe(false);
      expect(readdirSync(root)).toEqual([]);
    });

    it('a truncated archive', () => {
      expect(() => readTarGz(tar([{ name: 'a.html', data: '1' }], { terminate: false }))).toThrow(/truncated/);
    });

    it('an entry that runs past the end', () => {
      const archive = Buffer.concat([tarHeader({ name: 'a.html', size: 4096 }), Buffer.alloc(512)]);
      expect(() => readTarGz(gzipSync(archive))).toThrow(/past the end/);
    });

    it('content that is not gzip', () => {
      expect(() => readTarGz(Buffer.from('not gzip'))).toThrow(/not valid gzip/);
    });

    it('extraction into a directory that already exists', () => {
      const root = tempDir();
      expect(() => extractEntries(readTarGz(tar([{ name: 'a.html', data: '1' }])), root)).toThrow(/already exists/);
    });
  });
});

describe('artifact container (zip)', () => {
  it('reads exactly the expected stored and deflated files', () => {
    const files = readArtifactZip(zip(good()), EXPECTED);
    expect(files.get('provenance.json')!.toString()).toBe('{"ok":true}');
    expect(files.get('site-dist.tar.gz')!.toString()).toBe('archive-bytes');
  });

  it.each<[string, () => ZipEntry[], RegExp]>([
    ['path traversal', () => [good()[0], { name: '../site-dist.tar.gz', data: Buffer.from('x') }], /unexpected artifact entry/],
    ['absolute path', () => [good()[0], { name: '/site-dist.tar.gz', data: Buffer.from('x') }], /unexpected artifact entry/],
    ['an unexpected extra file', () => [...good(), { name: 'run.sh', data: Buffer.from('x') }], /has 3 entries/],
    ['a missing file', () => [good()[0]], /has 1 entries/],
    ['a duplicate name', () => [good()[0], good()[0]], /duplicate artifact entry/],
    ['a symbolic link', () => [good()[0], { ...good()[1], unixMode: 0o120777 }], /not a regular file/],
    ['encryption', () => [good()[0], { ...good()[1], flags: 1 }], /encrypted/],
    ['an unsupported method', () => [good()[0], { ...good()[1], method: 12 as unknown as 0 }], /compression method 12/],
    ['a CRC mismatch', () => [good()[0], { ...good()[1], crc: 1 }], /CRC/],
    ['a declared size smaller than the content (zip bomb guard)', () => [good()[0], { ...good()[1], size: 3 }], /could not be decompressed|CRC/],
  ])('refuses %s', (_label, entries, message) => {
    expect(() => readArtifactZip(zip(entries()), EXPECTED)).toThrow(message);
  });

  it('refuses something that is not a zip', () => {
    expect(() => readArtifactZip(Buffer.from('definitely not a zip archive'), EXPECTED)).toThrow(/not a zip archive/);
  });

  it('refuses a central directory that points outside the archive', () => {
    const archive = zip(good());
    archive.writeUInt32LE(0x7fffffff, archive.length - 6);
    expect(() => readArtifactZip(archive, EXPECTED)).toThrow(/out of range/);
  });
});
