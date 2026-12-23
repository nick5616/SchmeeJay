// The scene model: an ordered stack of layers, each with a blend mode,
// opacity, and reactivity routes that map an input (bass, beat, ...) to a
// parameter. Scenes travel as JSON over the data channel, so everything here
// is plain data plus pure functions.
import type { Role } from '../room/protocol';

export type Blend = 'normal' | 'add' | 'screen' | 'multiply';
export const BLENDS: Blend[] = ['normal', 'add', 'screen', 'multiply'];

export type GeneratorKind = 'tunnel' | 'particles' | 'kaleidoscope' | 'ring' | 'plasma' | 'milkdrop';

/** Inputs a route can read. All 0..1. */
export type InputName = 'bass' | 'mid' | 'high' | 'level' | 'onset' | 'beat' | 'bar';
export const INPUTS: InputName[] = ['bass', 'mid', 'high', 'level', 'onset', 'beat', 'bar'];

export interface Route {
  input: InputName;
  param: string;
  amount: number;
  /** For beat: pulses per beat (2 = eighths, 4 = sixteenths). */
  rate?: number;
}

export interface GeneratorLayer {
  id: string;
  type: 'generator';
  kind: GeneratorKind;
  blend: Blend;
  opacity: number;
  params: Record<string, number>;
  routes: Route[];
  /** MilkDrop preset name (milkdrop layers only). */
  preset?: string;
}

export type LyricPos = 'top' | 'middle' | 'bottom';
export const LYRIC_POSITIONS: LyricPos[] = ['top', 'middle', 'bottom'];

export interface OverlayLayer {
  id: string;
  type: 'trackCard' | 'reactions' | 'lyrics';
  opacity: number;
  /** Lyrics only: where they sit and how big (1 = normal). */
  pos?: LyricPos;
  size?: number;
}

export type OverlayType = OverlayLayer['type'];

export type Layer = GeneratorLayer | OverlayLayer;

export type PaletteName = 'ember' | 'ocean' | 'acid' | 'sunset' | 'neon' | 'mono';

export interface VisualScene {
  version: number;
  /** Participant identity that set this scene. */
  ownerId: string;
  /** Only the DJ may change a locked scene. */
  locked: boolean;
  /** Listeners may set the scene for everyone (the room setting, mirrored by the DJ). */
  open: boolean;
  /** Preset the scene was built from. */
  name: string;
  /** Change presets on phrase boundaries and track changes. */
  auto: boolean;
  /** How strongly layers react, 0..1. */
  intensity: number;
  palette: PaletteName;
  blackout: boolean;
  layers: Layer[];
}

/** Each palette: background, then three colors the generators sweep through. */
export const PALETTES: Record<PaletteName, { label: string; colors: [string, string, string, string] }> = {
  ember: { label: 'Ember', colors: ['#060203', '#ff3b30', '#ff9a1f', '#ffe3a1'] },
  ocean: { label: 'Ocean', colors: ['#01040a', '#1f6fff', '#00d0c8', '#c8f4ff'] },
  acid: { label: 'Acid', colors: ['#020502', '#8cff00', '#00ffa2', '#f6ff6b'] },
  sunset: { label: 'Sunset', colors: ['#07020a', '#ff2f8b', '#ff8c42', '#7b3cff'] },
  neon: { label: 'Neon', colors: ['#03010a', '#ff00e1', '#00e5ff', '#fff700'] },
  mono: { label: 'Mono', colors: ['#000000', '#5c5c5c', '#b4b4b4', '#ffffff'] },
};
export const PALETTE_NAMES = Object.keys(PALETTES) as PaletteName[];

