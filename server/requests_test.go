package main

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

var upstreamCalls atomic.Int64

// fakeUpstream stands in for iTunes Search, Odesli, oEmbed, and LRCLIB.
func fakeUpstream() http.Handler {
	mux := http.NewServeMux()
	art := func(w http.ResponseWriter, _ *http.Request) {
		img := image.NewRGBA(image.Rect(0, 0, 600, 600))
		for y := 0; y < 600; y++ {
			for x := 0; x < 600; x++ {
				img.Set(x, y, color.RGBA{uint8(x / 3), uint8(y / 3), 128, 255})
			}
		}
		w.Header().Set("Content-Type", "image/png")
		_ = png.Encode(w, img)
	}
	mux.HandleFunc("/art.png", art)
	base := func(r *http.Request) string { return "http://" + r.Host }
	mux.HandleFunc("/itunes/search", func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		term := r.URL.Query().Get("term")
		results := []map[string]any{}
		if strings.Contains(strings.ToLower(term), "windowlicker") {
			results = append(results,
				map[string]any{"trackName": "Windowlicker", "artistName": "Aphex Twin", "collectionName": "Windowlicker", "trackTimeMillis": 367000, "artworkUrl100": base(r) + "/art.png", "trackViewUrl": "https://music.apple.com/us/album/windowlicker/1?i=11"},
				map[string]any{"trackName": "Windowlicker (Remix)", "artistName": "Someone", "trackTimeMillis": 300000, "trackViewUrl": "https://music.apple.com/us/album/x/2?i=22"},
			)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"resultCount": len(results), "results": results})
	})
	mux.HandleFunc("/odesli/v1-alpha.1/links", func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		link := r.URL.Query().Get("url")
		if !strings.Contains(link, "apple.com") && !strings.Contains(link, "spotify.com") {
			http.Error(w, "not found", 404)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"entityUniqueId": "ITUNES_SONG::11",
			"entitiesByUniqueId": map[string]any{
				"ITUNES_SONG::11": map[string]any{"title": "Windowlicker", "artistName": "Aphex Twin", "thumbnailUrl": base(r) + "/art.png", "type": "song"},
			},
			"linksByPlatform": map[string]any{
				"youtube":    map[string]any{"url": "https://www.youtube.com/watch?v=5ZT3gTu4Sjw"},
				"tidal":      map[string]any{"url": "https://listen.tidal.com/track/1"},
				"appleMusic": map[string]any{"url": "https://music.apple.com/us/album/windowlicker/1?i=11"},
				"spotify":    map[string]any{"url": "https://open.spotify.com/track/abc"},
			},
		})
	})
	mux.HandleFunc("/youtube/oembed", func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"title": "Live at the Park", "author_name": "Some Channel", "thumbnail_url": base(r) + "/art.png"})
	})
	mux.HandleFunc("/soundcloud/oembed", func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"title": "Night Drive by DJ Friend", "author_name": "DJ Friend"})
	})
	lyricsRoutes(mux)
	return mux
}

func TestLinkParsing(t *testing.T) {
	cases := map[string][2]string{
		"https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10": {"youtube", "dQw4w9WgXcQ"},
		"https://youtu.be/dQw4w9WgXcQ":                     {"youtube", "dQw4w9WgXcQ"},
		"https://music.youtube.com/watch?v=dQw4w9WgXcQ":    {"youtube", "dQw4w9WgXcQ"},
		"https://youtube.com/shorts/dQw4w9WgXcQ":           {"youtube", "dQw4w9WgXcQ"},
		"https://soundcloud.com/a/b":                       {"soundcloud", ""},
		"https://open.spotify.com/track/x":                 {"spotify", ""},
		"https://listen.tidal.com/track/1":                 {"tidal", ""},
		"https://example.com/x":                            {"", ""},
	}
	for in, want := range cases {
		u, _ := url.Parse(in)
		if got := LinkService(u); got != want[0] {
			t.Errorf("%s: service %q", in, got)
		}
		if want[0] == "youtube" && YouTubeID(u) != want[1] {
			t.Errorf("%s: id %q", in, YouTubeID(u))
		}
	}
}

type resolved struct {
	Kind       string `json:"kind"`
	Candidates []Song `json:"candidates"`
}

