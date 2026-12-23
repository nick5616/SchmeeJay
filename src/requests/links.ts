// Links in requests: what a pasted link is, and the YouTube video it names.

export function isLink(text: string): boolean {
  return /^https?:\/\/\S+$/i.test(text.trim());
}

/** The 11-character video ID in a YouTube link, or null. */
export function youTubeId(link: string): string | null {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.slice(1);
  else if (['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(host)) {
    id = u.searchParams.get('v');
    const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/);
    if (!id && m) id = m[1];
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

/** "3:07" */
export function duration(ms?: number): string {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const CHIP_LABELS: Record<string, string> = {
  deck: 'On a deck',
  tidal: 'Tidal',
  youtube: 'YouTube video',
  soundcloud: 'SoundCloud',
  none: 'No source found',
};