/** Parameters each generator understands, with their resting values (0..1). */
export const GENERATOR_PARAMS: Record<GeneratorKind, Record<string, number>> = {
  tunnel: { speed: 0.35, twist: 0.3, zoom: 0.5, glow: 0.5, hue: 0, brightness: 0.8 },
  particles: { speed: 0.3, size: 0.4, density: 0.5, glow: 0.5, hue: 0, brightness: 0.8 },
  kaleidoscope: { speed: 0.25, segments: 0.5, zoom: 0.5, warp: 0.3, hue: 0, brightness: 0.8 },
  ring: { radius: 0.45, thickness: 0.35, spin: 0.2, glow: 0.5, hue: 0, brightness: 0.85 },
  plasma: { speed: 0.25, scale: 0.5, warp: 0.4, contrast: 0.5, hue: 0, brightness: 0.7 },
  milkdrop: { brightness: 0.9 },
};

export const GENERATOR_LABELS: Record<GeneratorKind, string> = {
  tunnel: 'Tunnel',
  particles: 'Particles',
  kaleidoscope: 'Kaleidoscope',
  ring: 'Waveform ring',
  plasma: 'Plasma',
  milkdrop: 'MilkDrop',
};

function gen(id: string, kind: GeneratorKind, routes: Route[], extra: Partial<GeneratorLayer> = {}): GeneratorLayer {
  return { id, type: 'generator', kind, blend: 'normal', opacity: 1, params: { ...GENERATOR_PARAMS[kind] }, routes, ...extra };
}

const overlays: OverlayLayer[] = [
  { id: 'card', type: 'trackCard', opacity: 1 },
  { id: 'reactions', type: 'reactions', opacity: 1 },
  { id: 'lyrics', type: 'lyrics', opacity: 1, pos: 'bottom', size: 1 },
];

export interface Preset {
  name: string;
  label: string;
  palette: PaletteName;
  layers: () => Layer[];
}

/** Built-in scenes. The first eight are the DJ's quick buttons. */
export const PRESETS: Preset[] = [
  {
    name: 'tunnel',
    label: 'Tunnel',
    palette: 'ember',
    layers: () => [
      gen('main', 'tunnel', [
        { input: 'bass', param: 'zoom', amount: 0.35 },
        { input: 'beat', param: 'brightness', amount: 0.25 },
        { input: 'high', param: 'glow', amount: 0.4 },
      ]),
    ],
  },
  {
    name: 'particles',
    label: 'Particles',
    palette: 'ocean',
    layers: () => [
      gen('bg', 'plasma', [{ input: 'mid', param: 'warp', amount: 0.3 }], { opacity: 0.35 }),
      gen('main', 'particles', [
        { input: 'high', param: 'glow', amount: 0.6 },
        { input: 'bass', param: 'size', amount: 0.4 },
        { input: 'onset', param: 'speed', amount: 0.4 },
      ], { blend: 'add' }),
    ],
  },
  {
    name: 'kaleidoscope',
    label: 'Kaleidoscope',
    palette: 'neon',
    layers: () => [
      gen('main', 'kaleidoscope', [
        { input: 'bass', param: 'zoom', amount: 0.3 },
        { input: 'mid', param: 'warp', amount: 0.4 },
        { input: 'bar', param: 'brightness', amount: 0.2 },
      ]),
    ],
  },
  {
    name: 'ring',
    label: 'Waveform ring',
    palette: 'sunset',
    layers: () => [
      gen('bg', 'plasma', [{ input: 'bass', param: 'brightness', amount: 0.15 }], { opacity: 0.4, params: { ...GENERATOR_PARAMS.plasma, brightness: 0.35 } }),
      gen('main', 'ring', [
        { input: 'bass', param: 'radius', amount: 0.25 },
        { input: 'high', param: 'glow', amount: 0.5 },
        { input: 'beat', param: 'thickness', amount: 0.3 },
      ], { blend: 'add' }),
    ],
  },
  {
    name: 'plasma',
    label: 'Plasma',
    palette: 'acid',
    layers: () => [
      gen('main', 'plasma', [
        { input: 'bass', param: 'warp', amount: 0.4 },
        { input: 'level', param: 'brightness', amount: 0.2 },
        { input: 'beat', param: 'contrast', amount: 0.3 },
      ]),
    ],
  },
  {
    name: 'tunnel-ring',
    label: 'Tunnel + ring',
    palette: 'neon',
    layers: () => [
      gen('bg', 'tunnel', [{ input: 'bass', param: 'zoom', amount: 0.3 }], { opacity: 0.8 }),
      gen('main', 'ring', [
        { input: 'bass', param: 'radius', amount: 0.25 },
        { input: 'high', param: 'glow', amount: 0.5 },
      ], { blend: 'screen' }),
    ],
  },
  {
    name: 'milkdrop',
    label: 'MilkDrop',
    palette: 'ember',
    layers: () => [gen('main', 'milkdrop', [], { preset: '' })],
  },
  {
    name: 'strobe',
    label: 'Beat strobe',
    palette: 'mono',
    layers: () => [
      gen('main', 'plasma', [{ input: 'beat', param: 'brightness', amount: 1.2, rate: 4 }], {
        params: { ...GENERATOR_PARAMS.plasma, brightness: 0.1, contrast: 0.2 },
      }),
    ],
  },
];

