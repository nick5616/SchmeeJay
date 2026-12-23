// End-to-end check of Deck mode in real Chrome: generates test loops, imports
// them, and exercises transport, cues, loops, pads, sync, key lock, Beat FX,
// scratch, brake, AIFF decoding, the true-peak limiter, Talk, live inputs,
// the ffmpeg.wasm fallback decoder, and persistence.
// Run: npm run e2e   (needs Google Chrome installed)
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shmeejay-e2e-'));
const server = await createServer({ server: { port: 5199, strictPort: false }, logLevel: 'error' });
await server.listen();
const url = server.resolvedUrls.local[0];

function wav(file, bpm, seconds, first, pitch) {
  const sr = 44100, n = Math.floor(seconds * sr);
  const L = new Float32Array(n), R = new Float32Array(n);
  const beat = 60 / bpm;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let t = first, k = 0; t < seconds; t += beat, k++) {
    const s0 = Math.round(t * sr);
    for (let j = 0; j < sr * 0.25 && s0 + j < n; j++) {
      const s = j / sr, f = 50 + 120 * Math.exp(-s * 40);
      const v = 0.8 * Math.sin(2 * Math.PI * f * s) * Math.exp(-s * 12);
      L[s0 + j] += v; R[s0 + j] += v;
    }
    const h = Math.round((t + beat / 2) * sr);
    for (let j = 0; j < sr * 0.03 && h + j < n; j++) { const v = 0.2 * rnd() * Math.exp(-(j / sr) * 150); L[h + j] += v; R[h + j] += v * 0.7; }
  }
  for (let i = 0; i < n; i++) { const v = 0.15 * Math.sin(2 * Math.PI * pitch * i / sr); L[i] += v; R[i] += v; }
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(L[i] * 32767))), 44 + i * 4);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(R[i] * 32767))), 46 + i * 4);
  }
  fs.writeFileSync(path.join(dir, file), buf);
}
// AIFF version of a 100 BPM loop (16-bit stereo big-endian, 48 kHz)
function aiff(file, bpm, seconds, first) {
  const sr = 48000, n = Math.floor(seconds * sr);
  const L = new Float32Array(n);
  for (let t = first; t < seconds; t += 60 / bpm) {
    const s0 = Math.round(t * sr);
    for (let j = 0; j < sr * 0.25 && s0 + j < n; j++) { const s = j / sr; L[s0 + j] += 0.8 * Math.sin(2 * Math.PI * (50 + 120 * Math.exp(-s * 40)) * s) * Math.exp(-s * 12); }
  }
  const ssnd = 8 + n * 4, total = 12 + 26 + 8 + ssnd;
  const b = Buffer.alloc(total);
  b.write('FORM', 0); b.writeUInt32BE(total - 8, 4); b.write('AIFF', 8);
  b.write('COMM', 12); b.writeUInt32BE(18, 16); b.writeInt16BE(2, 20); b.writeUInt32BE(n, 22); b.writeInt16BE(16, 26);
  // 48000 as 80-bit extended
  const e = Math.floor(Math.log2(sr)); b.writeUInt16BE(e + 16383, 28); b.writeUInt32BE(Math.floor((sr / 2 ** e) * 2 ** 31), 30); b.writeUInt32BE(0, 34);
  b.write('SSND', 38); b.writeUInt32BE(ssnd, 42); b.writeUInt32BE(0, 46); b.writeUInt32BE(0, 50);
  for (let i = 0; i < n; i++) { const v = Math.round(Math.max(-1, Math.min(1, L[i])) * 32767); b.writeInt16BE(v, 54 + i * 4); b.writeInt16BE(v, 56 + i * 4); }
  fs.writeFileSync(path.join(dir, file), b);
}
wav('Test Artist - Loop 128.wav', 128, 60, 0.12, 220);
wav('Other Artist - Loop 124.wav', 124, 60, 0.3, 330);
aiff('Aiff Artist - Loop 100.aif', 100, 40, 0.25);
// A WMA file (the browser can't decode WMA, so it goes through ffmpeg.wasm). Needs ffmpeg on PATH.
let haveWma = false;
try {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(dir, 'Test Artist - Loop 128.wav'), '-t', '30', '-c:a', 'wmav2', '-b:a', '160k', path.join(dir, 'Wma Artist - Loop 128w.wma')]);
  haveWma = true;
} catch {
  console.log('ffmpeg not found: skipping the WMA check');
}

