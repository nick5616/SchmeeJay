// The DJ's request queue order.
import type { SongRequest } from '../room/protocol';

/** Requests in the drawer's order: Up next first, then by upvotes or time. */
export function sortedQueue(list: SongRequest[], sort: 'votes' | 'time'): SongRequest[] {
  const rank = (q: SongRequest) => (q.status === 'upNext' ? 0 : q.status === 'open' ? 1 : q.status === 'saved' ? 2 : 3);
  return [...list].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (sort === 'votes' ? b.upvotes.length - a.upvotes.length : 0) ||
      // "Play it next" asks come before "whenever" ones.
      (a.when === 'next' ? 0 : 1) - (b.when === 'next' ? 0 : 1) ||
      a.createdAt - b.createdAt,
  );
}