func TestResolve(t *testing.T) {
	h := newHarness(t)
	c := h.create("Res")
	tok := c.Host.InviteToken
	var res resolved
	if code := h.do("POST", "/api/rooms/res/resolve", "", map[string]string{"input": "windowlicker", "t": "wrong"}, nil); code != 404 {
		t.Fatalf("resolve without token: %d", code)
	}
	if code := h.do("POST", "/api/rooms/res/resolve", "", map[string]string{"input": "windowlicker", "t": tok}, &res); code != 200 {
		t.Fatalf("resolve: %d", code)
	}
	if res.Kind != "search" || len(res.Candidates) != 2 {
		t.Fatalf("search: %+v", res)
	}
	top := res.Candidates[0]
	if top.Title != "Windowlicker" || top.DurationMs != 367000 || top.Links["youtube"] != "https://www.youtube.com/watch?v=5ZT3gTu4Sjw" || top.Links["tidal"] == "" {
		t.Fatalf("top candidate: %+v", top)
	}
	if !strings.HasPrefix(top.ArtURL, "data:image/jpeg;base64,") || len(top.ArtURL) > 24000 {
		t.Fatalf("art: %d bytes", len(top.ArtURL))
	}
	// Cached: no more upstream calls for the same input.
	before := upstreamCalls.Load()
	h.do("POST", "/api/rooms/res/resolve", "", map[string]string{"input": "  Windowlicker ", "t": tok}, &res)
	if upstreamCalls.Load() != before {
		t.Fatal("second lookup was not cached")
	}
	// A YouTube link plays that video, named by oEmbed.
	h.do("POST", "/api/rooms/res/resolve", "", map[string]string{"input": "https://youtu.be/AAAAAAAAAAA", "t": tok}, &res)
	if res.Kind != "link" || res.Candidates[0].Title != "Live at the Park" || res.Candidates[0].Links["youtube"] != "https://www.youtube.com/watch?v=AAAAAAAAAAA" {
		t.Fatalf("youtube link: %+v", res)
	}
	h.do("POST", "/api/rooms/res/resolve", "", map[string]string{"input": "https://soundcloud.com/djfriend/night-drive", "t": tok}, &res)
	if res.Candidates[0].Title != "Night Drive" || res.Candidates[0].Artist != "DJ Friend" {
		t.Fatalf("soundcloud: %+v", res.Candidates[0])
	}
	h.do("POST", "/api/rooms/res/resolve", "", map[string]string{"input": "something like charli xcx", "t": tok}, &res)
	if res.Kind != "text" || len(res.Candidates) != 0 {
		t.Fatalf("free text: %+v", res)
	}
}

func (h *harness) joinGuest(slug, tok, name string) string {
	h.t.Helper()
	var j joinResponse
	if code := h.do("POST", "/api/rooms/"+slug+"/join", "", map[string]string{"name": name, "t": tok}, &j); code != 200 || j.GuestKey == "" {
		h.t.Fatalf("join: %d %+v", code, j)
	}
	return "g:" + j.GuestKey
}

