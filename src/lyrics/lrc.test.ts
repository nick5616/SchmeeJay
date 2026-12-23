import { describe, expect, it } from 'vitest';
import { lineAt, lyricsId, makeDoc, parseLrc, sanitizeDoc, splitTitle, wordAt } from './lrc';

describe('parseLrc', () => {
  it('reads line times, skips metadata, and sorts', () => {
    const { lines, synced } = parseLrc('[ar:Someone]\n[ti:Song]\n[00:05.50]Second\n[00:01.00]First\r\n\n[01:02.123]Third');
    expect(synced).toBe(true);
    expect(lines).toEqual([
      { t: 1000, text: 'First' },
      { t: 5500, text: 'Second' },
      { t: 62123, text: 'Third' },
    ]);
  });

  it('repeats lines with several times and keeps empty lines as gaps', () => {
    const { lines } = parseLrc('[00:10.00][00:40.00]Chorus\n[00:20.00]\n[00:30]Verse');
    expect(lines.map((l) => [l.t, l.text])).toEqual([
      [10000, 'Chorus'],
      [20000, ''],
      [30000, 'Verse'],
      [40000, 'Chorus'],
    ]);
  });

  it('applies [offset] (positive shows lyrics earlier)', () => {
    expect(parseLrc('[offset:+500]\n[00:02.00]Hi').lines[0].t).toBe(1500);
    expect(parseLrc('[offset:-250]\n[00:02.00]Hi').lines[0].t).toBe(2250);
  });

  it('reads word times from enhanced LRC', () => {
    const { lines } = parseLrc('[00:12.00]<00:12.00>Hello <00:12.50>big <00:13.10>world');
    expect(lines[0].text).toBe('Hello big world');
    expect(lines[0].words).toEqual([
      { t: 12000, text: 'Hello ' },
      { t: 12500, text: 'big ' },
      { t: 13100, text: 'world' },
    ]);
    // Text before the first word tag starts with the line.
    expect(parseLrc('[00:01.00]Oh <00:01.40>yeah').lines[0].words).toEqual([
      { t: 1000, text: 'Oh ' },
      { t: 1400, text: 'yeah' },
    ]);
  });

  it('treats text without times as plain lyrics', () => {
    const { lines, synced } = parseLrc('Just words\nNo times');
    expect(synced).toBe(false);
    expect(lines.map((l) => l.text)).toEqual(['Just words', 'No times']);
  });
});

describe('lineAt and wordAt', () => {
  const { lines } = parseLrc('[00:01.00]<00:01.00>a <00:01.50>b\n[00:04.00]c\n[00:08.00]d');
  it('finds the line sung at a position', () => {
    expect(lineAt(lines, 0)).toBe(-1);
    expect(lineAt(lines, 1000)).toBe(0);
    expect(lineAt(lines, 3999)).toBe(0);
    expect(lineAt(lines, 4000)).toBe(1);
    expect(lineAt(lines, 100000)).toBe(2);
    expect(lineAt([], 5)).toBe(-1);
  });
  it('finds the word and how far through it', () => {
    expect(wordAt(lines[0], 4000, 900)).toEqual({ index: -1, progress: 0 });
    expect(wordAt(lines[0], 4000, 1250)).toEqual({ index: 0, progress: 0.5 });
    // The last word runs to the next line, capped at 1.5 s.
    expect(wordAt(lines[0], 4000, 2250)).toEqual({ index: 1, progress: 0.5 });
    expect(wordAt(lines[1], 8000, 5000)).toBeNull();
  });
});

describe('docs', () => {
  it('makes a doc with a content id, and checks docs from the network', () => {
    const doc = makeDoc('[00:01.00]Hi', { title: 'T', artist: 'A', source: 'lrclib' })!;
    expect(doc.id).toBe(lyricsId('[00:01.00]Hi'));
    expect(doc.synced).toBe(true);
    expect(sanitizeDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
    expect(sanitizeDoc({ id: '<script>', lines: [] })).toBeNull();
    const bad = sanitizeDoc({ id: 'abc', lines: [{ t: 'x', text: 'no' }, { t: 5, text: 'yes', words: [{ t: 5, text: 'yes' }, { t: NaN }] }] })!;
    expect(bad.lines).toEqual([{ t: 5, text: 'yes', words: [{ t: 5, text: 'yes' }] }]);
    expect(makeDoc('', { title: '', artist: '', source: 'own' })).toBeNull();
  });
});

describe('splitTitle', () => {
  it('splits "Artist - Title" as typed for a live input', () => {
    expect(splitTitle('Charli xcx - 360')).toEqual({ artist: 'Charli xcx', title: '360' });
    expect(splitTitle('  Robyn – Dancing On My Own ')).toEqual({ artist: 'Robyn', title: 'Dancing On My Own' });
    expect(splitTitle('Jay-Z')).toEqual({ artist: '', title: 'Jay-Z' });
  });
});
