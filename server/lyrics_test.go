package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

const roomLoopLRC = "[ti:Room Loop]\n[00:01.00]First line\n[00:03.50]Second line\n"

var lyricsAgents []string

// lyricsRoutes is a fake LRCLIB.
func lyricsRoutes(mux *http.ServeMux) {
	rec := func(track, artist string, dur float64, synced, plain any) map[string]any {
		return map[string]any{"id": 1, "trackName": track, "artistName": artist, "albumName": "", "duration": dur, "instrumental": false, "syncedLyrics": synced, "plainLyrics": plain}
	}
	mux.HandleFunc("/lrclib/api/get", func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		lyricsAgents = append(lyricsAgents, r.UserAgent())
		q := r.URL.Query()
		switch {
		case q.Get("track_name") == "Busy":
			w.Header().Set("Retry-After", "1")
			http.Error(w, "slow down", http.StatusTooManyRequests)
		case q.Get("track_name") == "Room Loop" && q.Get("artist_name") == "Room DJ" && q.Get("duration") == "90":
			_ = json.NewEncoder(w).Encode(rec("Room Loop", "Room DJ", 90, roomLoopLRC, "First line\nSecond line"))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"Failed to find specified track","name":"TrackNotFound","statusCode":404}`))
		}
	})
	mux.HandleFunc("/lrclib/api/search", func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		q := r.URL.Query()
		text := strings.ToLower(q.Get("q") + q.Get("track_name"))
		out := []map[string]any{}
		if strings.Contains(text, "night drive") {
			out = append(out,
				rec("Night Drive (Extended)", "DJ Friend", 400, "[00:02.00]Long version", nil),
				rec("Night Drive", "DJ Friend", 181, nil, "Plain words"),
				rec("Night Drive", "DJ Friend", 182, "[00:05.00]Right cut", "Right cut"),
			)
		}
		_ = json.NewEncoder(w).Encode(out)
	})
}

func lyricsPath(slug string, q map[string]string) string {
	v := url.Values{}
	for k, x := range q {
		v.Set(k, x)
	}
	return "/api/rooms/" + slug + "/lyrics?" + v.Encode()
}

func TestLyrics(t *testing.T) {
	h := newHarness(t)
	c := h.create("Words")
	var got Lyrics
	q := map[string]string{"title": "Room Loop", "artist": "Room DJ", "durationMs": "90000", "isrc": "USAAA2600001"}
	// Hosts only.
	if code := h.do("GET", lyricsPath("words", q)+"&t="+c.Host.InviteToken, "", nil, nil); code != 403 {
		t.Fatalf("lyrics as a guest: %d", code)
	}
	if code := h.do("GET", lyricsPath("words", q), c.HostSecret, nil, &got); code != 200 || !got.Found || got.Synced != strings.TrimSpace(roomLoopLRC) || got.Plain == "" {
		t.Fatalf("exact match: %d %+v", code, got)
	}
	if len(lyricsAgents) == 0 || !strings.HasPrefix(lyricsAgents[len(lyricsAgents)-1], "ShmeeJay") {
		t.Fatalf("LRCLIB wants a named client: %q", lyricsAgents)
	}
	// Cached by ISRC, and by title, artist, and length.
	before := upstreamCalls.Load()
	h.do("GET", lyricsPath("words", map[string]string{"title": "x", "artist": "y", "isrc": "usaaa2600001"}), c.HostSecret, nil, &got)
	if upstreamCalls.Load() != before || !got.Found {
		t.Fatalf("ISRC cache: %d calls, %+v", upstreamCalls.Load()-before, got)
	}
	h.do("GET", lyricsPath("words", map[string]string{"title": " room loop", "artist": "ROOM DJ", "durationMs": "90400"}), c.HostSecret, nil, &got)
	if upstreamCalls.Load() != before || !got.Found {
		t.Fatalf("title cache: %d calls", upstreamCalls.Load()-before)
	}
	// No exact match: search picks the cut of the right length, synced first.
	h.do("GET", lyricsPath("words", map[string]string{"title": "Night Drive", "artist": "DJ Friend", "durationMs": "181500"}), c.HostSecret, nil, &got)
	if !got.Found || got.Synced != "[00:05.00]Right cut" {
		t.Fatalf("search pick: %+v", got)
	}
	// Free text, as typed for a live input.
	h.do("GET", lyricsPath("words", map[string]string{"q": "DJ Friend - Night Drive"}), c.HostSecret, nil, &got)
	if !got.Found || got.Synced == "" {
		t.Fatalf("free text: %+v", got)
	}
	// Misses are cached too.
	h.do("GET", lyricsPath("words", map[string]string{"title": "Nothing", "artist": "Nobody", "durationMs": "100000"}), c.HostSecret, nil, &got)
	before = upstreamCalls.Load()
	h.do("GET", lyricsPath("words", map[string]string{"title": "Nothing", "artist": "Nobody", "durationMs": "100000"}), c.HostSecret, nil, &got)
	if got.Found || upstreamCalls.Load() != before {
		t.Fatalf("miss cache: %+v, %d calls", got, upstreamCalls.Load()-before)
	}
	if code := h.do("GET", lyricsPath("words", map[string]string{"title": "No artist"}), c.HostSecret, nil, nil); code != 400 {
		t.Fatalf("missing artist: %d", code)
	}
	// Retry-After is honored: no calls until it passes.
	if code := h.do("GET", lyricsPath("words", map[string]string{"title": "Busy", "artist": "X"}), c.HostSecret, nil, nil); code != 503 {
		t.Fatalf("429 upstream: %d", code)
	}
	before = upstreamCalls.Load()
	if code := h.do("GET", lyricsPath("words", map[string]string{"title": "Other", "artist": "X"}), c.HostSecret, nil, nil); code != 503 || upstreamCalls.Load() != before {
		t.Fatalf("during Retry-After: %d, %d calls", code, upstreamCalls.Load()-before)
	}
	time.Sleep(1400 * time.Millisecond)
	if code := h.do("GET", lyricsPath("words", map[string]string{"title": "Other", "artist": "X"}), c.HostSecret, nil, nil); code != 200 {
		t.Fatalf("after Retry-After: %d", code)
	}
}

func TestPickLyrics(t *testing.T) {
	s := func(v string) *string { return &v }
	recs := []lrclibRecord{
		{TrackName: "a", Duration: 200, PlainLyrics: s("plain")},
		{TrackName: "b", Duration: 260, SyncedLyrics: s("[00:01.00]x")},
		{TrackName: "c", Duration: 201, SyncedLyrics: s("[00:01.00]y")},
	}
	if got := pickLyrics(recs, 200000); got == nil || got.TrackName != "c" {
		t.Fatalf("with length: %+v", got)
	}
	if got := pickLyrics(recs, 0); got == nil || got.SyncedLyrics == nil {
		t.Fatalf("without length: %+v", got)
	}
	if got := pickLyrics(recs, 500000); got != nil {
		t.Fatalf("no cut that long: %+v", got)
	}
}
