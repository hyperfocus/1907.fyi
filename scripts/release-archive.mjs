/**
 * Safe archive handling for verified release bundles.
 *
 * Nothing here shells out to tar or unzip. Both formats are parsed in memory and checked completely before a single
 * byte is written: only regular files (and, for tar, directories) with plain relative paths are accepted. Absolute
 * paths, drive letters, backslashes, "." and ".." segments, empty segments, symbolic and hard links, devices,
 * duplicate or case-colliding names, encrypted or unsupported zip entries, size and CRC mismatches, and anything
 * outside the expected bundle are refused.
 *
 * The site archive is a gzip-compressed ustar file written by createTarGz: sorted paths, fixed mode, owner and
 * timestamp, so the same dist/ always produces the same bytes and digest. Paths longer than 100 bytes use a pax
 * "path" record.
 */

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { crc32, gunzipSync, gzipSync, inflateRawSync } from 'node:zlib';

const BLOCK = 512;
export const LIMITS = { maxEntries: 20000, maxBytes: 512 * 1024 * 1024, maxPathBytes: 1024 };

export class UnsafeArchiveError extends Error {}

function refuse(message) {
  throw new UnsafeArchiveError(message);
}

/**
 * Validates a relative archive path and returns it without a leading "./" (and without a trailing "/").
 * @param {string} raw
 */
export function safeRelativePath(raw) {
  if (typeof raw !== 'string') refuse('an entry has no name');
  if (Buffer.byteLength(raw) > LIMITS.maxPathBytes) refuse('an entry name is too long');
  if (/[\0\\:]/.test(raw)) refuse(`unsafe entry name ${JSON.stringify(raw)}`);
  if (raw.startsWith('/')) refuse(`absolute entry name ${JSON.stringify(raw)}`);
  let name = raw.startsWith('./') ? raw.slice(2) : raw;
  if (name.endsWith('/')) name = name.slice(0, -1);
  if (name === '' || name === '.') return '';
  for (const segment of name.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') refuse(`unsafe entry name ${JSON.stringify(raw)}`);
  }
  return name;
}

// ---------------------------------------------------------------------------------------------------------------
// tar.gz

function listFiles(dir, prefix = '') {
  const files = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = path.join(dir, entry);
    const relative = prefix ? `${prefix}/${entry}` : entry;
    const stats = statSync(full);
    if (stats.isDirectory()) files.push(...listFiles(full, relative));
    else if (stats.isFile()) files.push({ relative, full });
    else refuse(`${relative} is not a regular file`);
  }
  return files;
}

function octal(value, length) {
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}

function header({ name, size, type }) {
  const block = Buffer.alloc(BLOCK);
  block.write(name, 0, 100, 'utf8');
  block.write(octal(0o644, 8), 100, 'ascii');
  block.write(octal(0, 8), 108, 'ascii');
  block.write(octal(0, 8), 116, 'ascii');
  block.write(octal(size, 12), 124, 'ascii');
  block.write(octal(0, 12), 136, 'ascii');
  block.fill(0x20, 148, 156);
  block.write(type, 156, 'ascii');
  block.write('ustar\0', 257, 'ascii');
  block.write('00', 263, 'ascii');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return block;
}

function padded(data) {
  const remainder = data.length % BLOCK;
  return remainder === 0 ? data : Buffer.concat([data, Buffer.alloc(BLOCK - remainder)]);
}

/** Packs every regular file under dir. Deterministic: same files, same bytes. */
export function createTarGz(dir) {
  const files = listFiles(dir);
  if (files.length === 0) refuse(`${dir} is empty`);
  const blocks = [];
  for (const { relative, full } of files) {
    const name = safeRelativePath(relative);
    const data = readFileSync(full);
    if (Buffer.byteLength(name) > 100) {
      const record = `path=${name}\n`;
      let length = Buffer.byteLength(record) + 2;
      while (String(length).length + 1 + Buffer.byteLength(record) !== length) {
        length = String(length).length + 1 + Buffer.byteLength(record);
      }
      const pax = Buffer.from(`${length} ${record}`);
      blocks.push(header({ name: 'PaxHeader', size: pax.length, type: 'x' }), padded(pax));
      blocks.push(header({ name: name.slice(0, 100), size: data.length, type: '0' }), padded(data));
    } else {
      blocks.push(header({ name, size: data.length, type: '0' }), padded(data));
    }
  }
  blocks.push(Buffer.alloc(BLOCK * 2));
  return { buffer: gzipSync(Buffer.concat(blocks), { level: 9 }), files: files.length };
}