/** Presets Auto mode rotates through. */
export const AUTO_ROTATION = ['tunnel', 'particles', 'kaleidoscope', 'ring', 'plasma', 'tunnel-ring'];

export function presetByName(name: string): Preset | undefined {
  return PRESETS.find((p) => p.name === name);
}

export function defaultScene(ownerId = ''): VisualScene {
  return applyPreset(
    { version: 0, ownerId, locked: false, open: false, name: '', auto: true, intensity: 0.7, palette: 'ember', blackout: false, layers: [] },
    'tunnel',
  );
}

/** The scene with a preset's layers and palette (keeps the other settings). */
export function applyPreset(scene: VisualScene, name: string, milkdropPreset?: string): VisualScene {
  const p = presetByName(name) ?? PRESETS[0];
  const layers = [...p.layers(), ...overlays.map((o) => ({ ...o }))];
  // Overlays carry over (visibility, and where the lyrics sit).
  const out = layers.map((l) => {
    if (l.type === 'generator') return l.kind === 'milkdrop' ? { ...l, preset: milkdropPreset ?? l.preset } : l;
    const old = scene.layers.find((x): x is OverlayLayer => x.type === l.type);
    return old ? { ...l, ...old } : l;
  });
  return { ...scene, name: p.name, palette: p.palette, layers: out };
}

/** The next preset for Auto mode, or the next MilkDrop preset when on MilkDrop. */
export function autoAdvance(scene: VisualScene, milkdropPresets: string[] = []): VisualScene {
  const md = scene.layers.find((l): l is GeneratorLayer => l.type === 'generator' && l.kind === 'milkdrop');
  if (md && milkdropPresets.length) {
    const i = milkdropPresets.indexOf(md.preset ?? '');
    const next = milkdropPresets[(i + 1) % milkdropPresets.length];
    return { ...scene, layers: scene.layers.map((l) => (l === md ? { ...md, preset: next } : l)) };
  }
  const i = AUTO_ROTATION.indexOf(scene.name);
  const name = AUTO_ROTATION[(i + 1) % AUTO_ROTATION.length];
  return { ...applyPreset(scene, name), palette: scene.palette === presetByName(scene.name)?.palette ? presetByName(name)!.palette : scene.palette };
}

// ---- Reactivity ----

export type InputValues = Record<InputName, number> & { beatPhase: number; hasBeat: boolean };

/** Beat pulse: 1 on the beat, decaying before the next. `rate` subdivides the beat. */
export function beatPulse(beatPhase: number, rate = 1): number {
  const p = (beatPhase * rate) % 1;
  return (1 - p) ** 6;
}

