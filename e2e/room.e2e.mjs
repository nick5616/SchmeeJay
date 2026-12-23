// End-to-end check of a room in real Chrome: the DJ creates a room and goes
// ON AIR; a listener in a separate browser opens the link, hears the master,
// sees what's playing, gets the beat feed lined up with the audio, and sends
// a reaction back. Starts its own LiveKit (dev mode), room server, and Vite.
// Run: npm run e2e:room   (needs Google Chrome, Go, and tools/livekit or livekit-server on PATH)
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shmeejay-room-e2e-'));
const ROOM_PORT = 8797;
const procs = [];

const portOpen = (port) =>
  new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.on('connect', () => (s.destroy(), resolve(true)));
    s.on('error', () => resolve(false));
  });

async function waitPort(port, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await portOpen(port)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`port ${port} never opened`);
}

function start(cmd, args, opts) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  let log = '';
  p.stdout.on('data', (d) => (log += d));
  p.stderr.on('data', (d) => (log += d));
  p.log = () => log;
  procs.push(p);
  return p;
}

function cleanup() {
  for (const p of procs) if (p.exitCode === null) p.kill();
}
process.on('exit', cleanup);

// LiveKit: reuse one already running in dev mode, else start ours.
if (!(await portOpen(7880))) {
  const local = path.join(root, 'tools', 'livekit', process.platform === 'win32' ? 'livekit-server.exe' : 'livekit-server');
  start(fs.existsSync(local) ? local : 'livekit-server', ['--dev', '--bind', '127.0.0.1']);
  await waitPort(7880);
}
// Build first: killing `go run` would leave the compiled server running.
const serverExe = path.join(dir, process.platform === 'win32' ? 'room-server.exe' : 'room-server');
await new Promise((resolve, reject) => {
  const b = spawn('go', ['build', '-o', serverExe, '.'], { cwd: path.join(root, 'server'), stdio: 'inherit' });
  b.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('go build failed'))));
});
if (await portOpen(ROOM_PORT)) throw new Error(`port ${ROOM_PORT} is already in use`);
// A fake for the link resolver's upstreams (iTunes Search, Odesli, oEmbed), so
// the test never calls real services.
function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) raw.set([(x * 255) / w, (y * 255) / h, 160], y * (w * 3 + 1) + 1 + x * 3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const VIDEO_ID = 'e2eVideo001';
// Fake LRCLIB lyrics: a line every 2 s. The deck track's lines have word times.
const lrcTime = (ms) => `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${((ms % 60000) / 1000).toFixed(2).padStart(5, '0')}`;
const lrc = (prefix, seconds, words) =>
  Array.from({ length: Math.floor(seconds / 2) }, (_, i) => {
    const t = 500 + i * 2000;
    const body = words ? [`${prefix}`, 'line', `${i + 1}`, 'now'].map((w, j) => `<${lrcTime(t + j * 400)}>${w}`).join(' ') : `${prefix} line ${i + 1}`;
    return `[${lrcTime(t)}]${body}`;
  }).join('\n');
const LYRICS = {
  'room loop|room dj': { synced: lrc('Loop', 90, true), duration: 90 },
  'windowlicker|aphex twin': { synced: lrc('Video', 360, false), duration: 367 },
};
const lyricsLookups = [];
const upstream = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const base = `http://${req.headers.host}`;
  const json = (v) => (res.setHeader('Content-Type', 'application/json'), res.end(JSON.stringify(v)));
  if (u.pathname === '/art.png') return res.setHeader('Content-Type', 'image/png'), res.end(png(300, 300));
  if (u.pathname === '/itunes/search') {
    const hit = /windowlicker/i.test(u.searchParams.get('term') ?? '');
    return json({
      results: hit
        ? [{ trackName: 'Windowlicker', artistName: 'Aphex Twin', collectionName: 'Windowlicker', trackTimeMillis: 367000, artworkUrl100: `${base}/art.png`, trackViewUrl: 'https://music.apple.com/us/album/w/1?i=11' }]
        : [],
    });
  }
  if (u.pathname === '/odesli/v1-alpha.1/links') {
    if (!/apple\.com/.test(u.searchParams.get('url') ?? '')) return (res.statusCode = 404), res.end('{}');
    return json({
      entityUniqueId: 'S',
      entitiesByUniqueId: { S: { title: 'Windowlicker', artistName: 'Aphex Twin', thumbnailUrl: `${base}/art.png` } },
      linksByPlatform: { youtube: { url: `https://www.youtube.com/watch?v=${VIDEO_ID}` }, tidal: { url: 'https://listen.tidal.com/track/1' } },
    });
  }
  if (u.pathname === '/lrclib/api/get') {
    lyricsLookups.push({ track: u.searchParams.get('track_name'), agent: req.headers['user-agent'] });
    const hit = LYRICS[`${u.searchParams.get('track_name')}|${u.searchParams.get('artist_name')}`.toLowerCase()];
    if (!hit || Math.abs(Number(u.searchParams.get('duration') ?? hit.duration) - hit.duration) > 2) return (res.statusCode = 404), res.end('{}');
    return json({ id: 1, trackName: u.searchParams.get('track_name'), artistName: u.searchParams.get('artist_name'), duration: hit.duration, instrumental: false, plainLyrics: 'plain', syncedLyrics: hit.synced });
  }
  if (u.pathname === '/lrclib/api/search') return json([]);
  res.statusCode = 404;
  res.end('{}');
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

const room = start(
  serverExe,
  ['-addr', `127.0.0.1:${ROOM_PORT}`, '-db', path.join(dir, 'e2e.db'), '-livekit-url', 'ws://127.0.0.1:7880', '-resolver-base', upstreamUrl],
  { cwd: path.join(root, 'server') },
);
try {
  await waitPort(ROOM_PORT, 120000);
} catch (e) {
  console.log(room.log());
  throw e;
}

process.env.SHMEEJAY_ROOM_SERVER = `http://127.0.0.1:${ROOM_PORT}`;
const { createServer } = await import('vite');
const vite = await createServer({ root, server: { port: 5197, strictPort: false }, logLevel: 'error' });
await vite.listen();
const url = vite.resolvedUrls.local[0].replace(/\/$/, '');

// A 128 BPM loop: kick on every beat, so the listener can line beats up with what it hears.
function wav(file, bpm, seconds, first) {
  const sr = 44100, n = Math.floor(seconds * sr);
  const L = new Float32Array(n);
  for (let t = first; t < seconds; t += 60 / bpm) {
    const s0 = Math.round(t * sr);
    for (let j = 0; j < sr * 0.2 && s0 + j < n; j++) { const s = j / sr; L[s0 + j] += 0.9 * Math.sin(2 * Math.PI * (50 + 120 * Math.exp(-s * 40)) * s) * Math.exp(-s * 18); }
  }
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { const v = Math.round(Math.max(-1, Math.min(1, L[i])) * 32767); buf.writeInt16LE(v, 44 + i * 4); buf.writeInt16LE(v, 46 + i * 4); }
  fs.writeFileSync(path.join(dir, file), buf);
}
wav('Room DJ - Room Loop.wav', 128, 90, 0.1);

const results = [];
const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
const errors = [];
const watch = (page, who) => {
  page.on('console', (m) => m.type() === 'error' && errors.push(`${who}: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
};

// A stand-in for YouTube's embedded player that speaks the same postMessage
// protocol (listening → onReady, commands, infoDelivery with currentTime).
const FAKE_EMBED = `<!doctype html><body style="margin:0;background:#111;color:#eee;font:14px sans-serif;display:grid;place-items:center">
<div id=t>fake player</div><script>
let playing = false, base = 0, at = 0, parentOrigin = '*';
const now = () => (playing ? base + (performance.now() - at) / 1000 : base);
const post = (m) => parent.postMessage(JSON.stringify({ ...m, id: 1, channel: 'widget' }), parentOrigin);
addEventListener('message', (e) => {
  let m; try { m = JSON.parse(e.data); } catch { return; }
  if (m.event === 'listening') { parentOrigin = e.origin; post({ event: 'onReady' }); return; }
  if (m.event !== 'command') return;
  if (m.func === 'playVideo' && !playing) { base = now(); at = performance.now(); playing = true; window.startedAt = Date.now(); post({ event: 'onStateChange', info: 1 }); }
  if (m.func === 'pauseVideo' && playing) { base = now(); playing = false; post({ event: 'onStateChange', info: 2 }); }
  if (m.func === 'seekTo') { base = m.args[0]; at = performance.now(); }
});
setInterval(() => { post({ event: 'infoDelivery', info: { currentTime: now(), playerState: playing ? 1 : 2 } }); document.getElementById('t').textContent = 'fake player ' + now().toFixed(1); }, 250);
</script></body>`;
const fakeYouTube = (ctx) =>
  ctx.route('https://www.youtube.com/**', (route) =>
    route.request().url().includes('/embed/')
      ? route.fulfill({ status: 200, contentType: 'text/html', body: FAKE_EMBED })
      : route.fulfill({ status: 404, body: '' }),
  );

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  // ---- DJ ----
  const djCtx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await fakeYouTube(djCtx);
  const dj = await djCtx.newPage();
  watch(dj, 'dj');
  await dj.goto(url);
  await dj.click('.sg-start').catch(() => {});
  await dj.waitForLoadState('networkidle');
  await dj.waitForTimeout(2500);
  await dj.goto(url);
  await dj.click('.sg-start');
  await dj.waitForFunction(() => window.__shmeejay?.getState().ui.audioReady, null, { timeout: 20000 });
  await dj.keyboard.press('Tab');
  await dj.waitForSelector('.library');
  await dj.setInputFiles('.library input[type=file][multiple]', [path.join(dir, 'Room DJ - Room Loop.wav')]);
  await dj.waitForFunction(() => Object.keys(window.__shmeejay.getState().library.tracks).length === 1, null, { timeout: 20000 });
  await dj.keyboard.press('ArrowLeft');
  await dj.waitForFunction(() => {
    const s = window.__shmeejay.getState();
    return s.decks[1].status === 'ready' && typeof s.analysis[s.decks[1].trackId] === 'object';
  }, null, { timeout: 30000 });
  await dj.evaluate(() => {
    window.__shmeejay.dispatch({ id: 'deck1.play', type: 'press', source: 'remote' });
    window.__shmeejay.dispatch({ id: 'deck1.play', type: 'release', source: 'remote' });
  });

  await dj.click('.rb-btn:has-text("Room")');
  await dj.fill('.room-panel input >> nth=0', 'Test DJ');
  await dj.fill('.rp-create input', 'E2E Room');
  await dj.click('.rp-create button');
  await dj.waitForFunction(() => window.__shmeejay.getState().room.status === 'open', null, { timeout: 20000 }).catch(() => {});
  let djRoom = await dj.evaluate(() => window.__shmeejay.getState().room);
  check('DJ opened a room', djRoom.status === 'open' && djRoom.slug === 'e2e-room', JSON.stringify({ status: djRoom.status, error: djRoom.error }));
  await dj.click('.rp-onair');
  await dj.waitForFunction(() => window.__shmeejay.getState().room.onAir, null, { timeout: 15000 }).catch(() => {});
  djRoom = await dj.evaluate(() => window.__shmeejay.getState().room);
  check('DJ is ON AIR', djRoom.onAir && !!djRoom.sessionId);
  const link = await dj.inputValue('.rp-link input');
  check('invite link has a token', /\/r\/e2e-room\?t=[\w-]{10,}$/.test(link), link);
  const onAirAt = Date.now();

  // ---- Listener (separate browser profile) ----
  const lsCtx = await browser.newContext({ viewport: { width: 420, height: 860 } });
  await fakeYouTube(lsCtx);
  const ls = await lsCtx.newPage();
  watch(ls, 'listener');
  await ls.goto(link);
  await ls.waitForSelector('.ls-join input');
  await ls.fill('.ls-join input', 'Friend');
  await ls.click('.ls-listen');
  await ls.waitForFunction(() => window.__listener?.getState().phase === 'in', null, { timeout: 20000 }).catch(() => {});
  await ls.waitForFunction(() => window.__listener.getState().hearing, null, { timeout: 20000 }).catch(() => {});
  let st = await ls.evaluate(() => window.__listener.getState());
  check('listener joined and receives the master', st.phase === 'in' && st.hearing, JSON.stringify({ phase: st.phase, error: st.error, hearing: st.hearing }));
  check('listener sees ON AIR', st.onAir);

  // Audio is actually arriving.
  let level = 0;
  for (let i = 0; i < 40 && level < 0.05; i++) {
    await ls.waitForTimeout(100);
    level = await ls.evaluate(() => {
      const a = window.__listener.analyser();
      if (!a) return 0;
      const b = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(b);
      return Math.max(...b.map(Math.abs));
    });
  }
  check('listener hears audio', level > 0.05, `peak ${level.toFixed(3)}`);

  await ls.waitForFunction(() => window.__listener.getState().nowPlaying?.song?.title === 'Room Loop', null, { timeout: 10000 }).catch(() => {});
  st = await ls.evaluate(() => window.__listener.getState());
  check('now playing reaches the listener', st.nowPlaying?.song?.title === 'Room Loop' && st.nowPlaying?.song?.artist === 'Room DJ', JSON.stringify(st.nowPlaying?.song));
  check('listener sees who is here', st.people.some((p) => p.dj && p.name === 'Test DJ') && st.people.some((p) => p.name === 'Friend'), JSON.stringify(st.people));
  await dj.waitForFunction(() => window.__shmeejay.getState().room.participants.some((p) => p.name === 'Friend'), null, { timeout: 5000 }).catch(() => {});
  djRoom = await dj.evaluate(() => window.__shmeejay.getState().room);
  check('DJ sees the listener', djRoom.participants.some((p) => p.name === 'Friend'));

  // Clock and beat feed.
  await ls.waitForTimeout(3000);
  st = await ls.evaluate(() => window.__listener.getState());
  const frames = await ls.evaluate(() => window.__listener.frames().length);
  const lastFrame = await ls.evaluate(() => window.__listener.frames().at(-1));
  check('clock synced', st.clockSynced, `rtt ${st.clockRttMs.toFixed(1)} ms`);
  check('beat feed arrives (~30/s)', frames >= 60 && Math.abs(lastFrame.bpm - 128) < 0.1 && lastFrame.liveDeck === 1, `${frames} frames, bpm ${lastFrame?.bpm}`);
  check('playout delay estimate is plausible', st.playoutMs > 50 && st.playoutMs < 1500, `${st.playoutMs.toFixed(0)} ms`);

  // Beats line up with what the listener hears: the predicted beat phase at each
  // kick onset in the listener's own audio should be near 0.
  const phaseErrors = await ls.evaluate(async () => {
    const a = window.__listener.analyser();
    const ctx = a.context;
    const full = new Float32Array(a.fftSize);
    const out = [];
    let prev = 0;
    let lastOnset = 0;
    // Sample the newest 256 samples every few ms for 6 s.
    const { extrapolatePhase } = await import('/src/room/protocol.ts');
    const lr = await import('/src/room/listener-room.ts');
    const end = performance.now() + 6000;
    while (performance.now() < end) {
      await new Promise((r) => setTimeout(r, 4));
      a.getFloatTimeDomainData(full);
      let peak = 0;
      for (let i = full.length - 256; i < full.length; i++) peak = Math.max(peak, Math.abs(full[i]));
      const now = performance.now();
      if (peak > 0.25 && prev < 0.1 && now - lastOnset > 200) {
        lastOnset = now;
        const heard = lr.heardFrame();
        // Where in the buffer the kick starts, so polling delay doesn't count.
        let i = full.length - 256;
        while (i < full.length && Math.abs(full[i]) <= 0.25) i++;
        const ageMs = ((full.length - i) / ctx.sampleRate) * 1000;
        if (heard) {
          // The analyser sees audio when it's rendered, an output latency before it's heard.
          const outMs = (ctx.outputLatency || ctx.baseLatency || 0) * 1000;
          const p = extrapolatePhase(heard.frame, heard.sinceMs + outMs - ageMs).beatPhase;
          out.push(p > 0.5 ? p - 1 : p);
        }
      }
      prev = peak;
    }
    return out;
  });
  const sorted = [...phaseErrors].sort((x, y) => x - y);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : NaN;
  const msErr = (median * 60000) / 128;
  check('beat feed lines up with heard audio (within 25 ms)', sorted.length >= 6 && Math.abs(msErr) < 25, `${sorted.length} onsets, median error ${msErr.toFixed(1)} ms`);

  // Reaction from listener reaches DJ.
  await ls.click('.ls-react button >> nth=0');
  await dj.waitForFunction(() => window.__shmeejay.getState().room.reactions.some((r) => r.from === 'Friend'), null, { timeout: 5000 }).catch(() => {});
  djRoom = await dj.evaluate(() => window.__shmeejay.getState().room);
  check('reaction reaches the DJ', djRoom.reactions.some((r) => r.emoji === '🔥' && r.from === 'Friend'));

  // ---- Lyrics ----
  // The deck's track got lyrics from (fake) LRCLIB through the room server once the room opened.
  await dj.waitForFunction(() => window.__shmeejay.getState().lyrics.slots.deck1.status === 'synced', null, { timeout: 10000 }).catch(() => {});
  let slot = await dj.evaluate(() => window.__shmeejay.getState().lyrics.slots.deck1);
  check('DJ finds lyrics for the deck track', slot.status === 'synced' && slot.source === 'lrclib' && lyricsLookups.some((l) => /^ShmeeJay/.test(l.agent ?? '')), JSON.stringify({ status: slot.status, error: slot.error }));
  await ls.waitForFunction(async () => (await import('/src/room/listener-room.ts')).heardLyrics().length === 1, null, { timeout: 10000 }).catch(() => {});
  // Lyrics follow the deck's playhead, delayed by this listener's playout delay
  // (which runs from the DJ's master, before the DJ's own output latency).
  const lyricsTiming = async () => {
    const errs = [];
    for (let i = 0; i < 6; i++) {
      const d = await dj.evaluate(async () => {
        const e = window.__shmeejay.getEngine();
        const out = (e.ctx.currentTime - e.heardTime()) * 1000;
        return { pos: (await import('/src/lyrics/dj-lyrics.ts')).lyricPosition('deck1') + out, t: Date.now() };
      });
      const l = await ls.evaluate(async () => {
        const { heardLyrics } = await import('/src/room/listener-room.ts');
        return { pos: heardLyrics()[0]?.pos ?? NaN, t: Date.now(), playout: window.__listener.getState().playoutMs };
      });
      errs.push(l.pos - (d.pos + (l.t - d.t) - l.playout));
      await ls.waitForTimeout(150);
    }
    errs.sort((a, b) => a - b);
    return errs[3];
  };
  let lyErr = await lyricsTiming();
  check('lyrics follow the deck, timed to what the listener hears', Math.abs(lyErr) < 40, `${lyErr.toFixed(1)} ms off`);
  // What's on screen is the line (and word) being heard.
  const onScreen = (page, sel) =>
    page.evaluate(async (sel) => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const el = document.querySelector(`${sel} .shj-ly-cur`);
      return { text: el?.textContent ?? '', now: !!el?.querySelector('.w.now'), next: document.querySelector(`${sel} .shj-ly-next`)?.textContent ?? '', hidden: document.querySelector(`${sel} .shj-lyrics`)?.hidden ?? true, pos: document.querySelector(`${sel} .shj-lyrics`)?.dataset.pos };
    }, sel);
  let lyScreen = await onScreen(ls, '.ls-lyrics');
  const expected = await ls.evaluate(async () => {
    const { heardLyrics } = await import('/src/room/listener-room.ts');
    const { lineAt } = await import('/src/lyrics/lrc.ts');
    const [x] = heardLyrics();
    return x ? x.doc.lines.slice(Math.max(0, lineAt(x.doc.lines, x.pos) - 1), lineAt(x.doc.lines, x.pos) + 1).map((l) => l.text) : [];
  });
  check('listener sees the current line, word by word, and the next line', !lyScreen.hidden && expected.includes(lyScreen.text) && /^Loop line \d+ now$/.test(lyScreen.text) && lyScreen.now && /^Loop line/.test(lyScreen.next), JSON.stringify(lyScreen));
  await ls.screenshot({ path: path.join(dir, 'listener-lyrics.png') });

  // Re-sync from the DJ's Lyrics panel: click the line being sung.
  await dj.click('.rb-btn:has-text("Lyrics")');
  await dj.waitForSelector('.ly-lines li', { timeout: 5000 }).catch(() => {});
  check('DJ panel lists the lyrics', (await dj.locator('.ly-source:has-text("Synced · LRCLIB")').count()) >= 1 && (await dj.locator('.ly-lines li').count()) === 45);
  await dj.click('.ly-lines li >> nth=4');
  slot = await dj.evaluate(() => window.__shmeejay.getState().lyrics.slots.deck1);
  const savedOffset = await dj.evaluate((id) => JSON.parse(localStorage.getItem('shmeejay.lyricOffsets') ?? '{}')[`track:${id}`], slot.key);
  await ls.waitForTimeout(1500);
  lyErr = await lyricsTiming();
  check('clicking a line re-syncs the room to it, saved per track', slot.offsetMs !== 0 && savedOffset === slot.offsetMs && Math.abs(lyErr) < 40, `offset ${slot.offsetMs} ms, ${lyErr.toFixed(1)} ms off`);
  await dj.click('.ly-offset-val');
  await dj.waitForFunction(() => window.__shmeejay.getState().lyrics.slots.deck1.offsetMs === 0);

  // The DJ's own LRC wins over the lookup.
  await dj.evaluate(async () => {
    const s = window.__shmeejay.getState();
    (await import('/src/library/library.ts')).editTrack(s.decks[1].trackId, { lyricsLrc: '[00:00.00]Own words A\n[00:30.00]Own words B\n[01:00.00]Own words C' });
  });
  await ls.waitForFunction(() => document.querySelector('.ls-lyrics .shj-ly-cur')?.textContent.startsWith('Own words'), null, { timeout: 6000 }).catch(() => {});
  slot = await dj.evaluate(() => window.__shmeejay.getState().lyrics.slots.deck1);
  lyScreen = await onScreen(ls, '.ls-lyrics');
  check('the DJ’s own LRC wins and reaches listeners', slot.source === 'own' && /^Own words [ABC]$/.test(lyScreen.text), `${slot.source}: ${lyScreen.text}`);
  await dj.evaluate(async () => {
    const s = window.__shmeejay.getState();
    (await import('/src/library/library.ts')).editTrack(s.decks[1].trackId, { lyricsLrc: undefined });
  });
  await ls.waitForFunction(() => document.querySelector('.ls-lyrics .shj-ly-cur')?.textContent.startsWith('Loop line'), null, { timeout: 6000 }).catch(() => {});

  // The DJ turns lyrics off for the room (a room setting, carried by the scene).
  await dj.click('.lyrics-panel label:has-text("Show lyrics to the room") input');
  await ls.waitForTimeout(1500);
  lyScreen = await onScreen(ls, '.ls-lyrics');
  const lyricsSetting = await dj.evaluate(() => window.__shmeejay.getState().room.settings.lyricsOnByDefault);
  check('DJ can turn lyrics off for the room', lyScreen.hidden && lyricsSetting === false);
  await dj.click('.lyrics-panel label:has-text("Show lyrics to the room") input');
  await ls.waitForTimeout(1500);
  await dj.screenshot({ path: path.join(dir, 'dj-lyrics.png') });
  // A listener moves them, or hides them for themselves only.
  await ls.click('.ls-chip:has-text("Visuals")');
  await ls.click('.ls-lyrics-look .ls-chip:has-text("Lyrics top")');
  lyScreen = await onScreen(ls, '.ls-lyrics');
  const top = lyScreen.pos === 'top' && !lyScreen.hidden;
  await ls.click('.ls-toggles label:has-text("Lyrics") input');
  lyScreen = await onScreen(ls, '.ls-lyrics');
  const djLook = await dj.evaluate(async () => (await import('/src/visuals/scene.ts')).lyricsLook(window.__shmeejay.getState().visuals.scene));
  check('listeners move or hide lyrics for themselves', top && lyScreen.hidden && djLook.show && djLook.pos === 'bottom');
  await ls.click('.ls-toggles label:has-text("Lyrics") input');
  await ls.click('.ls-lyrics-look .ls-chip:has-text("Bottom")');
  await ls.click('.ls-x');
  await dj.click('.lyrics-panel .close');

  // ---- Visuals ----
  dj.on('dialog', (d) => void d.accept());
  const luma = async (page, handle, ms = 600) => {
    await page.evaluate((h) => (window[h].renderer.probe = []), handle);
    await page.waitForTimeout(ms);
    return page.evaluate((h) => {
      const p = window[h].renderer.probe;
      window[h].renderer.probe = null;
      return { n: p.length, mean: p.reduce((a, x) => a + x.l, 0) / Math.max(1, p.length), series: p };
    }, handle);
  };
  await ls.waitForFunction(() => window.__listenerVisuals?.renderer.stats.frames > 20, null, { timeout: 15000 }).catch(() => {});
  let lv = await luma(ls, '__listenerVisuals');
  check('listener draws visuals', lv.n > 5 && lv.mean > 0.003, `${lv.n} frames, mean luminance ${lv.mean.toFixed(3)}`);

  await dj.click('.rb-btn:has-text("Visuals")');
  await dj.waitForFunction(() => window.__djVisuals?.renderer.stats.frames > 20, null, { timeout: 15000 }).catch(() => {});
  const dv = await luma(dj, '__djVisuals');
  const djStats = await dj.evaluate(() => window.__djVisuals?.renderer.stats);
  check('DJ preview draws visuals', dv.n > 5 && dv.mean > 0.003, `${dv.n} frames, ${djStats?.width}x${djStats?.height}, ${djStats?.fps.toFixed(0)} fps`);
  const previewLyrics = await onScreen(dj, '.vp-lyrics');
  check('DJ preview shows the lyrics', !previewLyrics.hidden && /^Loop line/.test(previewLyrics.text), previewLyrics.text);

  // Auto would change scenes on phrase boundaries mid-check: turn it off.
  await dj.evaluate(() => {
    if (!window.__shmeejay.getState().visuals.scene.auto) return;
    window.__shmeejay.dispatch({ id: 'visuals.auto', type: 'press', source: 'remote' });
    window.__shmeejay.dispatch({ id: 'visuals.auto', type: 'release', source: 'remote' });
  });
  // A scene change reaches the listener when they hear the moment it was made.
  const playout = await ls.evaluate(() => window.__listener.getState().playoutMs);
  const clickedAt = Date.now();
  await dj.click('.vp-preset >> nth=4');
  await ls.waitForFunction(() => window.__listener.getState().roomScene.name === 'plasma', null, { timeout: 5000 }).catch(() => {});
  const lag = Date.now() - clickedAt;
  st = await ls.evaluate(() => window.__listener.getState());
  check('scene change lands after the playout delay', st.roomScene.name === 'plasma' && lag > playout - 200 && lag < playout + 1500, `${lag} ms (playout ${playout.toFixed(0)} ms)`);

  // Just me: the listener's own look doesn't touch the room.
  await ls.click('.ls-chip:has-text("Visuals")');
  await ls.click('.ls-presets .ls-chip:has-text("Kaleidoscope")');
  let shown = await ls.evaluate(async () => {
    const { effectiveScene } = await import('/src/visuals/scene.ts');
    const s = window.__listener.getState();
    return effectiveScene(s.roomScene, s.look).name;
  });
  let djScene = await dj.evaluate(() => window.__shmeejay.getState().visuals.scene);
  check('listener can change their own look', shown === 'kaleidoscope' && djScene.name === 'plasma');
  check('listener can’t set it for everyone by default', (await ls.locator('.ls-everyone').count()) === 0);
  await ls.click('.ls-follow button:has-text("Follow room")');
  shown = await ls.evaluate(() => window.__listener.getState().look);
  // Lyrics placement is a reading preference, so it stays.
  check('Follow room drops their changes', Object.keys(shown).every((k) => k === 'lyrics'), JSON.stringify(shown));

  // A listener's forged scene is ignored while they have no permission.
  const forge = (version) =>
    ls.evaluate(async (v) => {
      const { encode } = await import('/src/room/protocol.ts');
      const s = window.__listener.getState().roomScene;
      const scene = { ...s, name: 'forged', version: v, locked: false, open: true };
      await window.__listener.room().localParticipant.publishData(encode({ type: 'scene', scene, at: 0 }), { reliable: true });
    }, version);
  await forge(Number.MAX_SAFE_INTEGER);
  await dj.waitForTimeout(800);
  djScene = await dj.evaluate(() => window.__shmeejay.getState().visuals.scene);
  check('scenes from listeners without permission are ignored', djScene.name === 'plasma', JSON.stringify({ name: djScene.name, owner: djScene.ownerId, auto: djScene.auto, open: djScene.open, v: djScene.version }));

  // The DJ lets listeners change it for everyone.
  await dj.click('.vp-toggles label:has-text("Listeners can change") input');
  await ls.waitForSelector('.ls-everyone', { timeout: 5000 }).catch(() => {});
  await ls.click('.ls-presets .ls-chip:has-text("Tunnel + ring")');
  await ls.click('.ls-everyone').catch(() => {});
  await dj.waitForFunction(() => window.__shmeejay.getState().visuals.scene.name === 'tunnel-ring', null, { timeout: 5000 }).catch(() => {});
  djScene = await dj.evaluate(() => window.__shmeejay.getState().visuals.scene);
  check('listener sets the scene for everyone when allowed', djScene.name === 'tunnel-ring' && djScene.ownerId === st.identity, djScene.ownerId);
  check('DJ panel shows who set it', (await dj.locator('.vp-sub:has-text("Set by Friend")').count()) === 1);

  // Locked: nobody but the DJ.
  await dj.click('.vp-toggles label:has-text("Lock") input');
  await ls.waitForSelector('text=The DJ locked the room visuals', { timeout: 5000 }).catch(() => {});
  check('lock hides the button', (await ls.locator('.ls-everyone').count()) === 0);
  await forge(djScene.version + 1e12);
  await dj.waitForTimeout(800);
  djScene = await dj.evaluate(() => window.__shmeejay.getState().visuals.scene);
  check('locked scene ignores listener scenes', djScene.name === 'tunnel-ring' && djScene.locked);
  await dj.click('.vp-toggles label:has-text("Lock") input');
  await dj.click('.vp-toggles label:has-text("Listeners can change") input');

  // VJ role from the host.
  await dj.click('.rb-btn:has-text("E2E Room")');
  await dj.click('.rp-people li:has-text("Friend") .rp-vj');
  await ls.waitForFunction(() => window.__listener.getState().roles.includes('vj'), null, { timeout: 5000 }).catch(() => {});
  st = await ls.evaluate(() => window.__listener.getState());
  check('host makes a listener a VJ', st.roles.includes('vj'));
  await ls.waitForSelector('.ls-everyone', { timeout: 5000 }).catch(() => {});
  check('VJ may set the scene for everyone', (await ls.locator('.ls-everyone').count()) === 1);
  await dj.click('.rp-people li:has-text("Friend") .rp-vj');
  await ls.click('.ls-x');
  await dj.click('.rb-btn:has-text("Visuals")');
  await dj.waitForFunction(() => window.__djVisuals?.renderer.stats.frames > 5, null, { timeout: 10000 }).catch(() => {});

  // Flash limiter, measured on what the preview actually shows: the beat
  // strobe asks for flashes on every sixteenth (8.5 a second at 128 BPM).
  await dj.click('.vp-preset >> nth=7');
  await dj.waitForTimeout(1200);
  const flashes = async () => {
    const r = await luma(dj, '__djVisuals', 3500);
    return dj.evaluate(async (series) => (await import('/src/visuals/flash.ts')).maxFlashesPerSecond(series), r.series);
  };
  const limited = await flashes();
  await dj.click('.vp-toggles label:has-text("Flash limiter") input');
  const unlimited = await flashes();
  await dj.click('.vp-toggles label:has-text("Flash limiter") input');
  check('flash limiter holds a fast strobe to 3 flashes a second', limited <= 3 && unlimited > 3, `${limited}/s with the limiter, ${unlimited}/s without`);

  // Blackout reaches listeners too.
  await dj.click('.vp-preset >> nth=0');
  await dj.keyboard.press('KeyH');
  await ls.waitForFunction(() => window.__listener.getState().roomScene.blackout, null, { timeout: 5000 }).catch(() => {});
  await ls.waitForTimeout(1500);
  lv = await luma(ls, '__listenerVisuals', 400);
  check('blackout reaches listeners', lv.mean < 0.002, `mean luminance ${lv.mean.toFixed(4)}`);
  await dj.keyboard.press('KeyH');

  // MilkDrop through Butterchurn.
  await dj.click('.vp-preset >> nth=6');
  await dj.waitForTimeout(4000);
  const md = await luma(dj, '__djVisuals', 600);
  check('MilkDrop scene draws', md.mean > 0.002, `mean luminance ${md.mean.toFixed(3)}`);

  // Projector window.
  const [popup] = await Promise.all([dj.waitForEvent('popup', { timeout: 5000 }).catch(() => null), dj.click('.vp-row button:has-text("Projector window")')]);
  await dj.waitForTimeout(1500);
  const projFrames = await dj.evaluate(async () => (await import('/src/visuals/dj-visuals.ts')).projectorHandle()?.renderer.stats.frames ?? 0);
  check('projector window draws', !!popup && projFrames > 10, `${projFrames} frames`);
  const projLyrics = popup ? await popup.evaluate(() => document.querySelector('.shj-ly-cur')?.textContent ?? '') : '';
  check('projector window shows the lyrics', /^Loop line/.test(projLyrics), projLyrics);
  await popup?.close();
  await dj.click('.vp-preset >> nth=0');


  // ---- Requests ----
  const lsLevel = (page) =>
    page.evaluate(() => {
      const a = window.__listener.analyser();
      const b = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(b);
      return Math.max(...b.map(Math.abs));
    });
  await ls.click('.ls-chip:has-text("Requests")');
  const what = ls.locator('.lr-form input >> nth=0');
  // Typing a title finds it in the DJ's library (asked over the data channel).
  await what.fill('room loop');
  await ls.waitForSelector('.lr-option:has-text("In the DJ")', { timeout: 8000 }).catch(() => {});
  check('request preview finds the song in the DJ library', (await ls.locator('.lr-option:has-text("Room Loop") .lr-chip-deck').count()) === 1);
  await ls.fill('.lr-form label:has-text("Note") input', 'Play it loud');
  await ls.fill('.lr-form label:has-text("Dedicate") input', 'Sam');
  await ls.click('.lr-when button:has-text("Next")');
  await ls.click('.lr-form .ls-listen');
  await dj.waitForFunction(() => window.__shmeejay.getState().room.requests.length === 1, null, { timeout: 5000 }).catch(() => {});
  let reqs = await dj.evaluate(() => window.__shmeejay.getState().room.requests);
  const loopReq = reqs[0];
  check(
    'request reaches the DJ through the server',
    loopReq?.song?.title === 'Room Loop' && loopReq.fromName === 'Friend' && loopReq.note === 'Play it loud' && loopReq.dedicateTo === 'Sam' && loopReq.when === 'next',
    JSON.stringify(loopReq),
  );
  // The default cooldown stops a second one.
  await what.fill('something like charli xcx');
  await ls.waitForSelector('.lr-option:has-text("Send as text")', { timeout: 8000 }).catch(() => {});
  await ls.click('.lr-form .ls-listen');
  await ls.waitForSelector('.lr-form .ls-error', { timeout: 5000 }).catch(() => {});
  check('cooldown limits requests', /Wait \d+ minutes?/.test((await ls.locator('.lr-form .ls-error').textContent().catch(() => '')) ?? ''));
  // The DJ turns the cooldown off in the room panel.
  await dj.click('.rb-btn:has-text("E2E Room")');
  await dj.fill('.rp-requests label:has-text("Cooldown") input', '0');
  await dj.click('.rp-requests button:has-text("Save request settings")');
  await dj.waitForFunction(() => window.__shmeejay.getState().room.settings.requestCooldownSec === 0, null, { timeout: 5000 }).catch(() => {});

  // A second listener asks for a song by title: resolved with art and sources.
  const palCtx = await browser.newContext({ viewport: { width: 420, height: 860 } });
  await fakeYouTube(palCtx);
  const pal = await palCtx.newPage();
  watch(pal, 'pal');
  await pal.goto(link);
  await pal.fill('.ls-join input', 'Pal');
  await pal.click('.ls-listen');
  await pal.waitForFunction(() => window.__listener?.getState().hearing, null, { timeout: 20000 }).catch(() => {});
  await pal.click('.ls-chip:has-text("Requests")');
  await pal.locator('.lr-form input >> nth=0').fill('windowlicker');
  await pal.waitForSelector('.lr-option:has-text("Aphex Twin")', { timeout: 8000 }).catch(() => {});
  const preview = await pal.evaluate(() => {
    const o = document.querySelector('.lr-option.on');
    return { art: o?.querySelector('img')?.getAttribute('src') ?? '', chips: [...(o?.querySelectorAll('.lr-chip') ?? [])].map((c) => c.textContent) };
  });
  check(
    'resolver preview shows art and how it can play',
    preview.art.startsWith('data:image/jpeg;base64,') && preview.chips.includes('YouTube video') && preview.chips.includes('Tidal'),
    `${preview.art.length} byte art, ${preview.chips.join(', ')}`,
  );
  await pal.screenshot({ path: path.join(dir, 'request-form.png') });
  await pal.click('.lr-form .ls-listen');
  await ls.waitForSelector('.lr-req:has-text("Windowlicker") .lr-vote', { timeout: 5000 }).catch(() => {});
  await ls.click('.lr-req:has-text("Windowlicker") .lr-vote').catch(() => {});
  await dj.waitForFunction(() => window.__shmeejay.getState().room.requests.some((q) => q.song?.title === 'Windowlicker' && q.upvotes.length === 1), null, { timeout: 5000 }).catch(() => {});
  reqs = await dj.evaluate(() => window.__shmeejay.getState().room.requests);
  const wlReq = reqs.find((q) => q.song?.title === 'Windowlicker');
  check('listeners upvote each other’s requests', wlReq?.upvotes.length === 1);
  await pal.locator('.lr-form input >> nth=0').fill('something like charli xcx');
  await pal.waitForSelector('.lr-option:has-text("Send as text")', { timeout: 8000 }).catch(() => {});
  await pal.click('.lr-form .ls-listen');
  await dj.waitForFunction(() => window.__shmeejay.getState().room.requests.length === 3, null, { timeout: 5000 }).catch(() => {});

  // The DJ's drawer: sorted by upvotes, with sources.
  await dj.click('.rb-btn:has-text("Requests")');
  await dj.waitForSelector('.rq-card', { timeout: 5000 }).catch(() => {});
  const firstCard = await dj.locator('.rq-card >> nth=0').textContent().catch(() => '');
  const badge = await dj.locator('.rb-badge').textContent().catch(() => '');
  check('DJ queue sorts by upvotes and shows the badge', firstCard.includes('Windowlicker') && badge === '3', `${badge} · ${firstCard.slice(0, 60)}`);
  check('DJ queue offers Load to deck for library songs', (await dj.locator(`.rq-card[data-request="${loopReq?.id}"] button:has-text("Load ▸ 2")`).count()) === 1);
  await dj.screenshot({ path: path.join(dir, 'dj-requests.png') });

  // Decline with a reason only the requester sees.
  const textReq = reqs.length ? (await dj.evaluate(() => window.__shmeejay.getState().room.requests)).find((q) => !q.song) : null;
  await dj.click(`.rq-card[data-request="${textReq?.id}"] button:has-text("Decline")`);
  await dj.click(`.rq-card[data-request="${textReq?.id}"] button:has-text("Not tonight")`);
  await pal.waitForSelector('.lr-reason:has-text("Not tonight")', { timeout: 5000 }).catch(() => {});
  const friendView = await ls.evaluate((id) => window.__listener.getState().requests.find((q) => q.id === id), textReq?.id);
  check(
    'decline reason reaches only the requester',
    (await pal.locator('.lr-reason:has-text("Not tonight")').count()) === 1 && friendView?.status === 'declined' && !friendView.declineReason,
  );

  // Load to deck, then play it: the request is marked Played and the track card credits it.
  await dj.click(`.rq-card[data-request="${loopReq?.id}"] button:has-text("Load ▸ 2")`);
  await dj.waitForFunction(() => window.__shmeejay.getState().decks[2].status === 'ready', null, { timeout: 20000 }).catch(() => {});
  await ls.waitForSelector('.lr-sheet h3:has-text("Up next")', { timeout: 5000 }).catch(() => {});
  check('Load to deck puts it in Up next for listeners', (await ls.locator('.lr-sheet h3:has-text("Up next")').count()) === 1);
  await dj.evaluate(() => {
    const d = window.__shmeejay.dispatch;
    d({ id: 'deck2.play', type: 'press', source: 'remote' });
    d({ id: 'deck2.play', type: 'release', source: 'remote' });
    d({ id: 'mixer.crossfader', type: 'value', value: 1, source: 'remote' });
  });

  await ls.waitForFunction((id) => window.__listener.getState().requests.find((q) => q.id === id)?.status === 'played', loopReq?.id, { timeout: 8000 }).catch(() => {});
  await ls.click('.ls-x');
  await ls.waitForSelector('.ls-requested', { timeout: 8000 }).catch(() => {});
  check(
    'playing a request marks it Played and credits the requester',
    (await ls.evaluate((id) => window.__listener.getState().requests.find((q) => q.id === id)?.status, loopReq?.id)) === 'played' &&
      ((await ls.locator('.ls-requested').textContent().catch(() => '')) ?? '').includes('Requested by Friend · for Sam'),
  );

  // Play now: the sync lane. Everyone starts the official player together.
  await dj.click(`.rq-card[data-request="${wlReq?.id}"] button:has-text("Play now")`);
  await ls.waitForFunction(() => window.__listener.getState().sync?.mediaId === 'e2eVideo001', null, { timeout: 5000 }).catch(() => {});
  const cue = await ls.evaluate(() => window.__listener.getState().sync);
  const frameAttr = await ls.evaluate(() => document.querySelector('.ls-sync-player iframe')?.hasAttribute('credentialless'));
  check('Play now cues every device ~3 s ahead', !!cue && cue.kind === 'youtube' && frameAttr === true, JSON.stringify(cue));
  await ls.waitForTimeout(Math.max(0, cue ? cue.startAt - (await ls.evaluate(() => window.__listener.clock().now())) : 0) + 1500);
  const startedAt = async (page, mod) =>
    page.evaluate(async (m) => {
      const lane = (await import(m)).syncLane();
      return lane?.startedAt != null ? performance.timeOrigin + lane.startedAt : null;
    }, mod);
  const djStart = await startedAt(dj, '/src/requests/dj-requests.ts');
  const lsStart = await startedAt(ls, '/src/room/listener-room.ts');
  const palStart = await startedAt(pal, '/src/room/listener-room.ts');
  const spread = Math.max(djStart, lsStart, palStart) - Math.min(djStart, lsStart, palStart);
  check('sync lane starts together on every device', djStart && lsStart && palStart && spread < 120, `spread ${spread.toFixed(0)} ms`);
  const quiet = await lsLevel(ls);
  check('broadcast fades out on listeners during the video', quiet < 0.01, `peak ${quiet.toFixed(4)}`);
  const np = await ls.evaluate(() => window.__listener.getState().nowPlaying);
  check('now playing shows the video request', np?.lane === 'sync' && np.source === 'youtube' && np.song?.title === 'Windowlicker', JSON.stringify(np && { lane: np.lane, title: np.song?.title }));
  const uncovered = await ls.evaluate(() => {
    const f = document.querySelector('.ls-sync-player iframe');
    const r = f.getBoundingClientRect();
    const pts = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.9], [0.1, 0.9], [0.9, 0.1]];
    return r.width > 200 && pts.every(([x, y]) => document.elementFromPoint(r.left + r.width * x, r.top + r.height * y) === f);
  });
  check('nothing covers the player', uncovered);
  await ls.waitForFunction(() => /^Video line/.test(document.querySelector('.ls-lyrics .shj-ly-cur')?.textContent ?? ''), null, { timeout: 6000 }).catch(() => {});
  const videoLyrics = await ls.evaluate(async () => {
    const { heardLyrics, syncLane } = await import('/src/room/listener-room.ts');
    const [x] = heardLyrics();
    const f = document.querySelector('.ls-sync-player iframe').getBoundingClientRect();
    const l = document.querySelector('.ls-lyrics .shj-ly-stack')?.getBoundingClientRect();
    const apart = !!l && (l.top >= f.bottom || l.bottom <= f.top || l.left >= f.right || l.right <= f.left);
    return { text: document.querySelector('.ls-lyrics .shj-ly-cur')?.textContent, off: x ? x.pos - syncLane().playerTime() * 1000 : null, apart };
  });
  check('video lyrics follow the player, beside it and not over it', /^Video line/.test(videoLyrics.text ?? '') && Math.abs(videoLyrics.off ?? 1e9) < 50 && videoLyrics.apart, JSON.stringify(videoLyrics));
  await ls.screenshot({ path: path.join(dir, 'listener-video.png') });
  await dj.screenshot({ path: path.join(dir, 'dj-video.png') });
  const djSpeakersMuted = await dj.evaluate(() => !!window.__shmeejay.getState().room.sync);
  check('DJ speakers switch to the video (decks in headphones)', djSpeakersMuted);
  // A late joiner starts mid-video at the room's position.
  const late = await lsCtx.newPage();
  watch(late, 'late');
  await late.goto(link);
  await late.fill('.ls-join input', 'Late');
  await late.click('.ls-listen');
  await late.waitForFunction(() => window.__listener?.getState().sync, null, { timeout: 15000 }).catch(() => {});
  await late.waitForTimeout(2500);
  const lateDrift = await late.evaluate(async () => {
    const { syncLane } = await import('/src/room/listener-room.ts');
    const { cuePosition } = await import('/src/sync/lane.ts');
    const s = window.__listener.getState();
    const t = syncLane()?.playerTime();
    return t == null ? null : t - cuePosition(s.sync, window.__listener.clock().now());
  });
  check('late joiners join the video in step', lateDrift !== null && Math.abs(lateDrift) < 0.5, `${lateDrift?.toFixed(2)} s off`);
  await late.close();
  // Back to decks: the video stops everywhere and the broadcast fades back in.
  await dj.click('.sync-head button:has-text("Back to decks")');
  await ls.waitForFunction(() => !window.__listener.getState().sync, null, { timeout: 5000 }).catch(() => {});
  let back = 0;
  for (let i = 0; i < 30 && back < 0.05; i++) {
    await ls.waitForTimeout(100);
    back = await lsLevel(ls);
  }
  check('Back to decks brings the broadcast back', back > 0.05 && (await ls.locator('.ls-sync-player iframe').count()) === 0, `peak ${back.toFixed(3)}`);
  await pal.close();

  // Tracklist: a track live for 15 s is logged for the session.
  const waitMs = 16500 - (Date.now() - onAirAt);
  if (waitMs > 0) await dj.waitForTimeout(waitMs);
  await dj.waitForTimeout(1200);
  const token = new URL(link).searchParams.get('t');
  const tracklist = await ls.evaluate(async ([id, t]) => (await fetch(`/api/sessions/${id}/tracklist?t=${t}`)).json(), [djRoom.sessionId, token]);
  check('session tracklist records the track', tracklist.plays?.some((p) => p.title === 'Room Loop' && p.source === 'deck1'), JSON.stringify(tracklist.plays));
  // The requested track went live again after the video, so give it its 15 s.
  let tl2 = {};
  for (let i = 0; i < 30; i++) {
    tl2 = await ls.evaluate(async ([id, t]) => (await fetch(`/api/sessions/${id}/tracklist?t=${t}`)).json(), [djRoom.sessionId, token]);
    if (tl2.plays?.some((p) => p.source === 'deck2')) break;
    await ls.waitForTimeout(1000);
  }
  check('tracklist credits the requester', tl2.plays?.some((p) => p.source === 'deck2' && p.requestedBy === 'Friend'), JSON.stringify(tl2.plays?.map((p) => [p.source, p.requestedBy])));

  await ls.screenshot({ path: path.join(dir, 'listener.png') });
  await dj.screenshot({ path: path.join(dir, 'dj.png') });

  // End the session: listener drops back to the lobby.
  await dj.click('.onair');
  await ls.waitForFunction(() => !window.__listener.getState().onAir, null, { timeout: 10000 }).catch(() => {});
  st = await ls.evaluate(() => window.__listener.getState());
  check('ending the session sends listeners to the lobby', !st.onAir);

  // A bad token shows "No room here".
  const bad = await lsCtx.newPage();
  await bad.goto(link.replace(/t=.*/, 't=wrong'));
  await bad.waitForSelector('text=No room here', { timeout: 10000 }).catch(() => {});
  check('wrong token shows no room', (await bad.locator('text=No room here').count()) === 1);

  // The wrong-token page's 404 and the cooldown's 429 are expected.
  const relevant = errors.filter((e) => !/status of (404|429)/.test(e));
  check('no console errors', relevant.length === 0, JSON.stringify(relevant));
} finally {
  console.log(results.join('\n'));
  console.log(`Screenshots: ${dir}`);
  await browser.close();
  await vite.close();
  upstream.close();
  cleanup();
}
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(failed ? `${failed} failed` : 'All checks passed');
process.exit(failed ? 1 : 0);