function field(block, start, length) {
  const end = block.indexOf(0, start);
  return block.toString('utf8', start, end >= 0 && end < start + length ? end : start + length);
}

function numeric(block, start, length) {
  const text = field(block, start, length).trim();
  if (!/^[0-7]*$/.test(text)) refuse('a tar header has a malformed number');
  return text === '' ? 0 : parseInt(text, 8);
}

function parsePax(data) {
  const records = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space < 0) refuse('malformed pax header');
    const length = Number(data.toString('ascii', offset, space));
    if (!Number.isInteger(length) || length <= 0 || offset + length > data.length) refuse('malformed pax header');
    const record = data.toString('utf8', space + 1, offset + length - 1);
    const equals = record.indexOf('=');
    if (equals < 0) refuse('malformed pax header');
    records[record.slice(0, equals)] = record.slice(equals + 1);
    offset += length;
  }
  return records;
}

/**
 * Parses a tar.gz completely in memory and returns its entries. Throws UnsafeArchiveError on anything unsafe.
 * @param {Buffer} gz
 * @returns {Array<{ path: string, type: 'file' | 'directory', data: Buffer }>}
 */
export function readTarGz(gz) {
  let tar;
  try {
    tar = gunzipSync(gz, { maxOutputLength: LIMITS.maxBytes });
  } catch {
    refuse('the site archive is not valid gzip or is too large');
  }
  const entries = [];
  const seen = new Map();
  let offset = 0;
  let pending = {};
  let ended = false;
  while (offset + BLOCK <= tar.length) {
    const block = tar.subarray(offset, offset + BLOCK);
    if (block.every((byte) => byte === 0)) {
      ended = true;
      break;
    }
    const magic = block.toString('ascii', 257, 262);
    if (magic !== 'ustar') refuse('the site archive has a non-ustar header');
    let sum = 0;
    for (let index = 0; index < BLOCK; index += 1) sum += index >= 148 && index < 156 ? 0x20 : block[index];
    if (sum !== numeric(block, 148, 8)) refuse('a tar header checksum does not match');
    const size = numeric(block, 124, 12);
    const type = String.fromCharCode(block[156] || 0x30);
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) refuse('a tar entry runs past the end of the archive');
    const data = tar.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x') {
      const records = parsePax(data);
      if ('linkpath' in records) refuse('the site archive contains a link');
      if ('path' in records) pending.path = records.path;
      continue;
    }
    if (type === 'g') continue;
    if (type === 'L') {
      pending.path = data.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (type !== '0' && type !== '5') {
      refuse(`the site archive contains an unsupported entry type ${JSON.stringify(type)} (links and devices are refused)`);
    }
    const prefix = field(block, 345, 155);
    const rawName = pending.path ?? (prefix ? `${prefix}/${field(block, 0, 100)}` : field(block, 0, 100));
    pending = {};
    const name = safeRelativePath(rawName);
    if (type === '5') {
      if (size !== 0) refuse('a tar directory entry has content');
      if (name !== '') entries.push({ path: name, type: 'directory', data: Buffer.alloc(0) });
    } else {
      if (name === '') refuse('a tar file entry has no name');
      entries.push({ path: name, type: 'file', data });
    }
    if (entries.length > LIMITS.maxEntries) refuse('the site archive has too many entries');
  }
  if (!ended) refuse('the site archive is truncated');
  if (pending.path !== undefined) refuse('the site archive ends inside an entry');

  // Duplicates (also case-insensitively, for case-insensitive file systems) and file/directory collisions.
  for (const entry of entries) {
    const key = entry.path.toLowerCase();
    const previous = seen.get(key);
    if (previous && !(previous === 'directory' && entry.type === 'directory')) refuse(`duplicate entry ${entry.path}`);
    seen.set(key, entry.type);
  }
  for (const entry of entries) {
    const segments = entry.path.toLowerCase().split('/');
    for (let index = 1; index < segments.length; index += 1) {
      if (seen.get(segments.slice(0, index).join('/')) === 'file') refuse(`${entry.path} is inside a file entry`);
    }
  }
  return entries;
}

