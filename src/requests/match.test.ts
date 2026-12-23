import { describe, expect, it } from 'vitest';
import { findInLibrary, normalize, sameSong, searchLibrary } from './match';

const lib = [
  { id: '1', title: 'Windowlicker', artist: 'Aphex Twin', durationMs: 367000 },
  { id: '2', title: 'Midnight City (Original Mix)', artist: 'M83', durationMs: 244000 },
  { id: '3', title: 'Unreleased Thing', artist: 'Me', durationMs: 200000 },
  { id: '4', title: 'Beyoncé', artist: 'Someone feat. Other', durationMs: 180000 },
];

describe('song matching', () => {
  it('normalizes titles', () => {
    expect(normalize('Midnight City (Original Mix) [Remastered]')).toBe('midnight city');
    expect(normalize('Song feat. Somebody')).toBe('song');
    expect(normalize('Beyoncé')).toBe('beyonce');
    expect(normalize('Rock & Roll!')).toBe('rock and roll');
  });

  it('matches the same song across sources', () => {
    expect(sameSong({ title: 'Midnight City', artist: 'M83' }, lib[1])).toBe(true);
    expect(sameSong({ title: 'Midnight City', artist: 'M83', durationMs: 300000 }, lib[1])).toBe(false);
    expect(sameSong({ title: 'Midnight City', artist: 'Other' }, lib[1])).toBe(false);
    expect(sameSong({ title: 'Beyonce', artist: 'Other & Friend' }, lib[3])).toBe(true);
    expect(sameSong({ title: 'X', artist: 'Y', isrc: 'usabc' }, { title: 'Z', artist: 'W', isrc: 'USABC' })).toBe(true);
    expect(findInLibrary(lib, { title: 'windowlicker', artist: 'Aphex Twin', durationMs: 366000 })?.id).toBe('1');
  });

  it('searches the library by words', () => {
    expect(searchLibrary(lib, 'unreleased').map((t) => t.id)).toEqual(['3']);
    expect(searchLibrary(lib, 'm83 midnight').map((t) => t.id)).toEqual(['2']);
    expect(searchLibrary(lib, 'nothing here')).toEqual([]);
    expect(searchLibrary(lib, 'a')).toEqual([]);
  });
});
