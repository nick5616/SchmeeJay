package main

// Lyrics come from LRCLIB (free, keyless, line-synced LRC) and are cached
// here by ISRC, and by title, artist, and duration. LRCLIB asks clients to
// identify themselves, call one at a time, and honor Retry-After, so every
// upstream call goes through one lock with a short gap between calls.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"math/rand/v2"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Lyrics is what the DJ app gets back. Synced is LRC text (line timestamps,
// sometimes word timestamps too); Plain has no timing.
type Lyrics struct {
	Found        bool   `json:"found"`
	Instrumental bool   `json:"instrumental,omitempty"`
	Synced       string `json:"synced,omitempty"`
	Plain        string `json:"plain,omitempty"`
	Title        string `json:"title,omitempty"`
	Artist       string `json:"artist,omitempty"`
	DurationMs   int    `json:"durationMs,omitempty"`
}

type LyricsQuery struct {
	Title      string
	Artist     string
	Album      string
	DurationMs int
	ISRC       string
	// Q is free text ("artist - title") when the parts aren't known.
	Q string
}

const (
	lyricsHitAge  = 30 * 24 * time.Hour
	lyricsMissAge = 24 * time.Hour
	lyricsGap     = 300 * time.Millisecond
	lyricsMaxText = 64 << 10
)

var (
	errLyricsBusy = errors.New("lyrics service busy")
	isrcRe        = regexp.MustCompile(`^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$`)
)

type LyricsSource struct {
	base   string
	agent  string
	client *http.Client
	store  *Store

	mu    sync.Mutex
	last  time.Time
	until time.Time
}

// NewLyrics talks to LRCLIB, or to base+"/lrclib" in tests. agent is the
// User-Agent LRCLIB asks for: app name, version, and a project link.
func NewLyrics(store *Store, base, agent string) *LyricsSource {
	l := &LyricsSource{base: "https://lrclib.net", agent: agent, client: &http.Client{Timeout: 8 * time.Second}, store: store}
	if base != "" {
		l.base = strings.TrimRight(base, "/") + "/lrclib"
	}
	if l.agent == "" {
		l.agent = "ShmeeJay v0.1 (self-hosted listening room server)"
	}
	return l
}

func normKey(s string) string {
	return strings.Join(strings.Fields(strings.ToLower(s)), " ")
}

func (q LyricsQuery) keys() (isrc, parts string) {
	if q.ISRC != "" {
		isrc = "lyrics1|isrc|" + strings.ToUpper(q.ISRC)
	}
	if q.Q != "" {
		parts = "lyrics1|q|" + normKey(q.Q)
	} else {
		parts = fmt.Sprintf("lyrics1|%s|%s|%d", normKey(q.Title), normKey(q.Artist), int(math.Round(float64(q.DurationMs)/1000)))
	}
	return
}

func (l *LyricsSource) cached(ctx context.Context, key string) (*Lyrics, bool) {
	if key == "" {
		return nil, false
	}
	if v, ok := l.store.CacheGet(ctx, key, lyricsHitAge); ok {
		var out Lyrics
		if json.Unmarshal([]byte(v), &out) == nil {
			return &out, true
		}
	}
	if _, ok := l.store.CacheGet(ctx, key+"|miss", lyricsMissAge); ok {
		return &Lyrics{}, true
	}
	return nil, false
}

func (l *LyricsSource) put(ctx context.Context, key string, v *Lyrics) {
	if key == "" {
		return
	}
	if !v.Found {
		_ = l.store.CachePut(ctx, key+"|miss", "1")
		return
	}
	b, _ := json.Marshal(v)
	_ = l.store.CachePut(ctx, key, string(b))
}

// clipText keeps lyric text (newlines and all) under lyricsMaxText, cut at a line.
func clipText(s string) string {
	s = strings.ReplaceAll(strings.TrimSpace(s), "\r\n", "\n")
	if len(s) <= lyricsMaxText {
		return s
	}
	s = s[:lyricsMaxText]
	if i := strings.LastIndexByte(s, '\n'); i > 0 {
		s = s[:i]
	}
	return strings.ToValidUTF8(s, "")
}

// Find returns the lyrics for a song; Found is false when LRCLIB has none.
func (l *LyricsSource) Find(ctx context.Context, q LyricsQuery) (*Lyrics, error) {
	q.Title, q.Artist, q.Album, q.Q = clip(q.Title, 200), clip(q.Artist, 200), clip(q.Album, 200), clip(q.Q, 300)
	if q.Q == "" && (q.Title == "" || q.Artist == "") {
		return nil, errInput
	}
	isrcKey, partsKey := q.keys()
	if v, ok := l.cached(ctx, isrcKey); ok {
		return v, nil
	}
	if v, ok := l.cached(ctx, partsKey); ok {
		return v, nil
	}
	v, err := l.lookup(ctx, q)
	if err != nil {
		return nil, err
	}
	l.put(ctx, partsKey, v)
	if v.Found {
		l.put(ctx, isrcKey, v)
	}
	return v, nil
}

type lrclibRecord struct {
	TrackName    string  `json:"trackName"`
	ArtistName   string  `json:"artistName"`
	Duration     float64 `json:"duration"`
	Instrumental bool    `json:"instrumental"`
	PlainLyrics  *string `json:"plainLyrics"`
	SyncedLyrics *string `json:"syncedLyrics"`
}

