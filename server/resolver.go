package main

// The link resolver: turns what a listener typed (a YouTube, SoundCloud,
// Spotify, Apple Music, or Tidal link, or a title to search) into songs, with
// the ways each one can be played. Sources, all free and keyless: Odesli
// (song.link) maps a link to the same song on other services, the iTunes
// Search API finds songs by title, and oEmbed names YouTube and SoundCloud
// links Odesli doesn't know. Cover art is fetched once and kept as a small
// JPEG data URL, so pages never load images from other sites.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type Song struct {
	Title      string            `json:"title"`
	Artist     string            `json:"artist"`
	Album      string            `json:"album,omitempty"`
	DurationMs int               `json:"durationMs,omitempty"`
	ISRC       string            `json:"isrc,omitempty"`
	ArtURL     string            `json:"artUrl,omitempty"`
	IsOwnTrack bool              `json:"isOwnTrack"`
	Links      map[string]string `json:"links"`
}

// Resolved is the answer for one input.
type Resolved struct {
	// Kind is "link" (one song from a link), "search" (candidates for a title),
	// or "text" (nothing matched; the DJ reads the text).
	Kind       string `json:"kind"`
	Candidates []Song `json:"candidates"`
}

type ResolverURLs struct {
	ITunes     string // https://itunes.apple.com
	Odesli     string // https://api.song.link
	YouTube    string // https://www.youtube.com
	SoundCloud string // https://soundcloud.com
}

type Resolver struct {
	urls      ResolverURLs
	client    *http.Client
	artClient *http.Client
	store     *Store
	// artHost reports whether cover art may be fetched from this host.
	artHost func(host string) bool
}

var defaultArtHosts = []string{"mzstatic.com", "ytimg.com", "scdn.co", "sndcdn.com", "tidal.com", "googleusercontent.com", "ggpht.com"}

func NewResolver(store *Store, base string) *Resolver {
	r := &Resolver{
		urls:   ResolverURLs{ITunes: "https://itunes.apple.com", Odesli: "https://api.song.link", YouTube: "https://www.youtube.com", SoundCloud: "https://soundcloud.com"},
		client: &http.Client{Timeout: 6 * time.Second},
		store:  store,
	}
	r.artHost = func(host string) bool {
		for _, h := range defaultArtHosts {
			if host == h || strings.HasSuffix(host, "."+h) {
				return true
			}
		}
		return false
	}
	// Art may only come from the image hosts, redirects included.
	r.artClient = &http.Client{Timeout: 6 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 3 || !r.artHost(req.URL.Hostname()) {
			return errors.New("art redirected off the image hosts")
		}
		return nil
	}}
	if base != "" {
		// Tests point every upstream at one fake server.
		base = strings.TrimRight(base, "/")
		r.urls = ResolverURLs{ITunes: base + "/itunes", Odesli: base + "/odesli", YouTube: base + "/youtube", SoundCloud: base + "/soundcloud"}
		u, _ := url.Parse(base)
		r.artHost = func(host string) bool { return u != nil && host == u.Hostname() }
	}
	return r
}

var (
	ytIDRe   = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)
	errInput = errors.New("bad input")
)

// LinkService names the service a URL belongs to, or "" if it isn't one we take.
func LinkService(u *url.URL) string {
	host := strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
	switch {
	case host == "youtube.com" || host == "m.youtube.com" || host == "music.youtube.com" || host == "youtu.be":
		return "youtube"
	case host == "soundcloud.com" || host == "m.soundcloud.com" || host == "on.soundcloud.com":
		return "soundcloud"
	case host == "open.spotify.com" || host == "spotify.link":
		return "spotify"
	case host == "music.apple.com" || host == "itunes.apple.com":
		return "apple"
	case host == "tidal.com" || host == "listen.tidal.com":
		return "tidal"
	}
	return ""
}

// YouTubeID finds the video ID in a YouTube link.
func YouTubeID(u *url.URL) string {
	host := strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
	var id string
	if host == "youtu.be" {
		id = strings.Trim(u.Path, "/")
	} else if v := u.Query().Get("v"); v != "" {
		id = v
	} else {
		parts := strings.Split(strings.Trim(u.Path, "/"), "/")
		if len(parts) == 2 && (parts[0] == "shorts" || parts[0] == "embed" || parts[0] == "live") {
			id = parts[1]
		}
	}
	if ytIDRe.MatchString(id) {
		return id
	}
	return ""
}

func youTubeURL(id string) string { return "https://www.youtube.com/watch?v=" + id }

func (r *Resolver) cacheKey(input string) string {
	return "v1|" + strings.ToLower(strings.TrimSpace(input))
}

