// The DDJ-FLX4 replica at its real proportions (482 x 272 mm), laid out in a
// fixed design space and scaled to fit. Control names follow the printed panel.
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { DeckId } from '../controls/registry';
import { Btn, ChSelect, Encoder, Fader, Knob } from './parts/controls';
import { Jog } from './parts/Jog';
import { Pad } from './parts/Pad';
import { LevelMeter } from './parts/LevelMeter';
import { useStore } from '../state/shmeejay-state';
import { tempoRangeLabel } from '../audio/beats';
import { BEAT_FX_LABELS, BEAT_VALUES, beatLabel } from '../audio/beat-fx';

export const PANEL_W = 1206;
export const PANEL_H = 680;
const DECK_W = 465;
const MIXER_X = DECK_W;
const MIXER_W = PANEL_W - 2 * DECK_W;

const at = (x: number, y: number, extra?: CSSProperties): CSSProperties => ({ position: 'absolute', left: x, top: y, ...extra });

function DeckSection({ deck }: { deck: DeckId }) {
  const x0 = deck === 1 ? 0 : MIXER_X + MIXER_W;
  const range = useStore((s) => s.decks[deck].tempoRange);
  const sync = useStore((s) => s.decks[deck].sync);
  const p = `deck${deck}` as const;
  return (
    <div className="panel-deck" style={at(x0, 0, { width: DECK_W, height: PANEL_H })}>
      <div className="deck-number">{deck}</div>
      <div className="loop-row" style={at(16, 16)}>
        <Btn id={`${p}.loopIn`} className="small" />
        <Btn id={`${p}.loopOut`} className="small" />
        <Btn id={`${p}.reloopExit`} className="small wide" />
        <Btn id={`${p}.loopCallLeft`} className="small arrow">◀</Btn>
        <Btn id={`${p}.loopCallRight`} className="small arrow">▶</Btn>
        <span className="section-caption loop-caption">LOOP · CUE/LOOP CALL</span>
      </div>
      {deck === 2 && <BeatFxSection />}
      <div style={at(22, 104)}>
        <Jog deck={deck} size={300} />
      </div>
      <Btn id={`${p}.sync`} className="small sync" style={at(352, 104)} />
      <div style={at(372, 160)}>
        <Fader id={`${p}.tempo`} length={250} orientation="vertical" topIsOne={false} center label="TEMPO" />
      </div>
      <div className={`tempo-range ${sync ? 'synced' : ''}`} style={at(352, 452)}>
        {sync ? 'SYNC' : tempoRangeLabel(range)}
      </div>
      <Btn id={`${p}.shift`} className="round shift" style={at(18, 476)} />
      <Btn id={`${p}.cue`} className="round cue" style={at(18, 540)} />
      <Btn id={`${p}.play`} className="round play" style={at(18, 604)} showShiftLabel={false} />
      <div className="pad-modes" style={at(96, 482)}>
        <Btn id={`${p}.mode.hotCue`} className="mode" />
        <Btn id={`${p}.mode.padFx1`} className="mode" />
        <Btn id={`${p}.mode.beatJump`} className="mode" />
        <Btn id={`${p}.mode.sampler`} className="mode" />
      </div>
      <div className="pads" style={at(96, 526)}>
        {Array.from({ length: 8 }, (_, i) => (
          <Pad key={i} deck={deck} i={i} />
        ))}
      </div>
    </div>
  );
}

function BeatFxSection() {
  const fx = useStore((s) => s.beatFx);
  return (
    <div className="beatfx" style={at(292, 4)}>
      <div className="beatfx-row">
        <div className="beatfx-display">
          <span>{BEAT_FX_LABELS[fx.kind]}</span>
          <span>{beatLabel(BEAT_VALUES[fx.beatIndex])}</span>
        </div>
        <Btn id="fx.onOff" className="tiny onoff" />
      </div>
      <div className="beatfx-row">
        <Btn id="fx.beatLeft" className="tiny">BEAT ◀</Btn>
        <Btn id="fx.beatRight" className="tiny">BEAT ▶</Btn>
        <Btn id="fx.select" className="tiny wide" />
      </div>
      <div className="beatfx-row">
        <ChSelect />
        <Knob id="fx.levelDepth" size={24} />
      </div>
    </div>
  );
}

function MixerSection() {
  const x = MIXER_X;
  const c1 = 46;
  const c2 = MIXER_W - 46;
  const knobRow = (y: number, name: 'trim' | 'hi' | 'mid' | 'low' | 'cfx') => (
    <>
      <Knob id={`ch1.${name}`} size={44} style={at(c1 - 32, y, { width: 64 })} />
      <Knob id={`ch2.${name}`} size={44} style={at(c2 - 32, y, { width: 64 })} />
    </>
  );
  return (
    <div className="panel-mixer" style={at(x, 0, { width: MIXER_W, height: PANEL_H })}>
      <Btn id="deck1.load" className="small load" style={at(12, 24)} />
      <Encoder id="browse" size={58} style={at(MIXER_W / 2 - 38, 4, { width: 76 })} />
      <Btn id="deck2.load" className="small load" style={at(MIXER_W - 68, 24)} />
      <div className="mixer-top-knobs" style={at(4, 92, { width: MIXER_W - 8 })}>
        <Knob id="mixer.masterLevel" size={34} label="MASTER" />
        <Btn id="mixer.masterCue" className="tiny hpcue master-cue">MASTER<br />CUE</Btn>
        <Knob id="mixer.hpLevel" size={34} label="PHONES LEVEL" />
        <Knob id="mixer.hpMix" size={34} label="PHONES MIX" bipolar />
        <Knob id="mixer.micLevel" size={34} label="MIC LEVEL" />
      </div>
      {knobRow(164, 'trim')}
      {knobRow(226, 'hi')}
      {knobRow(288, 'mid')}
      {knobRow(350, 'low')}
      {knobRow(412, 'cfx')}
      <div style={at(MIXER_W / 2 - 15, 168)}>
        <LevelMeter deck={1} height={260} />
      </div>
      <div style={at(MIXER_W / 2 + 5, 168)}>
        <LevelMeter deck={2} height={260} />
      </div>
      <Btn id="mixer.smartCfx" className="tiny smart" style={at(MIXER_W / 2 - 30, 438)} />
      <Btn id="ch1.cue" className="small hpcue" style={at(c1 - 27, 482)} />
      <Btn id="ch2.cue" className="small hpcue" style={at(c2 - 27, 482)} />
      <Btn id="mixer.smartFader" className="tiny smart" style={at(MIXER_W / 2 - 30, 488)} />
      <div style={at(c1 - 18, 520)}>
        <Fader id="ch1.fader" length={120} orientation="vertical" label="" />
      </div>
      <div style={at(c2 - 18, 520)}>
        <Fader id="ch2.fader" length={120} orientation="vertical" label="" />
      </div>
      <div style={at(MIXER_W / 2 - 75, 614)}>
        <Fader id="mixer.crossfader" length={150} orientation="horizontal" center />
      </div>
    </div>
  );
}

export function Flx4Panel() {
  const outer = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const el = outer.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setScale(Math.min(r.width / PANEL_W, r.height / PANEL_H));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="panel-outer" ref={outer}>
      <div className="panel" style={{ width: PANEL_W, height: PANEL_H, transform: `scale(${scale})` }}>
        <DeckSection deck={1} />
        <MixerSection />
        <DeckSection deck={2} />
        <div className="panel-brand">ShmeeJay · DDJ-FLX4 layout</div>
      </div>
    </div>
  );
}
