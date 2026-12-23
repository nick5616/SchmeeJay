// Downloads the LiveKit media server for local development into tools/livekit/,
// checking it against the release's checksums. macOS: use `brew install livekit`.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const VERSION = '1.14.0';
const root = path.resolve(import.meta.dirname, '..');
const dest = path.join(root, 'tools', 'livekit');
const exe = path.join(dest, process.platform === 'win32' ? 'livekit-server.exe' : 'livekit-server');

if (fs.existsSync(exe)) {
  console.log(`LiveKit server already at ${exe}`);
  process.exit(0);
}
if (process.platform === 'darwin') {
  console.log('On macOS, install LiveKit with: brew install livekit');
  process.exit(0);
}
const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
const os = process.platform === 'win32' ? 'windows' : 'linux';
const file = `livekit_${VERSION}_${os}_${arch}.${os === 'windows' ? 'zip' : 'tar.gz'}`;
const base = `https://github.com/livekit/livekit/releases/download/v${VERSION}`;

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

console.log(`Downloading ${file}…`);
const [archive, sums] = await Promise.all([get(`${base}/${file}`), get(`${base}/checksums.txt`)]);
const expected = sums.toString().split('\n').find((l) => l.trim().endsWith(file))?.split(/\s+/)[0];
const actual = crypto.createHash('sha256').update(archive).digest('hex');
if (!expected || expected !== actual) throw new Error(`Checksum mismatch for ${file}`);
fs.mkdirSync(dest, { recursive: true });
const archivePath = path.join(dest, file);
fs.writeFileSync(archivePath, archive);
// Windows ships bsdtar, which reads zip files; GNU tar from Git Bash would mistake "C:" for a host.
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
execFileSync(tar, ['-xf', file], { cwd: dest });
fs.rmSync(archivePath);
console.log(`LiveKit server ready at ${exe}`);
