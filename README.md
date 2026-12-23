# ShmeeJay

A DJ app and a listening room in one. **Deck mode** is done: a full-screen
DDJ-FLX4 replica you can play with a mouse, the keyboard, or the real
controller over Web MIDI, plus live input strips for audio from other apps.
**Rooms** work too: share a link, go ON AIR, and friends listen in a browser.
**Visuals** play on every listener's screen, on the beat of what they hear.
**Requests** come in through a form, and YouTube or SoundCloud requests can
play on every listener's device at the same moment. **Lyrics** show over the
visuals, line by line and word by word, timed to what each listener hears.
Screen video, Sing Together, and DJ handoff come in later phases.

## Run it

```sh
npm install
npm run dev
```

Open http://localhost:5173 in desktop Chrome or Edge and click **Start**.

- Drop audio files (MP3, AAC/M4A, WAV, FLAC, OGG/Opus, AIFF) on a deck to play right away, or on the library to import.
- **Tab** or BROWSE opens the library; LOAD (or ← / →) loads the selected track and closes it.
- **/** toggles learn mode: hover any control to see its name, job, SHIFT function, and key.
- **Connect FLX4** in the top bar enables Web MIDI for the real controller.
- **Settings** picks speaker and headphone outputs, split cue, and the jog look.
- **LIVE 1 / LIVE 2** (right of the controller) bring in other apps: pick a virtual cable (BlackHole on macOS, VB-CABLE on Windows) that the app plays into, or "Window or tab…" to share one with its audio.
- **TALK** (or **T**) ducks the music by 14 dB and puts the microphone on the master.

## Host a room

Rooms need the LiveKit media server and the room server (Go 1.26 or later).

```sh
npm run get-livekit      # once (macOS: brew install livekit)
npm run dev:room         # LiveKit + room server + app
```

1. Open http://localhost:5173, click **Start**, then **Room** in the top bar.
2. Name the room and click **Create**. Copy the link and send it to friends.
3. People who open the link before you go live wait in the lobby.
4. Click **ON AIR**. Everyone hears the master (after the limiter), sees what's playing, and can send reactions.
5. Click **ON AIR** again to end the session. Its tracklist is saved on the room server.

`npm run dev:room -- --lan` lets phones and laptops on the same network join. Friends elsewhere need the room server and LiveKit on a host they can reach (see the spec's open question about hosting). On a public server, set `SHMEEJAY_CREATE_KEY` so strangers can't make rooms, and run LiveKit with real API keys (`LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`).

## Visuals

Click **Visuals** in the top bar. The preview shows the room scene; the eight buttons switch scenes (MilkDrop presets come from Butterchurn). **Auto** changes scene on each new phrase and track. **Blackout** fades everyone to black. **Projector window** opens a window you can drag to a projector and click for full screen.

Listeners tap **🎨 Visuals** to change their own look (only they see it) or **Follow room** to go back. The DJ can let everyone change the room scene, make a listener a **VJ** from the Room panel, or **lock** the scene.

## Requests

Listeners tap **🎵 Requests**, then paste a link (YouTube, SoundCloud, Spotify, Apple Music, Tidal), search a title, or describe what they want. The preview shows the song, its art, and how it can play: **On a deck** when it's in your library, Tidal, YouTube video, or no source found. They can add a note, a dedication, and whether they want it next, and upvote each other's open requests.

Click **Requests** in the top bar for the queue (badge: open requests), sorted by upvotes or time. On each card: **Up next** (listeners see it), **Load ▸ 1 / 2** for songs in your library, **Play now** for YouTube and SoundCloud, **Decline** (optional reason, which only the requester sees), and **Save for later**. When a requested song goes live on a deck it's marked Played, the track card credits the requester and dedication, and the tracklist records who asked.

**Play now** switches the room to the sync lane: every device loads the official embedded player and starts it at the same moment, 3 seconds ahead. Listeners' broadcast fades out while it plays; your speakers mute and your decks keep running in the headphones so you can cue the next track. **Back to decks** (or the video ending) fades the broadcast back in. The visuals frame the player and never cover it.

Request settings are in the Room panel: who may request (everyone, named people, nobody), open requests per person (default 2), cooldown (default 5 minutes), and whether YouTube videos are allowed. Links are looked up by the room server through iTunes Search, Odesli (song.link), and oEmbed; results and cover art (kept as small JPEGs) are cached in its database.

## Lyrics

Lyrics come from your own LRC file when a track has one (attach it in the library; it wins over everything), otherwise from LRCLIB, looked up and cached by the room server. They show over the visuals: the current line large, the next line under it, and a word-by-word highlight when the lyrics have word times. They follow each source's own position, not the clock:

- **Decks**: the deck's playhead, so loops, beat jumps, and tempo changes move the lyrics too. During a blend the louder deck's lyrics show, and both stack while the faders have them close.
- **Live inputs**: type what's playing ("Artist - Title") in the Lyrics panel and press **▶ Starts now** when the song starts. The typed title is also what listeners see as now playing.
- **YouTube and SoundCloud**: the player's own time, on each device.

Click **Lyrics** in the top bar to see what each source found, nudge its timing (saved per track and per video), or click the line being sung to re-sync. **Show lyrics to the room** is the room's "lyrics on by default" setting; you also pick where they sit and how big they are. Listeners can hide, move, or resize them for themselves in **🎨 Visuals**. Lyrics also show in the Visuals preview and the projector window.

Lyrics need a room for the LRCLIB lookup (your own LRC files work without one). Tracks found only with plain, unsynced lyrics don't show in the room.

A flash limiter is on by default everywhere: the screen never flashes more than three times a second (the WCAG photosensitivity threshold), whatever the scene asks for.

## Keyboard

| Deck 1 | Deck 2 | Control |
| --- | --- | --- |
| Z / X / C | M / , / . | CUE / PLAY / BEAT SYNC |
| A / S / D | J / K / L | Loop IN / OUT / RELOOP-EXIT |
| F / G | ; / ' | Nudge slower / faster |
| 1 2 3 4 Q W E R | 7 8 9 0 U I O P | Pads 1-8 |

Shift is SHIFT on both decks. B / N move the crossfader. ↑ ↓ browse. T toggles Talk. V next visual scene, H blackout.

## What's in Deck mode

- Two decks with varispeed playback, key lock (master tempo) and key shift via SoundTouch, scratch and pitch bend on the jog, ±6/10/16%/WIDE tempo ranges.
- CUE and stutter (SHIFT + PLAY), 8 hot cues and up to 10 memory cues or memory loops per track (saved with the track; CUE/LOOP CALL ◀ ▶ calls them, SHIFT + ▶ saves, SHIFT + ◀ deletes), loops, beat loops, beat jump, rolls, trans, brake, reverse, an 8-slot sampler, BEAT SYNC with phase alignment and MASTER deck.
- Instant doubles: press LOAD twice to put the other deck's track on this deck at the same place and tempo.
- Beat tap: SHIFT + a channel's CUE, tapped on the beat, sets that track's BPM and beat grid.
- Mixer: TRIM, 3-band EQ, CFX filter, channel faders, constant-power crossfader, SMART FADER (bass swap), SMART CFX (filter plus echo), headphone cue with MASTER CUE, MIX and LEVEL, split cue, mic input.
- Beat FX: echo, delay, ping pong, reverb, trans, flanger, phaser, roll, and vinyl brake on channel 1, 2, or master.
- Master: true-peak limiter at -1 dBTP (4x oversampled, look-ahead) and a meter with momentary and short-term LUFS, true peak, and limiter gain reduction.
- Analysis in a worker: BPM, beat grid, downbeat, phrases (section changes, colored by energy), key (shown in Camelot and as heard after tempo and key shift), 3-band waveform; cached in IndexedDB.
- Live inputs: two strips with source picker, TRIM, 3-band EQ, filter, fader, CUE, and crossfader assign (A, THRU, B).
- Formats the browser can't decode (WMA, ALAC, APE, WavPack, AC-3, DSD, …) go through ffmpeg.wasm, loaded on first use.
- Real FLX4: button, pad, and level-meter LEDs follow the app.
- Library: imports copied into private browser storage (OPFS), or linked folders read in place; tags and artwork; mark your own tracks; attach LRC lyrics and instrumentals.

See `CLAUDE.md` for the architecture and `docs/flx4-controls.md` for which controller details still need checking against the official manual.
