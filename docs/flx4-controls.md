# DDJ-FLX4 control reference

The control registry (`src/controls/registry.ts`) and the Web MIDI map
(`src/controls/midi.ts`) need every printed name, pad mode, and MIDI number to
match the real controller. The official Pioneer DJ manual and MIDI message list
could not be fetched automatically (the AlphaTheta support site returns 403/404
to scripts), so the current values come from the sources below. **Check the
items marked "unverified" against the official FLX4 manual before relying on
them.**

## Sources

- Mixxx DDJ-FLX4 mapping, `res/controllers/Pioneer-DDJ-FLX4.midi.xml` and
  `Pioneer-DDJ-FLX4-script.js` in [mixxxdj/mixxx](https://github.com/mixxxdj/mixxx)
  (third party, built by reverse engineering; based on the DDJ-400 mapping).
- ShmeeJay spec, Deck mode section.

## Confirmed by the Mixxx mapping

| Area | Controls and behavior |
| --- | --- |
| Deck | SHIFT, PLAY/PAUSE (SHIFT: reverse while held, slip), CUE (SHIFT: back to start), BEAT SYNC (hold: set master deck; SHIFT: cycle tempo range) |
| Tempo | 14-bit slider; ranges cycle ±6, ±10, ±16, WIDE |
| Loop | IN / 4BEAT, OUT (SHIFT+IN / SHIFT+OUT: adjust with jog), RELOOP/EXIT (SHIFT: reloop and stop), CUE/LOOP CALL ◀ ▶ (halve/double active loop; SHIFT: jump back/forward 32 beats) |
| Pad modes | HOT CUE / KEYBOARD, PAD FX1 / PAD FX2, BEAT JUMP / BEAT LOOP, SAMPLER / KEY SHIFT (SHIFT gives the second mode) |
| Pads | Hot cue: set/call, SHIFT deletes. Beat jump: -1 +1 -2 +2 -4 +4 -8 +8 beats; SHIFT+7/8 scale the jump by 1/16 or 16. Beat loop: 1/4, 1/2, 1, 2, 4, 8, 16, 32. Key shift: 0, +1, +2, +3, -3, -2, -1, 0; SHIFT: +1..+4 / -1..-4 relative |
| Jog | Top touch (vinyl mode: scratch), side ring (pitch bend), SHIFT + jog (fast search); 720 ticks per revolution, 33 1/3 rpm |
| Mixer | TRIM, HI, MID, LOW, CFX (filter), channel CUE, channel fader, crossfader, HEADPHONES MIX |
| Browser | BROWSE (turn, push; SHIFT+turn zooms waveforms), LOAD per deck |
| Beat FX | BEAT ◀ ▶, FX SELECT (SHIFT: previous), CH SELECT, LEVEL/DEPTH, ON/OFF (SHIFT: all off) |

## Unverified

- **rekordbox functions not in the Mixxx map** (from memory of the DDJ-400/FLX4 rekordbox manuals; the official manual couldn't be fetched again on 2026-12-23):
  - SHIFT + PLAY/PAUSE is **stutter** (back to the cue point, keep playing). Mixxx uses it for reverse; ShmeeJay follows rekordbox. Reverse is still on PAD FX2.
  - CUE/LOOP CALL ◀ ▶ (not looping) call **memory cues and loops**; SHIFT + ◀ deletes and SHIFT + ▶ saves one. Mixxx uses SHIFT for a 32-beat jump instead.
  - **LOAD twice** = instant doubles.
  - **SHIFT + channel CUE** = beat tap (BPM and grid from the taps).
  - **MASTER CUE** button: placed beside MASTER LEVEL. Its MIDI message isn't known (it may be handled inside the unit), so it works on screen only.
  - **Beat FX list.** rekordbox offers more for the FLX4 (spiral, pitch, slip roll, helix, …). ShmeeJay adds phaser, roll, and vinyl brake to its own six; the rest aren't built.
  - Not built: SHIFT + LOAD (sorting in rekordbox, unconfirmed), BROWSE press moving between tree and list (ShmeeJay has no tree), Smart CFX type selection.
- **Panel layout.** Positions are approximate (loop section top left of each deck, tempo slider right of each jog, Beat FX top right of deck 2, BROWSE and LOAD at the top of the mixer). Compare with a photo of the unit.
- **Labels with no MIDI message:** MASTER LEVEL, HEADPHONES LEVEL, MIC LEVEL, SMART CFX, SMART FADER. They are hardware-only or rekordbox-only, so the Mixxx map doesn't list them. Their behavior here is ShmeeJay's own (SMART FADER = bass swap on the crossfader, SMART CFX = filter plus beat echo).
- **CH SELECT positions.** Treated as 1, 2, MASTER. The Mixxx script hints at a "1&2" position.
- **4BEAT behavior.** Implemented as "hold IN for one second starts a 4-beat loop".
- **PAD FX note numbers.** Pads send `0x97/0x99` (deck 1/2) and `0x98/0x9A` with SHIFT; the note's high nibble is the mode (`0x0_` hot cue, `0x2_` beat jump, `0x3_` sampler, `0x4_` keyboard, `0x6_` beat loop, `0x7_` key shift). PAD FX1 `0x1_` and PAD FX2 `0x5_` are inferred from that pattern. ShmeeJay only uses the low 3 bits (pad index), so this doesn't affect pads.
- **Pad FX and sampler contents.** rekordbox's default PAD FX banks and sampler slots aren't documented here; ShmeeJay's banks are listed on the pads.
- **Tempo slider direction over MIDI.** Assumed top = slower (Pioneer default); `midi.ts` inverts the 14-bit value. Confirm with the real unit.
- **EQ and TRIM ranges.** Used -26 dB to +6 dB for EQ and -∞ to +9 dB for TRIM.
- **LEDs and keep-alive.** `src/controls/midi-out.ts` lights PLAY, CUE, BEAT SYNC, channel CUE, loop buttons, pad-mode buttons, pads, Beat FX ON/OFF, and the channel level meters, and sends the keep-alive SysEx every 200 ms (Chrome asks for SysEx permission; without it the LEDs still work). Numbers are from the Mixxx mapping: pad LEDs on `0x97`-`0x9A` at mode base + pad, level meters on CC `0x02` of `0xB0`/`0xB1`, "track loaded" jog animation on `0x9F`. Pad LED notes for PAD FX1/FX2 (`0x1_`, `0x5_`) are inferred like the inputs.

## MIDI channels at a glance (from Mixxx)

| Status | Use |
| --- | --- |
| `0x90` / `0x91` | Deck 1 / 2 buttons (SHIFT 0x3F, PLAY 0x0B, CUE 0x0C, BEAT SYNC 0x58, long press 0x5C, jog touch 0x36, channel CUE 0x54) |
| `0xB0` / `0xB1` | Deck 1 / 2 continuous: tempo 0x00/0x20, jog side 0x21, jog top 0x22 (vinyl) / 0x23, SHIFT jog 0x29, TRIM 0x04, HI 0x07, MID 0x0B, LOW 0x0F, fader 0x13 (LSB = MSB + 0x20) |
| `0x94` / `0x95` | Beat FX buttons, CH SELECT |
| `0xB4` | LEVEL/DEPTH 0x02 |
| `0x96` | BROWSE push 0x41, LOAD 0x46 / 0x47 |
| `0xB6` | Crossfader 0x1F/0x3F, CFX 0x17 / 0x18, HEADPHONES MIX 0x0C, BROWSE turn 0x40 |
| `0x97`-`0x9A` | Pads (see above) |