const results = [];
const check = (name, ok, detail = '') => { results.push(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
// Vite optimizes dependencies on first use and may reload the page, so warm it up first.
await page.goto(url);
await page.click('.sg-start').catch(() => {});
await page.waitForLoadState('networkidle');
await page.waitForTimeout(3000);
await page.goto(url);
await page.waitForSelector('.sg-start');
await page.click('.sg-start');
await page.waitForFunction(() => window.__shmeejay?.getState().ui.audioReady, null, { timeout: 20000 });

const S = () => page.evaluate(() => { const s = window.__shmeejay.getState(); return JSON.parse(JSON.stringify({ decks: s.decks, mixer: s.mixer, beatFx: s.beatFx, lib: Object.values(s.library.tracks).map(t => ({ id: t.id, title: t.title, bpm: t.bpm, hotCues: t.hotCues, mem: t.memoryCues ?? [], cue: t.cuePointSec })), analysis: Object.fromEntries(Object.entries(s.analysis).map(([k, v]) => [k, typeof v === 'object' ? { bpm: v.bpm, first: v.firstBeatSec } : v])) })); });
const pos = (d) => page.evaluate((d) => window.__shmeejay.getEngine().decks[d].position(), d);
const ev = (e) => page.evaluate((e) => window.__shmeejay.dispatch({ source: 'remote', ...e }), e);
const press = async (id) => { await ev({ id, type: 'press' }); await ev({ id, type: 'release' }); };
const wait = (ms) => page.waitForTimeout(ms);
const shiftPress = async (d, id) => { await ev({ id: `deck${d}.shift`, type: 'press' }); await press(id); await ev({ id: `deck${d}.shift`, type: 'release' }); };
const masterPeak = () => page.evaluate(() => { const a = window.__shmeejay.getEngine().master; const b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); let m = 0; for (const v of b) m = Math.max(m, Math.abs(v)); return m; });

await page.keyboard.press('Tab');
await page.waitForSelector('.library', { timeout: 5000 }).catch(() => page.click('.rb-btn:has-text("Library")'));
await page.waitForSelector('.library');
await page.setInputFiles('.library input[type=file][multiple]', [
  path.join(dir, 'Test Artist - Loop 128.wav'), path.join(dir, 'Other Artist - Loop 124.wav'), path.join(dir, 'Aiff Artist - Loop 100.aif')]);
await page.waitForFunction(() => Object.keys(window.__shmeejay.getState().library.tracks).length === 3, null, { timeout: 20000 });
let s = await S();
let s2;
const id128 = s.lib.find((t) => t.title === 'Loop 128').id;
const id124 = s.lib.find((t) => t.title === 'Loop 124').id;
const id100 = s.lib.find((t) => t.title === 'Loop 100').id;

// Load via BROWSE + LOAD: select row index of Loop 128
const order = await page.locator('.lib-table .row:not(.header) .title').allTextContents();
for (let k = 0; k < order.indexOf('Loop 128'); k++) await ev({ id: 'browse', type: 'delta', value: 1 });
await press('deck1.load');
await page.waitForFunction(() => window.__shmeejay.getState().decks[1].status === 'ready', null, { timeout: 15000 });
check('library hidden after LOAD', (await page.locator('.library').count()) === 0);
await page.waitForFunction((id) => typeof window.__shmeejay.getState().analysis[id] === 'object', id128, { timeout: 20000 });
s = await S();
check('BPM 128 detected', Math.abs(s.analysis[id128].bpm - 128) < 0.05, JSON.stringify(s.analysis[id128]));
check('first beat ~0.12s', Math.abs(s.analysis[id128].first - 0.12) < 0.015);

// CUE: move to ~10.3s, press CUE: cue snaps to beat grid
await page.evaluate(() => window.__shmeejay.getEngine().decks[1].send({ type: 'seek', frame: 10.3 * window.__shmeejay.getEngine().decks[1].sampleRate() }));
await wait(100);
await press('deck1.cue');
s = await S();
const beat = 60 / 128;
const f0 = s.analysis[id128].first; const k = Math.round((10.3 - f0) / beat);
check('CUE sets quantized cue point', Math.abs(s.decks[1].cuePointSec - (f0 + k * beat)) < 0.002, `${s.decks[1].cuePointSec}`);
// Play, then CUE returns to cue and pauses
await press('deck1.play');
await wait(1000);
let p = await pos(1);
check('playing advances', p.sec > s.decks[1].cuePointSec + 0.7 && p.playing, `${p.sec}`);
await press('deck1.cue');
await wait(150);
p = await pos(1);
s = await S();
check('CUE while playing returns and pauses', !s.decks[1].playing && Math.abs(p.sec - s.decks[1].cuePointSec) < 0.02, `${p.sec}`);
// Hold CUE at cue point previews, release returns
await ev({ id: 'deck1.cue', type: 'press' });
await wait(600);
const pv = await pos(1);
await ev({ id: 'deck1.cue', type: 'release' });
await wait(100);
p = await pos(1);
check('CUE hold previews then returns', pv.sec > s.decks[1].cuePointSec + 0.4 && Math.abs(p.sec - s.decks[1].cuePointSec) < 0.02, `${pv.sec} -> ${p.sec}`);

// Hot cue A set and recall
await press('deck1.play');
await wait(300);
await press('deck1.pad1');
s = await S();
const hcA = s.lib.find((t) => t.id === id128).hotCues[0];
check('hot cue A set', !!hcA, JSON.stringify(hcA));
await wait(1200);
await press('deck1.pad1');
await wait(60);
p = await pos(1);
check('hot cue A recall', Math.abs(p.sec - hcA.sec) < 0.1, `${p.sec} vs ${hcA.sec}`);

// Stutter: SHIFT + PLAY goes back to the cue point and keeps playing
await wait(800);
await shiftPress(1, 'deck1.play');
await wait(80);
p = await pos(1);
s = await S();
check('SHIFT+PLAY stutters from the cue point', s.decks[1].playing && p.sec - s.decks[1].cuePointSec > -0.01 && p.sec - s.decks[1].cuePointSec < 0.25, `${p.sec} vs cue ${s.decks[1].cuePointSec}`);

// Memory cue: SHIFT + CUE/LOOP CALL ▶ saves, ◀ calls it back, SHIFT + ◀ deletes it
await wait(500);
await shiftPress(1, 'deck1.loopCallRight');
s = await S();
const mem = s.lib.find((t) => t.id === id128).mem;
check('memory cue saved on the beat grid', mem.length === 1 && Math.abs(((mem[0].sec - f0) / beat) - Math.round((mem[0].sec - f0) / beat)) < 0.01, JSON.stringify(mem));
await wait(1200);
await press('deck1.loopCallLeft');
await wait(60);
p = await pos(1);
check('CUE/LOOP CALL ◀ calls the memory cue', Math.abs(p.sec - mem[0].sec) < 0.12, `${p.sec} vs ${mem[0].sec}`);
await shiftPress(1, 'deck1.loopCallLeft');
s = await S();
check('SHIFT + ◀ deletes the memory cue', s.lib.find((t) => t.id === id128).mem.length === 0);

// Beat tap: SHIFT + channel CUE on the beat sets the BPM (the analysis is put back afterwards)
const savedAnalysis = await page.evaluate((id) => JSON.stringify(window.__shmeejay.getState().analysis[id]), id128);
const cueBefore = s.mixer.ch[1].cue;
await page.evaluate(async () => {
  const d = (e) => window.__shmeejay.dispatch({ source: 'remote', ...e });
  d({ id: 'deck1.shift', type: 'press' });
  const t0 = performance.now();
  for (let i = 0; i < 8; i++) {
    while (performance.now() < t0 + i * (60000 / 128)) await new Promise((r) => setTimeout(r, 1));
    d({ id: 'ch1.cue', type: 'press' });
    d({ id: 'ch1.cue', type: 'release' });
  }
  d({ id: 'deck1.shift', type: 'release' });
});
s = await S();
check('SHIFT+CUE taps set 128 BPM', Math.abs(s.analysis[id128].bpm - 128) < 1 && s.mixer.ch[1].cue === cueBefore, `${s.analysis[id128].bpm}`);
await page.evaluate(async ([id, a]) => {
  const st = await import('/src/state/shmeejay-state.ts');
  st.update((s) => { s.analysis[id] = JSON.parse(a); s.library.tracks[id].bpm = JSON.parse(a).bpm; });
}, [id128, savedAnalysis]);

// Instant doubles: LOAD twice on deck 2 puts deck 1's track there, in step
await ev({ id: 'deck2.load', type: 'press' });
await ev({ id: 'deck2.load', type: 'release' });
await wait(100);
await press('deck2.load');
await page.waitForFunction(() => { const s = window.__shmeejay.getState(); return s.decks[2].status === 'ready' && s.decks[2].playing; }, null, { timeout: 15000 }).catch(() => {});
await wait(500);
s = await S();
const [dp1, dp2] = await page.evaluate(() => [1, 2].map((d) => window.__shmeejay.getEngine().decks[d].position()));
check('instant doubles: same track, same place, playing', s.decks[2].trackId === id128 && s.decks[2].playing && Math.abs(dp1.sec - dp2.sec) < 0.003 && Math.abs(dp1.speed - dp2.speed) < 1e-6, `${s.decks[2].trackId === id128} ${s.decks[2].playing} ${(dp1.sec - dp2.sec) * 1000} ms`);
await press('deck2.play');

// MASTER CUE
await press('mixer.masterCue');
s = await S();
check('MASTER CUE on', s.mixer.masterCue === true);
await press('mixer.masterCue');

// Loop IN / OUT
await press('deck1.loopIn');
await wait(1000);
await press('deck1.loopOut');
s = await S();
check('loop active', s.decks[1].loop.active, JSON.stringify(s.decks[1].loop));
await shiftPress(1, 'deck1.loopCallRight');
s2 = await S();
const memLoop = s2.lib.find((t) => t.id === id128).mem;
check('SHIFT + ▶ while looping saves a memory loop', memLoop.length === 1 && Math.abs(memLoop[0].sec - s.decks[1].loop.inSec) < 1e-6 && Math.abs(memLoop[0].endSec - s.decks[1].loop.outSec) < 1e-6, JSON.stringify(memLoop));
await wait(2500);
p = await pos(1);
check('position stays in loop', p.sec >= s.decks[1].loop.inSec - 0.02 && p.sec <= s.decks[1].loop.outSec + 0.02, `${p.sec} in [${s.decks[1].loop.inSec}, ${s.decks[1].loop.outSec}]`);
await press('deck1.loopCallLeft');
s2 = await S();
check('1/2X halves loop', Math.abs((s2.decks[1].loop.outSec - s2.decks[1].loop.inSec) * 2 - (s.decks[1].loop.outSec - s.decks[1].loop.inSec)) < 0.001);
await press('deck1.reloopExit');
s = await S();
check('RELOOP/EXIT exits', !s.decks[1].loop.active);

// Beat jump
await press('deck1.mode.beatJump');
p = await pos(1);
await press('deck1.pad4'); // +2 beats
const p2 = await pos(1);
check('beat jump +2 beats', Math.abs(p2.sec - p.sec - 2 * beat) < 0.06, `${p2.sec - p.sec}`);
// Beat loop (shift + BEAT JUMP)
await ev({ id: 'deck1.shift', type: 'press' });
await press('deck1.mode.beatJump');
await ev({ id: 'deck1.shift', type: 'release' });
s = await S();
check('SHIFT+BEAT JUMP = beat loop mode', s.decks[1].padMode === 'beatLoop');
await press('deck1.pad3'); // 1 beat
s = await S();
check('1-beat loop', s.decks[1].loop.active && Math.abs(s.decks[1].loop.outSec - s.decks[1].loop.inSec - beat) < 0.001);
await press('deck1.pad3');
s = await S();
check('beat loop pad toggles off', !s.decks[1].loop.active);

// Load deck 2 (124) and sync
await page.evaluate(async (id) => { const m = await import('/src/controls/deck-actions.ts'); await m.loadTrack(2, id); }, id124);
await page.waitForFunction((id) => typeof window.__shmeejay.getState().analysis[id] === 'object', id124, { timeout: 20000 });
await press('deck2.play');
await wait(300);
await press('deck2.sync');
await wait(400);
s = await S();
const [p1, pp2] = await page.evaluate(() => [1, 2].map((d) => window.__shmeejay.getEngine().decks[d].position()));
const ph = (sec, bpm, first) => { const b = (sec - first) * bpm / 60; return b - Math.floor(b); };
const phaseDiff = Math.abs(ph(p1.sec, 128, s.analysis[id128].first) - ph(pp2.sec, 124, s.analysis[id124].first));
check('sync tempo', s.decks[2].sync && Math.abs(124 * s.decks[2].syncTempo - 128) < 0.01, `${s.decks[2].syncTempo}`);
check('sync phase', Math.min(phaseDiff, 1 - phaseDiff) < 0.05, `${phaseDiff}`);
check('speed matches', Math.abs(pp2.speed - 128 / 124) < 0.01, `${pp2.speed}`);

// Tempo slider on deck 1 → deck 2 follows
await ev({ id: 'deck1.tempo', type: 'value', value: 0.75 }); // +5%
await wait(200);
s = await S();
check('tempo +5%', Math.abs((await pos(1)).speed - 1.05) < 0.01);
check('synced deck follows leader', Math.abs(124 * s.decks[2].syncTempo - 128 * 1.05) < 0.05, `${124 * s.decks[2].syncTempo}`);

// Master tempo (SoundTouch path) keeps running
await page.click('.deck-1 .pill:has-text("MT")');
await wait(1500);
p = await pos(1);
const pa = p.sec;
await wait(1000);
p = await pos(1);
check('key lock playback advances ~1.05 s/s', Math.abs(p.sec - pa - 1.05) < 0.15, `${p.sec - pa}`);
// Key shift mode
await ev({ id: 'deck1.shift', type: 'press' });
await press('deck1.mode.sampler');
await ev({ id: 'deck1.shift', type: 'release' });
await press('deck1.pad2');
s = await S();
check('key shift +1', s.decks[1].keyShift === 1 && s.decks[1].padMode === 'keyShift');
await press('deck1.pad1');

// Beat FX
await press('fx.onOff');
await ev({ id: 'fx.chSelect', type: 'value', value: 0 });
await press('fx.select');
await wait(500);
s = await S();
check('beat fx on ch1 delay', s.beatFx.on && s.beatFx.channel === '1' && s.beatFx.kind === 'delay');
await ev({ id: 'fx.chSelect', type: 'value', value: 1 });
for (let i = 0; i < 4; i++) { await press('fx.select'); await wait(150); }
await press('fx.onOff');

// Vinyl brake Beat FX on the master: the sound slows to silence, and comes back at OFF
while ((await S()).beatFx.kind !== 'vinylBrake') await press('fx.select');
await press('fx.onOff');
await wait(900);
const braked = await masterPeak();
await press('fx.onOff');
await wait(300);
const unbraked = await masterPeak();
check('VINYL BRAKE Beat FX stops the sound, OFF brings it back', braked < 0.005 && unbraked > 0.05, `${braked.toFixed(4)} -> ${unbraked.toFixed(3)}`);
// Roll (SHIFT + FX SELECT goes back one): repeats while on
await shiftPress(1, 'fx.select');
s = await S();
await press('fx.onOff');
await wait(700);
const rolling = await masterPeak();
await press('fx.onOff');
check('ROLL Beat FX plays', s.beatFx.kind === 'roll' && rolling > 0.05, `${s.beatFx.kind} ${rolling.toFixed(3)}`);

// Sampler
await press('deck2.mode.sampler');
await press('deck2.pad5');
await wait(200);

// Scratch: touch, turn 0.5 rev forward over 300 ms
await page.click('.deck-1 .pill:has-text("MT")');
p = await pos(1);
await ev({ id: 'deck1.jog', type: 'touch' });
for (let i = 0; i < 10; i++) { await ev({ id: 'deck1.jog', type: 'delta', value: 0.05, zone: 'top' }); await wait(30); }
await wait(300);
const ps = await pos(1);
await ev({ id: 'deck1.jog', type: 'untouch' });
check('scratch moves with platter (~0.9 s)', Math.abs(ps.sec - p.sec - 0.9) < 0.25, `${ps.sec - p.sec}`);

// Brake via PAD FX1 pad 8
await press('deck1.mode.padFx1');
await press('deck1.pad8');
await wait(1200);
s = await S();
check('brake stops the deck', !s.decks[1].playing && !(await pos(1)).moving);

// AIFF on deck 2
await press('deck2.play');
await page.evaluate(async (id) => { const m = await import('/src/controls/deck-actions.ts'); await m.loadTrack(2, id); }, id100);
await page.waitForFunction((id) => typeof window.__shmeejay.getState().analysis[id] === 'object', id100, { timeout: 20000 });
s = await S();
check('AIFF decoded and analyzed at 100 BPM', s.decks[2].status === 'ready' && Math.abs(s.analysis[id100].bpm - 100) < 0.05, JSON.stringify(s.analysis[id100]));

// Analysis extras: phrases and key
check('analysis has phrases and key', await page.evaluate((id) => { const a = window.__shmeejay.getState().analysis[id]; return Array.isArray(a.phrases) && a.phrases.length >= 1 && 'key' in a; }, id128));

// True-peak limiter: drive deck 1 into it
await ev({ id: 'ch1.trim', type: 'value', value: 1 });
await ev({ id: 'ch1.fader', type: 'value', value: 1 });
await ev({ id: 'mixer.masterLevel', type: 'value', value: 1 });
await ev({ id: 'mixer.crossfader', type: 'value', value: 0.5 });
await press('deck1.play');
await wait(1500);
const meters = [];
for (let i = 0; i < 8; i++) { meters.push(await page.evaluate(() => window.__shmeejay.getState().ui.meter)); await wait(120); }
const maxTp = Math.max(...meters.map((m) => m.peakDb));
const maxGr = Math.max(...meters.map((m) => m.reductionDb));
check('limiter holds true peak at -1 dBTP', maxTp <= -0.95 && maxTp > -6, `max ${maxTp.toFixed(2)} dBTP`);
check('limiter is reducing gain', maxGr > 1, `${maxGr.toFixed(1)} dB`);
await ev({ id: 'ch1.trim', type: 'value', value: 0.5 });
await ev({ id: 'mixer.masterLevel', type: 'value', value: 0.75 });

// Talk ducks the music and opens the mic
await press('room.talk');
await wait(500);
let duck = await page.evaluate(() => window.__shmeejay.getEngine().duck.gain.value);
s = await S();
check('Talk ducks music by 14 dB', s.mixer.talk && Math.abs(20 * Math.log10(duck) + 14) < 0.5, `${(20 * Math.log10(duck)).toFixed(1)} dB`);
await press('room.talk');
await wait(500);
duck = await page.evaluate(() => window.__shmeejay.getEngine().duck.gain.value);
check('Talk off restores music', duck > 0.97, `${duck}`);

// Live input from an input device (Chrome's fake device beeps)
await page.evaluate(async () => {
  const m = await import('/src/audio/live-input.ts');
  const devs = await m.listInputDevices();
  await m.openLiveDevice(1, devs[0]?.deviceId ?? 'default');
});
let liveLevel = 0;
for (let i = 0; i < 20 && liveLevel < 0.001; i++) {
  await wait(100);
  liveLevel = await page.evaluate(() => { const a = window.__shmeejay.getEngine().live[1].meter; const b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); return Math.max(...b.map(Math.abs)); });
}
s = await S();
check('live input 1 is on with signal', s.mixer.live[1].status === 'on' && liveLevel > 0.001, `${s.mixer.live[1].status} ${liveLevel}`);
await ev({ id: 'live1.assign', type: 'value', value: 0 });
s = await S();
check('live input assign to A', s.mixer.live[1].assign === 'A');

