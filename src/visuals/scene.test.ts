import { describe, expect, it } from 'vitest';
import {
  acceptScene, applyPreset, autoAdvance, beatPulse, canSetForEveryone, defaultScene, effectiveScene, evalParams,
  isFollowing, lyricsLook, overlayVisible, sanitizeScene, type GeneratorLayer, type InputValues,
} from './scene';

const quiet: InputValues = { bass: 0, mid: 0, high: 0, level: 0, onset: 0, beat: 0, bar: 0, beatPhase: 0.5, hasBeat: true };

describe('scenes', () => {
  it('builds presets with overlays and keeps overlay visibility', () => {
    const s = defaultScene('dj-1');
    expect(s.name).toBe('tunnel');
    expect(s.layers.map((l) => l.type)).toEqual(['generator', 'trackCard', 'reactions', 'lyrics']);
    const hidden = {
      ...s,
      layers: s.layers.map((l) => (l.type === 'trackCard' ? { ...l, opacity: 0 } : l.type === 'lyrics' ? { ...l, pos: 'top' as const, size: 1.4 } : l)),
    };
    const next = applyPreset(hidden, 'ring');
    expect(next.name).toBe('ring');
    expect(next.layers.find((l) => l.type === 'trackCard')!.opacity).toBe(0);
    expect(lyricsLook(next)).toEqual({ show: true, pos: 'top', size: 1.4 });
  });

  it('lyrics follow the room layer unless the listener changed them', () => {
    const s = defaultScene();
    expect(lyricsLook(s)).toEqual({ show: true, pos: 'bottom', size: 1 });
    const off = { ...s, layers: s.layers.map((l) => (l.type === 'lyrics' ? { ...l, opacity: 0 } : l)) };
    expect(lyricsLook(off).show).toBe(false);
    expect(lyricsLook(off, { lyrics: { show: true, size: 0.8 } })).toEqual({ show: true, pos: 'bottom', size: 0.8 });
    // Older scenes without a lyrics layer show lyrics.
    expect(lyricsLook({ ...s, layers: s.layers.filter((l) => l.type !== 'lyrics') }).show).toBe(true);
    // Lyrics placement alone still follows the room's visuals.
    expect(isFollowing({ lyrics: { pos: 'top' } })).toBe(true);
    const wire = sanitizeScene(JSON.parse(JSON.stringify({ ...s, layers: [...s.layers, { id: 'x', type: 'lyrics', opacity: 1, pos: 'side', size: 9 }] })))!;
    expect(wire.layers.at(-1)).toEqual({ id: 'x', type: 'lyrics', opacity: 1, pos: 'bottom', size: 2 });
  });

  it('auto mode rotates presets, or MilkDrop presets on a MilkDrop scene', () => {
    const s = defaultScene();
    expect(autoAdvance(s).name).toBe('particles');
    const md = applyPreset(s, 'milkdrop', 'a');
    const next = autoAdvance(md, ['a', 'b']);
    expect((next.layers[0] as GeneratorLayer).preset).toBe('b');
  });

  it('routes map inputs to parameters', () => {
    const layer = defaultScene().layers[0] as GeneratorLayer;
    const rest = evalParams(layer, quiet, 1);
    const loud = evalParams(layer, { ...quiet, bass: 1 }, 1);
    expect(loud.zoom).toBeGreaterThan(rest.zoom);
    expect(evalParams(layer, { ...quiet, bass: 1 }, 0).zoom).toBe(rest.zoom);
    expect(beatPulse(0)).toBe(1);
    expect(beatPulse(0.5)).toBeLessThan(0.02);
    expect(beatPulse(0.25, 4)).toBe(1);
  });

  it('sanitizes scenes from the network', () => {
    expect(sanitizeScene(null)).toBeNull();
    expect(sanitizeScene({ layers: 'x' })).toBeNull();
    const s = sanitizeScene({
      version: 3,
      palette: 'nope',
      intensity: 9,
      layers: [
        { id: 'a', type: 'generator', kind: 'tunnel', opacity: 4, blend: 'weird', params: { zoom: 99, evil: 1 }, routes: [{ input: 'bass', param: 'zoom', amount: 50 }, { input: 'x', param: 'zoom', amount: 1 }] },
        { id: 'b', type: 'generator', kind: 'hydra', code: 'alert(1)' },
        { id: '<script>', type: 'trackCard' },
        ...Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, type: 'reactions', opacity: 1 })),
      ],
    })!;
    expect(s.palette).toBe('ember');
    expect(s.intensity).toBe(1);
    expect(s.layers.length).toBeLessThanOrEqual(8);
    const a = s.layers[0] as GeneratorLayer;
    expect(a.opacity).toBe(1);
    expect(a.blend).toBe('normal');
    expect(a.params.zoom).toBe(1.5);
    expect('evil' in a.params).toBe(false);
    expect(a.routes).toEqual([{ input: 'bass', param: 'zoom', amount: 2 }]);
    expect(s.layers.some((l) => l.id === 'b' || l.id === '<script>')).toBe(false);
  });

  it('only the DJ, VJs, or (when open) listeners may change the room scene', () => {
    const room = { ...defaultScene('dj-1'), version: 5 };
    const push = { ...applyPreset(room, 'plasma'), version: 6, locked: true, open: true };
    const dj = { identity: 'dj-1', roles: ['host', 'dj'] as const };
    const vj = { identity: 'l-vj', roles: ['listener', 'vj'] as const };
    const fan = { identity: 'l-fan', roles: ['listener'] as const };
    expect(acceptScene(room, push, { ...fan, roles: [...fan.roles] })).toBeNull();
    const byVj = acceptScene(room, push, { ...vj, roles: [...vj.roles] })!;
    expect(byVj.ownerId).toBe('l-vj');
    expect(byVj.locked).toBe(false);
    expect(byVj.open).toBe(false);
    expect(acceptScene({ ...room, open: true }, push, { ...fan, roles: [...fan.roles] })).not.toBeNull();
    expect(acceptScene({ ...room, locked: true }, push, { ...vj, roles: [...vj.roles] })).toBeNull();
    expect(acceptScene({ ...room, locked: true }, push, { ...dj, roles: [...dj.roles] })!.locked).toBe(true);
    expect(canSetForEveryone({ ...room, open: true }, ['listener'])).toBe(true);
    expect(canSetForEveryone({ ...room, open: true, locked: true }, ['vj'])).toBe(false);
  });

  it('picks the same scene everywhere when two arrive with one version', () => {
    const room = { ...defaultScene('dj-1'), version: 5 };
    const a = { ...applyPreset(room, 'plasma'), version: 6 };
    const b = { ...applyPreset(room, 'ring'), version: 6 };
    const dj = { identity: 'dj-1', roles: ['dj' as const] };
    const vj = { identity: 'l-vj', roles: ['vj' as const] };
    const order1 = acceptScene(acceptScene(room, a, dj)!, b, vj) ?? acceptScene(room, a, dj)!;
    const first = acceptScene(room, b, vj)!;
    const order2 = acceptScene(first, a, dj) ?? first;
    expect(order1.name).toBe(order2.name);
    expect(acceptScene(room, { ...a, version: 4 }, dj)).toBeNull();
  });

  it('layers a listener’s own look over the room scene', () => {
    const room = { ...defaultScene('dj-1'), blackout: true };
    expect(effectiveScene(room, {})).toBe(room);
    expect(isFollowing({})).toBe(true);
    const look = { palette: 'mono' as const, hideCard: true };
    const mine = effectiveScene(room, look);
    expect(mine.palette).toBe('mono');
    expect(mine.name).toBe(room.name);
    expect(overlayVisible(mine, 'trackCard')).toBe(false);
    expect(overlayVisible(mine, 'reactions')).toBe(true);
    expect(isFollowing(look)).toBe(false);
    const own = effectiveScene(room, { scene: applyPreset(room, 'plasma') });
    expect(own.name).toBe('plasma');
    expect(own.blackout).toBe(false);
  });
});