func TestRequests(t *testing.T) {
	h := newHarness(t)
	c := h.create("Req")
	tok := c.Host.InviteToken
	ann := h.joinGuest("req", tok, "Ann")
	bob := h.joinGuest("req", tok, "Bob")
	zero := 0
	body := map[string]any{"t": tok, "input": "windowlicker", "candidate": zero, "note": strings.Repeat("x", 200), "dedicateTo": "Sam", "when": "next"}
	if code := h.do("POST", "/api/rooms/req/requests", "", body, nil); code != 403 {
		t.Fatalf("request without guest key: %d", code)
	}
	if code := h.do("POST", "/api/rooms/req/requests", "g:forged.key", body, nil); code != 403 {
		t.Fatalf("forged guest key: %d", code)
	}
	var q SongRequest
	if code := h.do("POST", "/api/rooms/req/requests", ann, body, &q); code != 201 {
		t.Fatalf("create: %d", code)
	}
	if q.FromName != "Ann" || q.Song == nil || q.Song.Title != "Windowlicker" || len([]rune(q.Note)) != 140 || q.When != "next" {
		t.Fatalf("request: %+v", q)
	}
	if strings.Join(q.PlayableVia, ",") != "tidal,youtube" {
		t.Fatalf("playable: %v", q.PlayableVia)
	}
	// Cooldown, then the open limit.
	var e apiError
	if code := h.do("POST", "/api/rooms/req/requests", ann, body, &e); code != 429 || !strings.Contains(e.Error, "5 minutes") {
		t.Fatalf("cooldown: %d %v", code, e)
	}
	settings := DefaultSettings()
	settings.RequestCooldownSec = 0
	settings.AllowYouTube = false
	h.do("PATCH", "/api/rooms/req/settings", c.HostSecret, settings, nil)
	lib := map[string]any{"t": tok, "input": "my song", "library": map[string]any{"title": "Unreleased Thing", "artist": "Me", "durationMs": 200000, "isOwnTrack": true}}
	var q2 SongRequest
	if code := h.do("POST", "/api/rooms/req/requests", ann, lib, &q2); code != 201 || strings.Join(q2.PlayableVia, ",") != "deck" || !q2.Song.IsOwnTrack {
		t.Fatalf("library request: %d %+v", code, q2)
	}
	if code := h.do("POST", "/api/rooms/req/requests", ann, lib, &e); code != 429 {
		t.Fatalf("open limit: %d", code)
	}
	// Votes: others only, once each.
	if code := h.do("POST", "/api/rooms/req/requests/"+q.ID+"/vote", ann, map[string]any{"t": tok, "up": true}, nil); code != 400 {
		t.Fatalf("own vote: %d", code)
	}
	var voted SongRequest
	h.do("POST", "/api/rooms/req/requests/"+q.ID+"/vote", bob, map[string]any{"t": tok, "up": true}, nil)
	h.do("POST", "/api/rooms/req/requests/"+q.ID+"/vote", bob, map[string]any{"t": tok, "up": true}, &voted)
	if len(voted.Upvotes) != 1 {
		t.Fatalf("votes: %v", voted.Upvotes)
	}
	// The DJ declines with a reason only the requester sees.
	if code := h.do("PATCH", "/api/rooms/req/requests/"+q2.ID, "", map[string]any{"status": "declined"}, nil); code != 404 {
		t.Fatalf("guest patch: %d", code)
	}
	if code := h.do("PATCH", "/api/rooms/req/requests/"+q2.ID, c.HostSecret, map[string]any{"status": "declined", "declineReason": "made up"}, nil); code != 400 {
		t.Fatalf("free-form reason: %d", code)
	}
	h.do("PATCH", "/api/rooms/req/requests/"+q2.ID, c.HostSecret, map[string]any{"status": "declined", "declineReason": "Not tonight"}, nil)
	h.do("PATCH", "/api/rooms/req/requests/"+q.ID, c.HostSecret, map[string]any{"status": "saved"}, nil)
	var list struct {
		Requests []SongRequest `json:"requests"`
	}
	h.do("GET", "/api/rooms/req/requests?t="+tok, bob, nil, &list)
	if len(list.Requests) != 1 || list.Requests[0].Status != "declined" || list.Requests[0].DeclineReason != "" {
		t.Fatalf("bob's view: %+v", list.Requests)
	}
	h.do("GET", "/api/rooms/req/requests?t="+tok, ann, nil, &list)
	if list.Requests[0].DeclineReason != "Not tonight" {
		t.Fatalf("ann's view: %+v", list.Requests)
	}
	h.do("GET", "/api/rooms/req/requests?saved=1", c.HostSecret, nil, &list)
	if len(list.Requests) != 2 {
		t.Fatalf("host view with saved: %d", len(list.Requests))
	}
	// Lobby requests join the session when the DJ goes live; updates were sent to the room.
	var sess Session
	h.do("POST", "/api/rooms/req/sessions", c.HostSecret, nil, &sess)
	var b2 SongRequest
	h.do("POST", "/api/rooms/req/requests", bob, map[string]any{"t": tok, "input": "something like charli xcx"}, &b2)
	if b2.Song != nil || strings.Join(b2.PlayableVia, ",") != "none" {
		t.Fatalf("text request: %+v", b2)
	}
	// Updates go out in the background.
	for i := 0; i < 100; i++ {
		h.presence.mu.Lock()
		n := len(h.presence.sent)
		h.presence.mu.Unlock()
		if n >= 7 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	h.presence.mu.Lock()
	sent := len(h.presence.sent)
	last := h.presence.sent[len(h.presence.sent)-1]
	h.presence.mu.Unlock()
	if sent < 3 || !bytes.Contains([]byte(last), []byte(`"type":"request"`)) || bytes.Contains([]byte(strings.Join(h.presence.sent, "")), []byte("Not tonight")) {
		t.Fatalf("broadcasts: %d, reasons must stay private", sent)
	}
	// Who may request.
	settings.WhoCanRequest = "named"
	settings.Requesters = []string{"ann"}
	h.do("PATCH", "/api/rooms/req/settings", c.HostSecret, settings, nil)
	if code := h.do("POST", "/api/rooms/req/requests", bob, map[string]any{"t": tok, "input": "x"}, nil); code != 403 {
		t.Fatalf("named, not bob: %d", code)
	}
	if code := h.do("POST", "/api/rooms/req/requests", ann, map[string]any{"t": tok, "input": "another"}, nil); code != 201 {
		t.Fatalf("named, ann: %d", code)
	}
}