// Resolve answers for an input, from the cache when it can.
func (r *Resolver) Resolve(ctx context.Context, input string) (*Resolved, error) {
	input = strings.TrimSpace(input)
	if input == "" || len(input) > 500 {
		return nil, errInput
	}
	key := r.cacheKey(input)
	if v, ok := r.store.CacheGet(ctx, key, 7*24*time.Hour); ok {
		var res Resolved
		if json.Unmarshal([]byte(v), &res) == nil {
			return &res, nil
		}
	}
	res, cacheable := r.resolve(ctx, input)
	if cacheable {
		b, _ := json.Marshal(res)
		_ = r.store.CachePut(ctx, key, string(b))
	}
	return res, nil
}

func (r *Resolver) resolve(ctx context.Context, input string) (*Resolved, bool) {
	if u, err := url.Parse(input); err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" {
		svc := LinkService(u)
		if svc == "" {
			return &Resolved{Kind: "text", Candidates: []Song{}}, true
		}
		song, ok := r.fromLink(ctx, u, svc)
		if song == nil {
			return &Resolved{Kind: "text", Candidates: []Song{}}, ok
		}
		return &Resolved{Kind: "link", Candidates: []Song{*song}}, ok
	}
	songs, ok := r.search(ctx, input)
	if len(songs) == 0 {
		return &Resolved{Kind: "text", Candidates: []Song{}}, ok
	}
	// The best match gets the other services' links now; others when picked.
	if apple := songs[0].Links["apple"]; apple != "" {
		if u, err := url.Parse(apple); err == nil {
			if s, _ := r.odesli(ctx, u.String()); s != nil {
				merge(&songs[0], s)
			}
		}
	}
	return &Resolved{Kind: "search", Candidates: songs}, ok
}

// merge copies links (and anything missing) from b into a.
func merge(a, b *Song) {
	for k, v := range b.Links {
		if a.Links[k] == "" {
			a.Links[k] = v
		}
	}
	if a.ArtURL == "" {
		a.ArtURL = b.ArtURL
	}
	if a.Title == "" {
		a.Title, a.Artist = b.Title, b.Artist
	}
}

func (r *Resolver) fromLink(ctx context.Context, u *url.URL, svc string) (*Song, bool) {
	song, err := r.odesli(ctx, u.String())
	ok := err == nil
	if svc == "youtube" {
		id := YouTubeID(u)
		if id == "" {
			return song, ok
		}
		if song == nil {
			song, err = r.oembed(ctx, r.urls.YouTube+"/oembed", u.String())
			ok = err == nil
		}
		if song != nil {
			// The video they pasted is the one that plays.
			song.Links["youtube"] = youTubeURL(id)
			if song.ArtURL == "" {
				song.ArtURL = r.art(ctx, "https://i.ytimg.com/vi/"+id+"/mqdefault.jpg")
			}
		}
		return song, ok
	}
	if svc == "soundcloud" && song == nil {
		song, err = r.oembed(ctx, r.urls.SoundCloud+"/oembed", u.String())
		ok = err == nil
		if song != nil {
			song.Links["soundcloud"] = u.String()
		}
	}
	if song != nil && song.Links[svc] == "" {
		song.Links[svc] = u.String()
	}
	return song, ok
}

func (r *Resolver) getJSON(ctx context.Context, u string, v any) error {
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "ShmeeJay room server")
	res, err := r.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusBadRequest {
		return errNoMatch
	}
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: %s", u, res.Status)
	}
	return json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(v)
}

// errNoMatch means the upstream answered and knows nothing: safe to cache.
var errNoMatch = errors.New("no match")

func (r *Resolver) odesli(ctx context.Context, link string) (*Song, error) {
	var out struct {
		EntityUniqueID     string `json:"entityUniqueId"`
		EntitiesByUniqueID map[string]struct {
			Title        string `json:"title"`
			ArtistName   string `json:"artistName"`
			ThumbnailURL string `json:"thumbnailUrl"`
			Type         string `json:"type"`
		} `json:"entitiesByUniqueId"`
		LinksByPlatform map[string]struct {
			URL string `json:"url"`
		} `json:"linksByPlatform"`
	}
	err := r.getJSON(ctx, r.urls.Odesli+"/v1-alpha.1/links?userCountry=US&url="+url.QueryEscape(link), &out)
	if errors.Is(err, errNoMatch) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	e, ok := out.EntitiesByUniqueID[out.EntityUniqueID]
	if !ok || e.Title == "" {
		return nil, nil
	}
	s := &Song{Title: clip(e.Title, 200), Artist: clip(e.ArtistName, 200), Links: map[string]string{}}
	for platform, key := range map[string]string{"youtube": "youtube", "tidal": "tidal", "spotify": "spotify", "appleMusic": "apple", "soundcloud": "soundcloud"} {
		if l := out.LinksByPlatform[platform].URL; l != "" {
			if key == "youtube" {
				u, err := url.Parse(l)
				if err != nil || YouTubeID(u) == "" {
					continue
				}
				l = youTubeURL(YouTubeID(u))
			}
			s.Links[key] = l
		}
	}
	s.ArtURL = r.art(ctx, e.ThumbnailURL)
	return s, nil
}

