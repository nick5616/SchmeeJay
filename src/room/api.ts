import type { LibraryHit, Song, SongRequest, RequestStatus } from './protocol';

// Room server API client, plus the rooms this browser hosts (their host
// secrets live only in this browser's storage).

export interface RoomSettings {
  listenerCap: number;
  whoCanRequest: 'everyone' | 'named' | 'nobody';
  openRequestLimit: number;
  requestCooldownSec: number;
  allowYouTube: boolean;
  listenersCanSetRoomVisuals: boolean;
  lyricsOnByDefault: boolean;
  originalsOnly: boolean;
  /** Display names that may request when whoCanRequest is 'named'. */
  requesters: string[];
}

export interface RoomView {
  slug: string;
  name: string;
  live: boolean;
  liveSessionId?: string;
  needsPasscode: boolean;
  settings: RoomSettings;
  host?: { inviteToken: string };
}

export interface JoinResponse {
  url: string;
  token: string;
  identity: string;
  roles: string[];
  room: RoomView;
  /** Listeners: identifies them to the request API. */
  guestKey?: string;
}

export interface Resolved {
  kind: 'link' | 'search' | 'text';
  candidates: Song[];
}

export interface NewRequest {
  input: string;
  candidate?: number;
  library?: LibraryHit;
  onDeck?: boolean;
  note?: string;
  dedicateTo?: string;
  when?: 'next' | 'whenever';
}

/** Lyrics from the room server (LRCLIB, cached). `synced` is LRC; `plain` has no times. */
export interface LyricsAnswer {
  found: boolean;
  instrumental?: boolean;
  synced?: string;
  plain?: string;
  title?: string;
  artist?: string;
  durationMs?: number;
}

export interface LyricsQuery {
  title?: string;
  artist?: string;
  album?: string;
  durationMs?: number;
  isrc?: string;
  /** Free text, when title and artist aren't separate. */
  q?: string;
}

export interface SavedRoom {
  slug: string;
  name: string;
  hostSecret: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(method: string, path: string, opts: { secret?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.secret) headers.Authorization = `Bearer ${opts.secret}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  } catch {
    throw new ApiError(0, 'The room server is not reachable. Is it running?');
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? (res.status === 502 || res.status === 504 ? 'The room server is not running.' : `Error ${res.status}`));
  return data;
}

const enc = encodeURIComponent;

export const roomApi = {
  create: (name: string, slug?: string) =>
    call<RoomView & { hostSecret: string }>('POST', '/api/rooms', {
      body: { name, slug },
      // Servers on the internet can require a key to make rooms (SHMEEJAY_CREATE_KEY).
      headers: localStorage.getItem(CREATE_KEY) ? { 'X-Create-Key': localStorage.getItem(CREATE_KEY)! } : undefined,
    }),
  get: (slug: string, auth: { secret?: string; token?: string }) =>
    call<RoomView>('GET', `/api/rooms/${enc(slug)}${auth.token ? `?t=${enc(auth.token)}` : ''}`, { secret: auth.secret }),
  rotate: (slug: string, secret: string) => call<RoomView>('POST', `/api/rooms/${enc(slug)}/rotate`, { secret }),
  settings: (slug: string, secret: string, body: Partial<RoomSettings> & { passcode?: string }) =>
    call<RoomView>('PATCH', `/api/rooms/${enc(slug)}/settings`, { secret, body }),
  join: (slug: string, body: { name: string; t?: string; passcode?: string }, secret?: string) =>
    call<JoinResponse>('POST', `/api/rooms/${enc(slug)}/join`, { secret, body }),
  startSession: (slug: string, secret: string) => call<{ id: string; startedAt: number }>('POST', `/api/rooms/${enc(slug)}/sessions`, { secret }),
  endSession: (slug: string, secret: string) => call<{ id: string }>('POST', `/api/rooms/${enc(slug)}/sessions/end`, { secret }),
  addPlay: (slug: string, secret: string, play: { title: string; artist: string; source: string; isOwnTrack: boolean; at: number; requestedBy?: string }) =>
    call<unknown>('POST', `/api/rooms/${enc(slug)}/plays`, { secret, body: play }),
  resolve: (slug: string, t: string | undefined, input: string, secret?: string) =>
    call<Resolved>('POST', `/api/rooms/${enc(slug)}/resolve`, { secret, body: { input, t } }),
  requests: (slug: string, auth: { secret?: string; token?: string; guestKey?: string }, saved = false) =>
    call<{ requests: SongRequest[] }>('GET', `/api/rooms/${enc(slug)}/requests?${auth.token ? `t=${enc(auth.token)}&` : ''}${saved ? 'saved=1' : ''}`, {
      secret: auth.secret,
      headers: auth.guestKey ? { 'X-Guest': auth.guestKey } : undefined,
    }),
  request: (slug: string, t: string, guestKey: string, body: NewRequest) =>
    call<SongRequest>('POST', `/api/rooms/${enc(slug)}/requests`, { body: { ...body, t }, headers: { 'X-Guest': guestKey } }),
  vote: (slug: string, t: string, guestKey: string, id: string, up: boolean) =>
    call<SongRequest>('POST', `/api/rooms/${enc(slug)}/requests/${enc(id)}/vote`, { body: { up, t }, headers: { 'X-Guest': guestKey } }),
  setRequestStatus: (slug: string, secret: string, id: string, status: RequestStatus, declineReason = '') =>
    call<SongRequest>('PATCH', `/api/rooms/${enc(slug)}/requests/${enc(id)}`, { secret, body: { status, declineReason } }),
  lyrics: (slug: string, secret: string, q: LyricsQuery) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') params.set(k, String(v));
    return call<LyricsAnswer>('GET', `/api/rooms/${enc(slug)}/lyrics?${params}`, { secret });
  },
  setRoles: (slug: string, secret: string, identity: string, vj: boolean) =>
    call<{ identity: string; roles: string[] }>('PUT', `/api/rooms/${enc(slug)}/participants/${enc(identity)}/roles`, { secret, body: { vj } }),
};

const SAVED = 'shmeejay.rooms';
export const CREATE_KEY = 'shmeejay.createKey';

export function savedRooms(): SavedRoom[] {
  try {
    const list = JSON.parse(localStorage.getItem(SAVED) ?? '[]') as SavedRoom[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveRoom(r: SavedRoom): void {
  const list = savedRooms().filter((x) => x.slug !== r.slug);
  localStorage.setItem(SAVED, JSON.stringify([r, ...list]));
}

export function forgetRoom(slug: string): void {
  localStorage.setItem(SAVED, JSON.stringify(savedRooms().filter((x) => x.slug !== slug)));
}

export function inviteLink(slug: string, token: string): string {
  return `${location.origin}/r/${slug}?t=${token}`;
}