/** Writes checked entries under out, which must not exist yet. */
export function extractEntries(entries, out) {
  if (existsSync(out)) refuse(`${out} already exists`);
  const root = path.resolve(out);
  mkdirSync(root, { recursive: true });
  for (const entry of entries) {
    const target = path.resolve(root, ...entry.path.split('/'));
    if (!target.startsWith(root + path.sep)) refuse(`${entry.path} escapes the output directory`);
    if (entry.type === 'directory') mkdirSync(target, { recursive: true });
    else {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, entry.data, { flag: 'wx' });
    }
  }
  return entries.filter((entry) => entry.type === 'file').length;
}

// ---------------------------------------------------------------------------------------------------------------
// zip (GitHub artifact container)

/**
 * Reads a GitHub artifact zip in memory. Accepts exactly the expected names as stored or deflated regular files.
 * @param {Buffer} zip
 * @param {string[]} expected
 * @returns {Map<string, Buffer>}
 */
export function readArtifactZip(zip, expected) {
  const minimum = 22;
  if (zip.length < minimum) refuse('the artifact is not a zip archive');
  let end = -1;
  for (let index = zip.length - minimum; index >= Math.max(0, zip.length - minimum - 0xffff); index -= 1) {
    if (zip.readUInt32LE(index) === 0x06054b50) {
      end = index;
      break;
    }
  }
  if (end < 0) refuse('the artifact is not a zip archive');
  const disk = zip.readUInt16LE(end + 4);
  const directoryDisk = zip.readUInt16LE(end + 6);
  const count = zip.readUInt16LE(end + 10);
  const directorySize = zip.readUInt32LE(end + 12);
  const directoryOffset = zip.readUInt32LE(end + 16);
  if (disk !== 0 || directoryDisk !== 0 || zip.readUInt16LE(end + 8) !== count) refuse('multi-disk zip archives are refused');
  if (count === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) refuse('zip64 archives are refused');
  if (directoryOffset + directorySize > end) refuse('the zip directory is out of range');
  if (count !== expected.length) refuse(`the artifact has ${count} entries; expected ${expected.join(' and ')}`);

  const files = new Map();
  let cursor = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > end || zip.readUInt32LE(cursor) !== 0x02014b50) refuse('the zip directory is malformed');
    const flags = zip.readUInt16LE(cursor + 8);
    const method = zip.readUInt16LE(cursor + 10);
    const crc = zip.readUInt32LE(cursor + 16);
    const compressedSize = zip.readUInt32LE(cursor + 20);
    const size = zip.readUInt32LE(cursor + 24);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const madeBy = zip.readUInt16LE(cursor + 4) >> 8;
    const externalAttributes = zip.readUInt32LE(cursor + 38);
    const localOffset = zip.readUInt32LE(cursor + 42);
    const name = zip.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    cursor += 46 + nameLength + extraLength + commentLength;

    if (!expected.includes(name)) refuse(`unexpected artifact entry ${JSON.stringify(name)}`);
    if (files.has(name)) refuse(`duplicate artifact entry ${name}`);
    if (flags & 0x1) refuse('encrypted zip entries are refused');
    if (method !== 0 && method !== 8) refuse(`unsupported zip compression method ${method}`);
    if (madeBy === 3) {
      const kind = (externalAttributes >>> 16) & 0o170000;
      if (kind !== 0 && kind !== 0o100000) refuse(`${name} is not a regular file`);
    }
    if (size > LIMITS.maxBytes || compressedSize > zip.length) refuse(`${name} is too large`);
    if (localOffset + 30 > directoryOffset || zip.readUInt32LE(localOffset) !== 0x04034b50) refuse(`${name} has no local header`);
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const localExtraLength = zip.readUInt16LE(localOffset + 28);
    if (zip.toString('utf8', localOffset + 30, localOffset + 30 + localNameLength) !== name) refuse(`${name} has mismatched headers`);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > directoryOffset) refuse(`${name} runs past its data`);
    const raw = zip.subarray(dataStart, dataStart + compressedSize);
    let data;
    try {
      data = method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
    } catch {
      refuse(`${name} could not be decompressed`);
    }
    if (data.length !== size || crc32(data) !== crc) refuse(`${name} fails its size or CRC check`);
    files.set(name, data);
  }
  for (const name of expected) if (!files.has(name)) refuse(`the artifact has no ${name}`);
  return files;
}
