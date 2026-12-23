import { useEffect, useMemo, useRef } from 'react';
import type { DeckId } from '../controls/registry';
import { useStore, getState, update, deckTrack, deckAnalysis } from '../state/shmeejay-state';
import { getEngine, deckGrid, effectiveTempo } from '../audio/engine';
import { beatAt, formatTime } from '../audio/beats';
import { camelot, keyName, shiftKey } from '../analysis/key';
import { seek } from '../controls/deck-actions';
import { HOT_CUE_COLORS } from '../library/types';
import { onFrame } from './frame';
import { MEMORY_CUE_COLOR, renderOverview } from './waveform-draw';
import { DropTarget } from './parts/DropTarget';

function Toggle({ on, label, title, onClick }: { on: boolean; label: string; title: string; onClick: () => void }) {
  return (
    <button className={`pill ${on ? 'on' : ''}`} title={title} onClick={onClick}>
      {label}
    </button>
  );
}

function Overview({ deck }: { deck: DeckId }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current!;
    const g = c.getContext('2d')!;
    let cache: { key: string; img: HTMLCanvasElement } | null = null;
    const off = onFrame(() => {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.floor(c.clientWidth * dpr);
      const h = Math.floor(c.clientHeight * dpr);
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const s = getState();
      g.fillStyle = '#0b0c0f';
      g.fillRect(0, 0, w, h);
      const a = deckAnalysis(s, deck);
      const track = deckTrack(s, deck);
      const pos = getEngine()?.decks[deck].position();
      if (!track || !pos || s.decks[deck].status !== 'ready') return;
      const len = pos.lengthSec || a?.durationSec || 1;
      if (a) {
        const key = `${track.id}:${w}:${h}`;
        if (cache?.key !== key) cache = { key, img: renderOverview(a.waveform, w, h, a.phrases ?? [], deckGrid(s, deck)) };
        g.drawImage(cache.img, 0, 0);
        g.fillStyle = 'rgba(0,0,0,0.55)';
        g.fillRect(0, 0, (pos.sec / len) * w, h);
      }
      const loop = s.decks[deck].loop;
      if (loop.inSec !== null && loop.outSec !== null) {
        g.fillStyle = loop.active ? 'rgba(255,170,0,0.4)' : 'rgba(255,255,255,0.15)';
        g.fillRect((loop.inSec / len) * w, 0, Math.max(dpr, ((loop.outSec - loop.inSec) / len) * w), h);
      }
      track.hotCues.forEach((cue, i) => {
        if (!cue) return;
        g.fillStyle = HOT_CUE_COLORS[i];
        g.fillRect((cue.sec / len) * w, 0, 2 * dpr, h);
      });
      g.fillStyle = MEMORY_CUE_COLOR;
      for (const m of track.memoryCues ?? []) {
        const mx = (m.sec / len) * w;
        g.fillRect(mx - 2 * dpr, 0, 5 * dpr, 4 * dpr);
        if (m.endSec !== undefined) g.fillRect(mx, 0, Math.max(dpr, ((m.endSec - m.sec) / len) * w), 2 * dpr);
      }
      g.fillStyle = '#ff7a00';
      g.fillRect((s.decks[deck].cuePointSec / len) * w, 0, dpr, h);
      g.fillStyle = '#fff';
      g.fillRect((pos.sec / len) * w - dpr, 0, 2 * dpr, h);
    });
    return off;
  }, [deck]);
  return (
    <canvas
      className="overview"
      ref={canvas}
      title="Click to jump"
      onClick={(e) => {
        const pos = getEngine()?.decks[deck].position();
        if (!pos || !pos.lengthSec) return;
        const r = e.currentTarget.getBoundingClientRect();
        seek(deck, ((e.clientX - r.left) / r.width) * pos.lengthSec);
      }}
    />
  );
}