/** A layer's parameter values after its routes, at the scene's intensity. */
export function evalParams(layer: GeneratorLayer, inputs: InputValues, intensity: number): Record<string, number> {
  const out: Record<string, number> = { ...GENERATOR_PARAMS[layer.kind], ...layer.params };
  for (const r of layer.routes) {
    if (!(r.param in out)) continue;
    // Without a tempo (live inputs), beat routes follow onsets instead.
    const v = r.input === 'beat' ? (inputs.hasBeat ? beatPulse(inputs.beatPhase, r.rate ?? 1) : inputs.onset) : inputs[r.input];
    out[r.param] += r.amount * v * intensity * 1.4;
  }
  return out;
}

// ---- Who may change the room scene ----

function clamp(x: unknown, lo: number, hi: number, d: number): number {
  const n = typeof x === 'number' && Number.isFinite(x) ? x : d;
  return Math.min(hi, Math.max(lo, n));
}

const KINDS = Object.keys(GENERATOR_PARAMS) as GeneratorKind[];
const ID = /^[\w-]{1,24}$/;

/** A scene from the network, checked field by field; null if it isn't one. */
export function sanitizeScene(x: unknown): VisualScene | null {
  if (!x || typeof x !== 'object') return null;
  const s = x as Partial<VisualScene>;
  if (!Array.isArray(s.layers)) return null;
  const layers: Layer[] = [];
  for (const raw of s.layers.slice(0, 8)) {
    const l = raw as { id?: unknown; type?: unknown; kind?: unknown; opacity?: unknown; blend?: unknown; params?: Record<string, unknown>; routes?: unknown; preset?: unknown };
    if (!l || typeof l !== 'object' || typeof l.id !== 'string' || !ID.test(l.id)) continue;
    const opacity = clamp(l.opacity, 0, 1, 1);
    if (l.type === 'trackCard' || l.type === 'reactions') {
      layers.push({ id: l.id, type: l.type, opacity });
      continue;
    }
    if (l.type === 'lyrics') {
      const x = raw as { pos?: unknown; size?: unknown };
      layers.push({ id: l.id, type: 'lyrics', opacity, pos: LYRIC_POSITIONS.includes(x.pos as LyricPos) ? (x.pos as LyricPos) : 'bottom', size: clamp(x.size, 0.5, 2, 1) });
      continue;
    }
    if (l.type !== 'generator' || !KINDS.includes(l.kind as GeneratorKind)) continue;
    const kind = l.kind as GeneratorKind;
    const params: Record<string, number> = { ...GENERATOR_PARAMS[kind] };
    for (const k of Object.keys(params)) params[k] = clamp(l.params?.[k], 0, 1.5, params[k]);
    const routes: Route[] = [];
    for (const r of (Array.isArray(l.routes) ? l.routes.slice(0, 12) : []) as Partial<Route>[]) {
      if (!r || !INPUTS.includes(r.input as InputName) || typeof r.param !== 'string' || !(r.param in params)) continue;
      const route: Route = { input: r.input as InputName, param: r.param, amount: clamp(r.amount, -2, 2, 0) };
      if (r.rate !== undefined) route.rate = [1, 2, 4].includes(r.rate) ? r.rate : 1;
      routes.push(route);
    }
    const layer: GeneratorLayer = {
      id: l.id,
      type: 'generator',
      kind,
      blend: BLENDS.includes(l.blend as Blend) ? (l.blend as Blend) : 'normal',
      opacity,
      params,
      routes,
    };
    if (kind === 'milkdrop') layer.preset = typeof l.preset === 'string' ? l.preset.slice(0, 200) : '';
    layers.push(layer);
  }
  return {
    version: Math.floor(clamp(s.version, 0, Number.MAX_SAFE_INTEGER, 0)),
    ownerId: typeof s.ownerId === 'string' ? s.ownerId.slice(0, 40) : '',
    locked: s.locked === true,
    open: s.open === true,
    name: typeof s.name === 'string' ? s.name.slice(0, 40) : '',
    auto: s.auto === true,
    intensity: clamp(s.intensity, 0, 1, 0.7),
    palette: PALETTE_NAMES.includes(s.palette as PaletteName) ? (s.palette as PaletteName) : 'ember',
    blackout: s.blackout === true,
    layers,
  };
}