await page.screenshot({ path: path.join(dir, 'deck-mode.png') });
await page.evaluate(async () => (await import('/src/audio/live-input.ts')).clearLive(1));

// WMA through the ffmpeg.wasm fallback
if (haveWma) {
  await press('deck2.play');
  s = await S();
  if (s.decks[2].playing) await press('deck2.play');
  if ((await page.locator('.library').count()) === 0) await page.keyboard.press('Tab');
  await page.waitForSelector('.library');
  await page.setInputFiles('.library input[type=file][multiple]', [path.join(dir, 'Wma Artist - Loop 128w.wma')]);
  await page.waitForFunction(() => Object.values(window.__shmeejay.getState().library.tracks).some((t) => t.title === 'Loop 128w'), null, { timeout: 20000 });
  const idWma = await page.evaluate(() => Object.values(window.__shmeejay.getState().library.tracks).find((t) => t.title === 'Loop 128w').id);
  await page.evaluate(async (id) => { const m = await import('/src/controls/deck-actions.ts'); await m.loadTrack(2, id); }, idWma);
  await page.waitForFunction((id) => typeof window.__shmeejay.getState().analysis[id] === 'object', idWma, { timeout: 90000 }).catch(() => {});
  s = await S();
  check('WMA decoded by ffmpeg.wasm at 128 BPM', s.decks[2].status === 'ready' && Math.abs((s.analysis[idWma]?.bpm ?? 0) - 128) < 0.05, JSON.stringify([s.decks[2].status, s.decks[2].error, s.analysis[idWma]]));
  await page.keyboard.press('Escape');
}

// Reload: library + hot cues persist
await page.reload();
const libCount = haveWma ? 4 : 3;
await page.waitForFunction((n) => Object.keys(window.__shmeejay?.getState().library.tracks ?? {}).length === n, libCount, { timeout: 15000 });
s = await S();
check('library persists across reload', s.lib.length === libCount);
check('hot cue persists', !!s.lib.find((t) => t.id === id128).hotCues[0]);
check('memory loop persists', s.lib.find((t) => t.id === id128).mem.length === 1);
check('no console errors', errors.length === 0, JSON.stringify(errors));
console.log(results.join('\n'));
console.log(`Screenshot: ${path.join(dir, 'deck-mode.png')}`);
await browser.close();
await server.close();
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(failed ? `${failed} failed` : 'All checks passed');
process.exit(failed ? 1 : 0);