export function DeckHeader({ deck }: { deck: DeckId }) {
  const d = useStore((s) => s.decks[deck]);
  const track = useStore((s) => deckTrack(s, deck));
  const analysis = useStore((s) => s.analysis[s.decks[deck].trackId ?? '']);
  const tempo = useStore((s) => effectiveTempo(s, deck));
  const artUrl = useMemo(() => (track?.artwork ? URL.createObjectURL(track.artwork) : null), [track?.artwork]);
  useEffect(() => () => void (artUrl && URL.revokeObjectURL(artUrl)), [artUrl]);
  const timeRef = useRef<HTMLSpanElement>(null);
  const remainRef = useRef<HTMLSpanElement>(null);
  const beatRef = useRef<HTMLSpanElement>(null);

  useEffect(
    () =>
      onFrame(() => {
        const pos = getEngine()?.decks[deck].position();
        if (!pos || !timeRef.current || !remainRef.current || !beatRef.current) return;
        timeRef.current.textContent = formatTime(pos.sec);
        remainRef.current.textContent = `-${formatTime(Math.max(0, pos.lengthSec - pos.sec))}`;
        const grid = deckGrid(getState(), deck);
        if (grid && pos.lengthSec) {
          const b = Math.floor(beatAt(pos.sec, grid)) - grid.downbeat;
          const bar = Math.floor(b / 4) + 1;
          beatRef.current.textContent = `${bar}.${(((b % 4) + 4) % 4) + 1}`;
        } else beatRef.current.textContent = '';
      }),
    [deck],
  );

  const bpm = typeof analysis === 'object' && analysis.bpm > 0 ? analysis.bpm : null;
  // Key as heard: key shift, plus the pitch change of the tempo when key lock is off.
  const baseKey = typeof analysis === 'object' ? analysis.key : null;
  const heardShift = d.keyShift + (d.masterTempo ? 0 : 12 * Math.log2(tempo));
  const heardKey = baseKey ? shiftKey(baseKey, heardShift) : null;
  const keyOff = Math.abs(heardShift) >= 0.5;
  const pct = (tempo - 1) * 100;
  const status =
    d.status === 'loading' ? 'Loading…'
    : d.status === 'error' ? d.error
    : analysis === 'pending' ? 'Analyzing beat grid…'
    : analysis === 'failed' ? 'Analysis failed'
    : d.status === 'empty' ? 'Drop a track here, or turn BROWSE'
    : '';
  const set = (fn: (deck: typeof d) => void) => update((s) => fn(s.decks[deck]));

  return (
    <DropTarget deck={deck} className={`deck-header deck-${deck}`}>
      <div className="dh-top">
        <div className="dh-num">{deck}</div>
        <div className="dh-art" style={artUrl ? { backgroundImage: `url(${artUrl})` } : undefined} />
        <div className="dh-title">
          <div className="dh-name">{track?.title ?? 'No track'}</div>
          <div className="dh-artist">{track ? track.artist || '—' : status}</div>
          {track && status && <div className="dh-status">{status}</div>}
        </div>
        <div className="dh-badges">
          {d.isMaster && <span className="badge master">MASTER</span>}
          {d.sync && <span className="badge sync">SYNC</span>}
          {d.loop.active && <span className="badge loop">LOOP</span>}
          {d.keyShift !== 0 && <span className="badge key">KEY {d.keyShift > 0 ? '+' : ''}{d.keyShift}</span>}
        </div>
        <div className="dh-time">
          <span ref={timeRef} className="t-elapsed" />
          <span ref={remainRef} className="t-remain" />
          <span ref={beatRef} className="t-beat" />
        </div>
        <div className={`dh-key ${keyOff ? 'shifted' : ''}`} title={baseKey ? `Track key ${keyName(baseKey)} (${camelot(baseKey)})` : 'Key not detected yet'}>
          <div className="key-camelot">{heardKey ? camelot(heardKey) : '--'}</div>
          <div className="key-name">{heardKey ? keyName(heardKey) : ''}</div>
        </div>
        <div className="dh-bpm">
          <div className="bpm-value">{bpm ? (bpm * tempo).toFixed(1) : '--.-'}</div>
          <div className="bpm-sub">
            {pct >= 0 ? '+' : ''}
            {pct.toFixed(1)}%{bpm ? ` · ${bpm.toFixed(1)}` : ''}
          </div>
        </div>
        <div className="dh-toggles">
          <Toggle on={d.masterTempo} label="MT" title="Master tempo (key lock)" onClick={() => set((x) => void (x.masterTempo = !x.masterTempo))} />
          <Toggle on={d.quantize} label="Q" title="Quantize cues and loops to the beat grid" onClick={() => set((x) => void (x.quantize = !x.quantize))} />
          <Toggle on={d.vinyl} label="VINYL" title="Vinyl mode: touching the jog top scratches" onClick={() => set((x) => void (x.vinyl = !x.vinyl))} />
        </div>
      </div>
      <Overview deck={deck} />
    </DropTarget>
  );
}