func (r *Resolver) oembed(ctx context.Context, endpoint, link string) (*Song, error) {
	var out struct {
		Title        string `json:"title"`
		AuthorName   string `json:"author_name"`
		ThumbnailURL string `json:"thumbnail_url"`
	}
	err := r.getJSON(ctx, endpoint+"?format=json&url="+url.QueryEscape(link), &out)
	if errors.Is(err, errNoMatch) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if out.Title == "" {
		return nil, nil
	}
	title, artist := out.Title, out.AuthorName
	// SoundCloud titles read "Track by Artist".
	if i := strings.LastIndex(title, " by "); i > 0 && strings.EqualFold(strings.TrimSpace(title[i+4:]), artist) {
		title = title[:i]
	}
	return &Song{Title: clip(title, 200), Artist: clip(artist, 200), ArtURL: r.art(ctx, out.ThumbnailURL), Links: map[string]string{}}, nil
}

func (r *Resolver) search(ctx context.Context, term string) ([]Song, bool) {
	var out struct {
		Results []struct {
			TrackName       string `json:"trackName"`
			ArtistName      string `json:"artistName"`
			CollectionName  string `json:"collectionName"`
			TrackTimeMillis int    `json:"trackTimeMillis"`
			ArtworkURL100   string `json:"artworkUrl100"`
			TrackViewURL    string `json:"trackViewUrl"`
		} `json:"results"`
	}
	err := r.getJSON(ctx, r.urls.ITunes+"/search?media=music&entity=song&limit=4&term="+url.QueryEscape(term), &out)
	if err != nil {
		return nil, errors.Is(err, errNoMatch)
	}
	songs := []Song{}
	for _, x := range out.Results {
		if x.TrackName == "" {
			continue
		}
		s := Song{
			Title: clip(x.TrackName, 200), Artist: clip(x.ArtistName, 200), Album: clip(x.CollectionName, 200),
			DurationMs: x.TrackTimeMillis, ArtURL: r.art(ctx, x.ArtworkURL100), Links: map[string]string{},
		}
		if x.TrackViewURL != "" {
			s.Links["apple"] = x.TrackViewURL
		}
		songs = append(songs, s)
	}
	return songs, true
}

const artSize = 120
const maxArtBytes = 16 << 10

// art fetches cover art and returns it as a small JPEG data URL ("" if it can't).
func (r *Resolver) art(ctx context.Context, src string) string {
	u, err := url.Parse(src)
	if err != nil || src == "" || (u.Scheme != "https" && u.Scheme != "http") || !r.artHost(u.Hostname()) {
		return ""
	}
	req, err := http.NewRequestWithContext(ctx, "GET", src, nil)
	if err != nil {
		return ""
	}
	res, err := r.artClient.Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return ""
	}
	img, _, err := image.Decode(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return ""
	}
	var buf bytes.Buffer
	for _, q := range []int{78, 60, 45} {
		buf.Reset()
		if err := jpeg.Encode(&buf, shrink(img, artSize), &jpeg.Options{Quality: q}); err != nil {
			return ""
		}
		if buf.Len() <= maxArtBytes {
			return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
		}
	}
	return ""
}

// shrink box-filters an image so its longer side is at most max pixels.
func shrink(src image.Image, max int) image.Image {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= max && h <= max {
		return src
	}
	nw, nh := max, h*max/w
	if h > w {
		nw, nh = w*max/h, max
	}
	if nw < 1 {
		nw = 1
	}
	if nh < 1 {
		nh = 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	for y := 0; y < nh; y++ {
		y0, y1 := b.Min.Y+y*h/nh, b.Min.Y+(y+1)*h/nh
		for x := 0; x < nw; x++ {
			x0, x1 := b.Min.X+x*w/nw, b.Min.X+(x+1)*w/nw
			var rs, gs, bs, n uint32
			for yy := y0; yy < max1(y1, y0+1); yy++ {
				for xx := x0; xx < max1(x1, x0+1); xx++ {
					cr, cg, cb, _ := src.At(xx, yy).RGBA()
					rs, gs, bs, n = rs+cr, gs+cg, bs+cb, n+1
				}
			}
			dst.Set(x, y, color.RGBA{uint8(rs / n >> 8), uint8(gs / n >> 8), uint8(bs / n >> 8), 255})
		}
	}
	return dst
}

func max1(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func clip(s string, n int) string { return cleanName(s, n) }
