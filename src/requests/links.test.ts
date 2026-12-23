import { describe, expect, it } from 'vitest';
import { duration, isLink, youTubeId } from './links';
import { cuePosition } from '../sync/lane';
import { sortedQueue } from './queue';
import type { SongRequest } from '../room/protocol';

describe('request links', () => {
  it('finds YouTube video IDs', () => {
    expect(youTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1')).toBe('dQw4w9WgXcQ');
    expect(youTubeId('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(youTubeId('https://youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(youTubeId('https://example.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(youTubeId('https://youtu.be/short')).toBeNull();
  });
  it('tells links from text', () => {
    expect(isLink(' https://open.spotify.com/track/x ')).toBe(true);
    expect(isLink('something like charli xcx')).toBe(false);
    expect(duration(187000)).toBe('3:07');
  });
});

describe('sync lane', () => {
  it('places a cue on the room clock', () => {
    const cue = { kind: 'youtube' as const, mediaId: 'x', startAt: 10_000, offsetMs: 2000 };
    expect(cuePosition(cue, 9000)).toBe(1);
    expect(cuePosition(cue, 7000)).toBe(0);
    expect(cuePosition(cue, 10_000)).toBe(2);
    expect(cuePosition(cue, 15_500)).toBe(7.5);
  });
});

describe('the DJ queue', () => {
  const q = (id: string, over: Partial<SongRequest>): SongRequest => ({
    id, from: 'l-x', fromName: 'X', input: id, playableVia: ['none'], when: 'whenever', upvotes: [], status: 'open', createdAt: 0, updatedAt: 0, ...over,
  });
  it('puts Up next first, then votes', () => {
    const list = [
      q('a', { createdAt: 1 }),
      q('b', { createdAt: 2, upvotes: ['1', '2'] }),
      q('c', { createdAt: 3, status: 'upNext' }),
      q('d', { createdAt: 4, status: 'declined' }),
      q('e', { createdAt: 5, when: 'next' }),
    ];
    expect(sortedQueue(list, 'votes').map((x) => x.id)).toEqual(['c', 'b', 'e', 'a', 'd']);
    expect(sortedQueue(list, 'time').map((x) => x.id)).toEqual(['c', 'e', 'a', 'b', 'd']);
  });
});