func (r *lrclibRecord) lyrics() *Lyrics {
	out := &Lyrics{Found: true, Instrumental: r.Instrumental, Title: r.TrackName, Artist: r.ArtistName, DurationMs: int(r.Duration * 1000)}
	if r.SyncedLyrics != nil {
		out.Synced = clipText(*r.SyncedLyrics)
	}
	if r.PlainLyrics != nil {
		out.Plain = clipText(*r.PlainLyrics)
	}
	if out.Synced == "" && out.Plain == "" && !out.Instrumental {
		out.Found = false
	}
	return out
}

func (l *LyricsSource) lookup(ctx context.Context, q LyricsQuery) (*Lyrics, error) {
	if q.Q == "" {
		v := url.Values{"track_name": {q.Title}, "artist_name": {q.Artist}}
		if q.Album != "" {
			v.Set("album_name", q.Album)
		}
		if sec := int(math.Round(float64(q.DurationMs) / 1000)); sec >= 1 && sec <= 3600 {
			v.Set("duration", strconv.Itoa(sec))
		}
		var rec lrclibRecord
		status, err := l.get(ctx, "/api/get?"+v.Encode(), &rec)
		if err != nil {
			return nil, err
		}
		if status == http.StatusOK {
			if out := rec.lyrics(); out.Found {
				return out, nil
			}
		}
	}
	// No exact match: search, and take the closest one.
	v := url.Values{}
	if q.Q != "" {
		v.Set("q", q.Q)
	} else {
		v.Set("track_name", q.Title)
		v.Set("artist_name", q.Artist)
	}
	var recs []lrclibRecord
	status, err := l.get(ctx, "/api/search?"+v.Encode(), &recs)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return &Lyrics{}, nil
	}
	if best := pickLyrics(recs, q.DurationMs); best != nil {
		return best.lyrics(), nil
	}
	return &Lyrics{}, nil
}

// pickLyrics takes the best search result: within 3 s of the song's length
// when that's known (other cuts have other timings), synced before plain.
func pickLyrics(recs []lrclibRecord, durationMs int) *lrclibRecord {
	var best *lrclibRecord
	bestScore := -1.0
	for i := range recs {
		r := &recs[i]
		score := 0.0
		if durationMs > 0 {
			diff := math.Abs(r.Duration*1000 - float64(durationMs))
			if diff > 3000 {
				continue
			}
			score += 1 - diff/3000
		}
		if r.SyncedLyrics != nil && *r.SyncedLyrics != "" {
			score += 2
		} else if r.PlainLyrics == nil || *r.PlainLyrics == "" {
			continue
		}
		if score > bestScore {
			best, bestScore = r, score
		}
	}
	return best
}

// get calls LRCLIB, one call at a time, and decodes a 200 answer into out.
func (l *LyricsSource) get(ctx context.Context, path string, out any) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if time.Now().Before(l.until) {
		return 0, errLyricsBusy
	}
	if wait := lyricsGap - time.Since(l.last); wait > 0 {
		select {
		case <-time.After(wait):
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}
	defer func() { l.last = time.Now() }()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, l.base+path, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", l.agent)
	req.Header.Set("Accept", "application/json")
	res, err := l.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == http.StatusTooManyRequests:
		secs, _ := strconv.Atoi(res.Header.Get("Retry-After"))
		if secs <= 0 {
			secs = 60
		}
		// Wait what it asks, plus up to 30% jitter.
		d := time.Duration(float64(secs) * (1 + 0.3*rand.Float64()) * float64(time.Second))
		l.until = time.Now().Add(d)
		log.Printf("lyrics: LRCLIB asked us to wait %s", d.Round(time.Second))
		return 0, errLyricsBusy
	case res.StatusCode == http.StatusOK:
		if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(out); err != nil {
			return 0, err
		}
		return http.StatusOK, nil
	case res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusBadRequest:
		return res.StatusCode, nil
	default:
		return 0, fmt.Errorf("lrclib: %s", res.Status)
	}
}

// lyrics answers the DJ app's lookups (hosts only: the DJ sends lyrics to the room).
func (a *API) lyrics(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.loadHost(w, r); !ok {
		return
	}
	p := r.URL.Query()
	dur, _ := strconv.Atoi(p.Get("durationMs"))
	q := LyricsQuery{Title: p.Get("title"), Artist: p.Get("artist"), Album: p.Get("album"), DurationMs: dur, ISRC: p.Get("isrc"), Q: p.Get("q")}
	if q.ISRC != "" && !isrcRe.MatchString(strings.ToUpper(q.ISRC)) {
		q.ISRC = ""
	}
	res, err := a.lyricSource.Find(r.Context(), q)
	switch {
	case errors.Is(err, errInput):
		fail(w, http.StatusBadRequest, "Lyrics need a title and an artist.")
	case errors.Is(err, errLyricsBusy):
		fail(w, http.StatusServiceUnavailable, "The lyrics service is busy. Try again in a minute.")
	case err != nil:
		log.Printf("lyrics: %v", err)
		fail(w, http.StatusBadGateway, "Couldn't reach the lyrics service.")
	default:
		writeJSON(w, http.StatusOK, res)
	}
}
