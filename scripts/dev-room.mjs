// Runs everything a room needs for local development: the LiveKit media
// server (dev mode), the Go room server, and Vite.
//   npm run dev:room          this computer only
//   npm run dev:room -- --lan also reachable from other devices on your network
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const lan = process.argv.includes('--lan');

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '127.0.0.1';
}
const host = lan ? lanAddress() : 'localhost';

const local = path.join(root, 'tools', 'livekit', process.platform === 'win32' ? 'livekit-server.exe' : 'livekit-server');
const livekitBin = fs.existsSync(local) ? local : 'livekit-server';
if (livekitBin === 'livekit-server') console.log('Using livekit-server from PATH (run `npm run get-livekit` to download one).');

const procs = [];
function run(name, color, cmd, args, opts = {}) {
  const p = spawn(cmd, args, { cwd: root, env: { ...process.env, ...opts.env }, shell: false, ...opts });
  const tag = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) if (l.trim()) console.log(tag + l);
    });
  };
  pipe(p.stdout);
  pipe(p.stderr);
  p.on('exit', (code) => {
    console.log(`${tag}exited (${code})`);
    shutdown();
  });
  p.on('error', (err) => {
    console.log(`${tag}${err.message}`);
    shutdown();
  });
  procs.push(p);
}

let down = false;
function shutdown() {
  if (down) return;
  down = true;
  for (const p of procs) if (p.exitCode === null) p.kill();
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

run('livekit', 33, livekitBin, ['--dev', '--bind', lan ? '0.0.0.0' : '127.0.0.1']);
// Build the room server first: stopping `go run` can leave the compiled server running.
const serverExe = path.join(root, 'tools', process.platform === 'win32' ? 'room-server.exe' : 'room-server');
fs.mkdirSync(path.dirname(serverExe), { recursive: true });
const built = spawnSync('go', ['build', '-o', serverExe, '.'], { cwd: path.join(root, 'server'), stdio: 'inherit' });
if (built.status !== 0) process.exit(1);
run('room', 36, serverExe, ['-addr', '127.0.0.1:8787', '-db', 'shmeejay.db', '-livekit-url', `ws://${host}:7880`, '-livekit-api', 'http://127.0.0.1:7880'], {
  cwd: path.join(root, 'server'),
});
const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
run('vite', 35, process.execPath, [vite, ...(lan ? ['--host', '0.0.0.0'] : [])]);
console.log(`\nDJ app: http://${host}:5173  (room links open on the same address)\n`);
