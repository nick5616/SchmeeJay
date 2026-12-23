# ShmeeJay

DJ app plus listening room. The full spec is the "ShmeeJay spec" doc; this repo
is being built phase by phase. **Deck mode is complete** (phases 1-2): the
DDJ-FLX4 replica, audio engine, analysis (BPM, grid, phrases, key), library,
keyboard, Web MIDI in and LED feedback out, live input strips, Talk, the
-1 dBTP true-peak limiter, and the ffmpeg.wasm fallback decoder, plus rekordbox
extras: memory cues and loops, stutter, instant doubles, beat tap, MASTER CUE,
and phaser, roll, and vinyl brake Beat FX (pure cue and tap math in
`src/controls/cue-math.ts`). **Rooms
(phase 3) are in place**: room server, invite links, lobby, ON AIR broadcast
over LiveKit, listener page, room clock, beat feed, now playing, presence,
reactions, and session tracklists. **Visuals (phase 4) are in place**: WebGL2
scenes, MilkDrop via Butterchurn, the flash limiter, room scene sync, VJs,
listener overrides, the DJ Visuals panel, and the projector window. **Requests
(phase 5) are in place**: the link resolver, the request form and queue, upvotes,
limits, Played detection, and the YouTube/SoundCloud sync lane. **Lyrics
(phase 6) are in place**: own LRC files, LRCLIB through the room server, timing
from each source's position, the overlay, and the DJ's Lyrics panel. Next
phases (any order): video, Sing Together, DJ handoff.

## Commands

- `npm run dev`: Vite only, on http://localhost:5173 (sends COOP/COEP headers). Enough for Deck mode.
- `npm run dev:room`: LiveKit (dev mode), the Go room server, and Vite together; `-- --lan` to reach it from other devices. Run `npm run get-livekit` once first (macOS: `brew install livekit`).
- `npm run e2e:room`: DJ and listeners in separate Chrome profiles through a real LiveKit, with a fake resolver and LRCLIB upstream and a fake YouTube embed.
- `npm test`: Vitest unit tests (pure logic) and the Go server tests.
- `npm run e2e`: drives real Chrome through Deck mode with generated loops. Needs Google Chrome installed.
- `npm run typecheck`: app and AudioWorklet code (the worklets have their own tsconfig).
- `npm run build`: typecheck, then production build.

## Architecture

- **One control path.** Every input (mouse, keyboard, MIDI, later remote co-DJs)
  becomes a `ControlEvent` (`src/controls/control-event.ts`) addressed by a
  control id from `src/controls/registry.ts`. `src/controls/handlers.ts` is the
  only place that decides what a control does; deck behavior lives in
  `src/controls/deck-actions.ts`. UI components never change state directly.
- **The audio engine owns time.** Each deck is an AudioWorklet
  (`src/audio/worklets/deck-processor.ts`) holding the track PCM and the
  playhead. It writes position into a SharedArrayBuffer clock every render
  quantum; the UI reads it per animation frame (`src/ui/frame.ts`) and never
  stores position in React or Zustand. Commands go over the worklet port
  (`deck-protocol.ts`). Use `shift` (relative) instead of `seek` when phase must
  be kept (sync, beat jump).
- **Store.** `src/state/shmeejay-state.ts`: Zustand with immer and
  subscribeWithSelector. The engine subscribes to mixer and deck slices and
  pushes values into Web Audio nodes (`src/audio/engine.ts`).
- **Analysis** runs in a Web Worker (`src/analysis/`), cached in IndexedDB by
  track id. Bump `ANALYSIS_VERSION` when results change.
- **Master chain**: decks, live inputs, and sampler sum into a music bus, which
  Talk ducks; the mic joins after the duck. Then MASTER LEVEL and the true-peak
  limiter worklet (`src/audio/true-peak.ts`, `limiter-processor.ts`).
- **Live inputs** (`src/audio/live-input.ts`, `src/ui/LiveStrips.tsx`): input
  devices via getUserMedia or a shared window/tab via getDisplayMedia, with all
  voice processing off. Their controls are `live1.*` / `live2.*` in the registry.
- **Decoding** (`src/audio/decode.ts`): browser first, AIFF parser, then
  ffmpeg.wasm (`ffmpeg-decode.ts`, lazy, ~31 MB, `@ffmpeg/core` is GPL-2.0+).
- **Library**: track records in IndexedDB (`src/library/db.ts`), imported audio
  in OPFS, linked folders read in place via the File System Access API. Hot cues
  belong to the track record.

## Rooms

- **Room server** (`server/`, Go + SQLite via modernc.org/sqlite): rooms,
  invite tokens, sessions, tracklists, LiveKit join tokens, the clock WebSocket
  (`/api/clock`), and serving `dist/` (room links `/r/<slug>` get `listen.html`).
  Hosts authenticate with the host secret from room creation, kept only in the
  DJ's browser (`localStorage` `shmeejay.rooms`). Wrong tokens and unknown rooms
  both answer 404. Vite proxies `/api` to it in development.
- **Media**: LiveKit carries the master (published from `engine.broadcast`,
  Opus stereo 160 kbps, DTX and RED off) and the data channel
  (`src/room/protocol.ts`). Listeners trust DJ-only messages only from
  participants whose server-set metadata has the `dj` role.
