import { describe, expect, it } from 'vitest';
import { pickRefs, refPosition, sanitizeRefs, shownLyrics } from './pick';
import type { LyricDoc } from './lrc';

const ref = (id: string, w: number, ms = 0, rate = 1) => ({ id, w, ms, rate });

describe('pickRefs', () => {
  it('shows the louder source, and both while they are close', () => {
    expect(pickRefs([ref('a', 1), ref('b', 0.3)]).map((r) => r.id)).toEqual(['a']);
    expect(pickRefs([ref('b', 1), ref('a', 0.7)]).map((r) => r.id)).toEqual(['a', 'b']);
    expect(pickRefs([ref('a', 0.02)])).toEqual([]);
    // The same song on both decks shows once.
    expect(pickRefs([ref('a', 1), ref('a', 0.9)]).length).toBe(1);
  });

  it('moves the position with the tempo, and holds it when stopped', () => {
    expect(refPosition(ref('a', 1, 1000, 1.08), 500)).toBe(1540);
    expect(refPosition(ref('a', 1, 1000, 0), 500)).toBe(1000);
  });

  it('only shows synced lyrics this device has', () => {
    const docs: Record<string, LyricDoc> = {
      s: { id: 's', title: '', artist: '', synced: true, lines: [], source: 'lrclib' },
      p: { id: 'p', title: '', artist: '', synced: false, lines: [], source: 'lrclib' },
    };
    const shown = shownLyrics([ref('s', 1, 100), ref('p', 0.9), ref('missing', 0.95)], 10, (id) => docs[id]);
    expect(shown.map((x) => [x.doc.id, x.pos])).toEqual([['s', 110]]);
  });

  it('checks refs from the network', () => {
    expect(sanitizeRefs('x')).toBeUndefined();
    expect(sanitizeRefs([{ id: 'a', ms: 5, rate: 9, w: 2 }, { id: 'b', ms: 'x', rate: 1, w: 1 }])).toEqual([{ id: 'a', ms: 5, rate: 4, w: 1 }]);
  });
});