/** Whether `incoming` (already sanitized) replaces `current`: newer, and its sender may set it. */
export function acceptScene(current: VisualScene, incoming: VisualScene, sender: { identity: string; roles: Role[] }): VisualScene | null {
  const dj = sender.roles.includes('dj');
  if (!dj) {
    if (current.locked) return null;
    if (!sender.roles.includes('vj') && !current.open) return null;
  }
  const next: VisualScene = { ...incoming, ownerId: sender.identity };
  if (!dj) {
    // Only the DJ sets the lock and who may change the scene.
    next.locked = current.locked;
    next.open = current.open;
  }
  if (next.version < current.version) return null;
  // Same version from two people at once: everyone picks the same one.
  if (next.version === current.version && next.ownerId <= current.ownerId) return null;
  return next;
}

/** May this participant push a scene to everyone right now? */
export function canSetForEveryone(room: VisualScene, roles: Role[]): boolean {
  if (roles.includes('dj')) return true;
  if (room.locked) return false;
  return roles.includes('vj') || room.open;
}

// ---- A listener's own look ----

/** What a listener changed for themselves only. Saved per room on their device. */
export interface Look {
  /** A whole scene of their own instead of the room's. */
  scene?: VisualScene;
  palette?: PaletteName;
  intensity?: number;
  hideCard?: boolean;
  hideReactions?: boolean;
  /** Lyrics shown or hidden, moved, or resized for this listener only. Kept by Follow room. */
  lyrics?: { show?: boolean; pos?: LyricPos; size?: number };
}

/** Whether this look changes the visuals (lyrics placement is a reading preference). */
export function isFollowing(look: Look): boolean {
  return !look.scene && !look.palette && look.intensity === undefined && !look.hideCard && !look.hideReactions;
}

/** The scene a listener sees: the room's, with their own changes on top. */
export function effectiveScene(room: VisualScene, look: Look): VisualScene {
  // Blackout belongs to the room scene; a listener's own scene never blacks out.
  let s = look.scene ? { ...look.scene, blackout: false } : room;
  if (look.palette) s = { ...s, palette: look.palette };
  if (look.intensity !== undefined) s = { ...s, intensity: look.intensity };
  if (look.hideCard || look.hideReactions) {
    s = {
      ...s,
      layers: s.layers.map((l) =>
        (l.type === 'trackCard' && look.hideCard) || (l.type === 'reactions' && look.hideReactions) ? { ...l, opacity: 0 } : l,
      ),
    };
  }
  return s;
}

export function overlayVisible(scene: VisualScene, type: OverlayType): boolean {
  const l = scene.layers.find((x) => x.type === type);
  // Scenes saved before lyrics were a layer show them.
  if (!l) return type === 'lyrics';
  return l.opacity > 0;
}

/** Scenes saved before lyrics were a layer get one. */
export function withLyricsLayer(layers: Layer[]): Layer[] {
  if (layers.some((l) => l.type === 'lyrics')) return layers;
  return [...layers, { ...overlays.find((o) => o.type === 'lyrics')! }];
}

export interface LyricsLook {
  show: boolean;
  pos: LyricPos;
  size: number;
}

/** How lyrics show: the room scene's lyrics layer, with this viewer's own changes. */
export function lyricsLook(room: VisualScene, look: Look = {}): LyricsLook {
  const l = room.layers.find((x): x is OverlayLayer => x.type === 'lyrics');
  return {
    show: look.lyrics?.show ?? overlayVisible(room, 'lyrics'),
    pos: look.lyrics?.pos ?? l?.pos ?? 'bottom',
    size: look.lyrics?.size ?? l?.size ?? 1,
  };
}