- **DJ side** `src/room/dj-room.ts`; **listener side** `src/room/listener-room.ts`
  and `src/listen/` (a second Vite entry, `listen.html`, that doesn't load the DJ app).
- **Timing**: `src/room/clock.ts` (NTP-style, min-RTT samples). Beat frames
  carry the room time the DJ's master rendered them; listeners apply them at
  that time plus their playout delay (stats-based, plus `PIPELINE_MS`, which
  `npm run e2e:room` checks by lining kicks up with the feed).

## Visuals

- **Scenes** (`src/visuals/scene.ts`): plain JSON, a stack of layers with blend
  modes, opacity, and reactivity routes (input → parameter). Presets, Auto
  rotation, `sanitizeScene` (everything from the network goes through it),
  `acceptScene` (who may change the room scene, version tie-breaks), and a
  listener's own `Look`.
- **Renderer** (`src/visuals/renderer.ts`, `shaders.ts`): WebGL2. Layers draw
  into an offscreen target; a luminance pass measures the frame; the
  **flash limiter** (`flash.ts`, WCAG 2.3.1, three flashes a second) decides
  what may be shown; the composite applies it in linear light. Every source of
  flashing goes through it, MilkDrop included. Resolution drops to hold the
  frame rate. `renderer.probe` records shown luminance for tests.
- **Inputs** (`inputs.ts`): local analyser bands and onsets, plus the beat
  position (the DJ's decks, or a listener's heard beat frame).
- **Room sync**: the DJ owns the room scene (`visuals.scene` in the store,
  `src/visuals/dj-visuals.ts`), sends it as a `scene` message stamped with room
  time, and listeners apply it at that time plus their playout delay. Scene
  versions follow the room clock so a reloaded DJ still outranks old scenes.
  VJs are set by the host through `PUT /api/rooms/{slug}/participants/{id}/roles`.
- MilkDrop (`milkdrop.ts`, Butterchurn, MIT) loads only when a scene uses it.

## Requests

- **Server** (`server/requests.go`, `resolver.go`): requests, votes, the resolve
  cache, and a `meta` table (server secrets). Listeners get a **guest key** at
  join (HMAC of identity, name, room; sent as `X-Guest`), so limits and votes
  follow the person. Songs in a request always come from the resolver (by
  candidate index), never from the client. Every change goes to the room with
  LiveKit `SendData` from the server; clients accept `request` messages only
  when they have no participant (`fromServer` in `protocol.ts`). Decline reasons
  go only to the requester and the host. Requests made in the lobby join the
  session at ON AIR.
- **Resolver**: iTunes Search, Odesli, YouTube/SoundCloud oEmbed. Cover art is
  fetched only from known image hosts and stored as a ≤16 KB JPEG data URL, so
  pages never load cross-origin images (COEP). `-resolver-base` points every
  upstream at one fake server for tests.
- **Library lookups**: listeners send `libraryQuery` to the DJ; the DJ app
  answers from the local library (`src/requests/match.ts`, pure and tested).
- **DJ side** `src/requests/dj-requests.ts` and `src/ui/RequestsDrawer.tsx`;
  **listener side** in `listener-room.ts` and `src/listen/RequestsSheet.tsx`.
- **Sync lane** (`src/sync/`): official embeds in `credentialless` iframes,
  driven over their postMessage protocols (no third-party scripts). A `syncCue`
  starts at a room time (`SYNC_LEAD_MS` ahead); the lane seeks when it drifts
  more than 350 ms. Listeners fade the broadcast (`laneGain`, before the
  analyser); the DJ engine mutes `speakerGain` while `room.sync` is set. Never
  draw over the player.

## Lyrics

- **Sources** (`src/lyrics/dj-lyrics.ts`): each slot (deck1, deck2, live1, live2,
  video) finds lyrics for what it holds: the track's own LRC (`Track.lyricsLrc`)
  first, then `GET /api/rooms/{slug}/lyrics` (host only; `server/lyrics.go`),
  which calls LRCLIB one request at a time, honors Retry-After, and caches hits
  30 days and misses 1 day by ISRC and by title, artist, and length. Set
  `-lyrics-agent` to identify the server to LRCLIB (name, version, project link).
- **Timing**: lyrics follow the source's position, never the wall clock. Each
  beat frame carries `ly` refs (doc id, position at the frame's time, rate,
  audible weight), so listeners get lyrics through the same playout-delay path
  as the beat. Live inputs count from **Starts now**; the sync lane uses each
  device's own player time plus `syncLyrics.offsetMs`. Offsets are saved per
  track and per video (`localStorage` `shmeejay.lyricOffsets`).
- **Docs** (`src/lyrics/lrc.ts`, pure and tested) go to listeners as LiveKit
  text streams (topic `lyrics`), once per listener, from DJs only.
- **Display** (`src/lyrics/overlay.ts`): plain DOM (also used in the projector
  window), sized with container query units. Which lyrics show is
  `pickRefs` in `pick.ts`. Lyrics are a scene overlay layer (`type: 'lyrics'`,
  with `pos` and `size`); the room setting `lyricsOnByDefault` is mirrored into
  that layer so listeners get changes live. Listeners' own changes are `Look.lyrics`.

## Conventions

- Keep DSP math and beat-grid math pure and unit-tested (`src/audio/beats.ts`, `src/analysis/analyze.ts`).
- Control names follow the printed FLX4 panel. Unverified details are listed in `docs/flx4-controls.md`; update it when something is confirmed.
- Target desktop Chrome/Edge (Web MIDI, OPFS writable streams, `setSinkId`, File System Access).
- The dev build exposes `window.__shmeejay` (`getState`, `getEngine`, `dispatch`) for e2e tests.
