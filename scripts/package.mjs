#!/usr/bin/env node
/**
 * Build a dependency-free, reproducible-in-shape release folder and ZIP.
 * Only Node built-ins are used, so packaging works on any Node >= 18 host.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const product = 'framecalc';
const folder = `${product}-v${pkg.version}`;
const releaseRoot = path.join(root, 'release');
const staging = path.join(releaseRoot, folder);
const archivePath = path.join(releaseRoot, `${folder}.zip`);
const checksumPath = `${archivePath}.sha256`;
const manifestPath = path.join(releaseRoot, `${folder}.files.json`);

const publicPaths = [
  'index.html',
  'styles.css',
  'src',
  'assets',
  'docs',
  'manifest.webmanifest',
  'sw.js',
  '.nojekyll',
  'LICENSE',
  'README.md',
  'CHANGELOG.md',
];

function walk(directory, prefix = '') {
  const rows = [];
  for (const name of readdirSync(directory).sort()) {
    const absolute = path.join(directory, name);
    const relative = prefix ? `${prefix}/${name}` : name;
    const info = statSync(absolute);
    if (info.isDirectory()) rows.push(...walk(absolute, relative));
    else if (info.isFile()) rows.push({ absolute, relative, info });
  }
  return rows;
}

if (!existsSync(releaseRoot)) mkdirSync(releaseRoot);
if (!staging.startsWith(releaseRoot + path.sep)) throw new Error('Unsafe staging directory');
rmSync(staging, { recursive: true, force: true });
rmSync(archivePath, { force: true });
rmSync(checksumPath, { force: true });
rmSync(manifestPath, { force: true });
mkdirSync(staging, { recursive: true });

const copied = [];
for (const relative of publicPaths) {
  const source = path.join(root, relative);
  if (!existsSync(source)) {
    if (relative === 'CHANGELOG.md') continue;
    throw new Error(`Missing public release file: ${relative}`);
  }
  const info = statSync(source);
  if (!info.isFile() && !info.isDirectory()) throw new Error(`Not a regular release input: ${relative}`);
  const target = path.join(staging, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true });
  copied.push(relative);
}

const files = walk(staging);
if (files.length === 0) throw new Error('Nothing copied into release folder');

// CRC32 (IEEE 802.3, reflected polynomial used by ZIP).
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((date.getSeconds() >> 1) & 31),
    date: (((year - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31),
  };
}

const localParts = [];
const centralParts = [];
let offset = 0;

for (const { absolute, relative, info } of files) {
  const name = Buffer.from(`${folder}/${relative}`, 'utf8');
  const data = readFileSync(absolute);
  const compressed = deflateRawSync(data, { level: 9 });
  const method = compressed.length < data.length ? 8 : 0;
  const payload = method === 8 ? compressed : data;
  const crc = crc32(data);
  const stamp = dosDateTime(info.mtime);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(stamp.time, 10);
  local.writeUInt16LE(stamp.date, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);
  localParts.push(local, name, payload);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE((3 << 8) | 20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt16LE(stamp.time, 12);
  central.writeUInt16LE(stamp.date, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(payload.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(((0o100644 << 16) >>> 0), 38);
  central.writeUInt32LE(offset, 42);
  centralParts.push(central, name);
  offset += 30 + name.length + payload.length;
}

const centralDirectory = Buffer.concat(centralParts);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(centralDirectory.length, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);
const zip = Buffer.concat([...localParts, centralDirectory, end]);
writeFileSync(archivePath, zip);

const zipHash = createHash('sha256').update(zip).digest('hex');
writeFileSync(checksumPath, `${zipHash}  ${path.basename(archivePath)}\n`, 'utf8');
writeFileSync(manifestPath, JSON.stringify({
  product,
  version: pkg.version,
  generatedAt: new Date().toISOString(),
  archive: path.basename(archivePath),
  archiveBytes: zip.length,
  archiveSha256: zipHash,
  publicInputs: copied,
  files: files.map(({ relative, absolute, info }) => ({
    path: relative,
    bytes: info.size,
    sha256: createHash('sha256').update(readFileSync(absolute)).digest('hex'),
  })),
}, null, 2) + '\n', 'utf8');

try { chmodSync(archivePath, 0o644); } catch { /* Windows does not use POSIX mode bits. */ }

console.log(`Packaged ${files.length} files → ${path.relative(root, archivePath)}`);
console.log(`ZIP SHA-256: ${zipHash}`);
console.log(`Checksum: ${path.relative(root, checksumPath)}`);
console.log(`Manifest: ${path.relative(root, manifestPath)}`);
