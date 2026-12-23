package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/livekit/protocol/auth"
)

type fakePresence struct {
	n     int
	roles map[string][]Role
	mu    sync.Mutex
	sent  []string
}

func (f *fakePresence) ListenerCount(context.Context, string) (int, error) { return f.n, nil }

func (f *fakePresence) SetRoles(_ context.Context, _ string, identity string, roles []Role) error {
	if identity == "l-gone" {
		return ErrNotConnected
	}
	if f.roles == nil {
		f.roles = map[string][]Role{}
	}
	f.roles[identity] = roles
	return nil
}

func (f *fakePresence) SendData(_ context.Context, _ string, data []byte, _ []string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sent = append(f.sent, string(data))
	return nil
}

type harness struct {
	t        *testing.T
	srv      *httptest.Server
	presence *fakePresence
}

func newHarness(t *testing.T) *harness {
	store, err := OpenStore(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	p := &fakePresence{}
	upstream := httptest.NewServer(fakeUpstream())
	t.Cleanup(upstream.Close)
	api := &API{store: store, lk: NewLiveKit("ws://lk.test", "", "devkey", "secret-secret-secret-secret-secret"), presence: p, resolver: NewResolver(store, upstream.URL), lyricSource: NewLyrics(store, upstream.URL, "")}
	mux := http.NewServeMux()
	api.Routes(mux)
	mux.HandleFunc("GET /api/clock", clockHandler)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return &harness{t, srv, p}
}

func (h *harness) do(method, path, bearerSecret string, body any, out any) int {
	h.t.Helper()
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req, _ := http.NewRequest(method, h.srv.URL+path, &buf)
	if key, ok := strings.CutPrefix(bearerSecret, "g:"); ok {
		req.Header.Set("X-Guest", key)
	} else if bearerSecret != "" {
		req.Header.Set("Authorization", "Bearer "+bearerSecret)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer res.Body.Close()
	if out != nil {
		_ = json.NewDecoder(res.Body).Decode(out)
	}
	return res.StatusCode
}

type created struct {
	roomView
	HostSecret string `json:"hostSecret"`
}

func (h *harness) create(name string) created {
	var c created
	if code := h.do("POST", "/api/rooms", "", map[string]string{"name": name}, &c); code != 201 {
		h.t.Fatalf("create: %d", code)
	}
	return c
}

func TestCreateAndAccess(t *testing.T) {
	h := newHarness(t)
	c := h.create("Late Night!")
	if c.Slug != "late-night" || c.HostSecret == "" || c.Host == nil || c.Host.InviteToken == "" {
		t.Fatalf("bad create response %+v", c)
	}
	if code := h.do("POST", "/api/rooms", "", map[string]string{"name": "late night"}, nil); code != 409 {
		t.Fatalf("duplicate slug: %d", code)
	}
	if code := h.do("GET", "/api/rooms/late-night", "", nil, nil); code != 404 {
		t.Fatalf("no token should look like no room: %d", code)
	}
	var v roomView
	if code := h.do("GET", "/api/rooms/late-night?t="+c.Host.InviteToken, "", nil, &v); code != 200 || v.Host != nil || v.Name != "Late Night!" {
		t.Fatalf("guest view: %d %+v", code, v)
	}
	if code := h.do("GET", "/api/rooms/late-night", c.HostSecret, nil, &v); code != 200 || v.Host == nil {
		t.Fatalf("host view: %d %+v", code, v)
	}
	// Rotating the token cuts off the old link.
	old := c.Host.InviteToken
	if code := h.do("POST", "/api/rooms/late-night/rotate", c.HostSecret, nil, &v); code != 200 || v.Host.InviteToken == old {
		t.Fatalf("rotate: %d", code)
	}
	if code := h.do("GET", "/api/rooms/late-night?t="+old, "", nil, nil); code != 404 {
		t.Fatalf("old token still works: %d", code)
	}
	if code := h.do("POST", "/api/rooms/late-night/rotate", "", nil, nil); code != 404 {
		t.Fatalf("rotate without auth: %d", code)
	}
}

func TestJoinTokensAndCap(t *testing.T) {
	h := newHarness(t)
	c := h.create("Room")
	var j joinResponse
	if code := h.do("POST", "/api/rooms/room/join", "", map[string]string{"name": "  Sam  ", "t": c.Host.InviteToken}, &j); code != 200 {
		t.Fatalf("listener join: %d", code)
	}
	v, err := auth.ParseAPIToken(j.Token)
	if err != nil {
		t.Fatal(err)
	}
	_, grants, err := v.Verify("secret-secret-secret-secret-secret")
	if err != nil {
		t.Fatal(err)
	}
	if grants.Name != "Sam" || grants.Video.GetCanPublish() || !grants.Video.GetCanSubscribe() || !strings.Contains(grants.Metadata, `"listener"`) {
		t.Fatalf("listener grants wrong: %+v %+v", grants, grants.Video)
	}
	if code := h.do("POST", "/api/rooms/room/join", c.HostSecret, map[string]string{"name": "DJ"}, &j); code != 200 {
		t.Fatalf("host join: %d", code)
	}
	v, _ = auth.ParseAPIToken(j.Token)
	_, grants, _ = v.Verify("secret-secret-secret-secret-secret")
	if !grants.Video.GetCanPublish() || !strings.Contains(grants.Metadata, `"dj"`) {
		t.Fatalf("host grants wrong: %+v", grants.Video)
	}
	h.presence.n = 25
	if code := h.do("POST", "/api/rooms/room/join", "", map[string]string{"name": "Late", "t": c.Host.InviteToken}, nil); code != 403 {
		t.Fatalf("cap not enforced: %d", code)
	}
	if code := h.do("POST", "/api/rooms/room/join", c.HostSecret, map[string]string{"name": "DJ"}, nil); code != 200 {
		t.Fatalf("host blocked by cap: %d", code)
	}
	if code := h.do("POST", "/api/rooms/room/join", "", map[string]string{"name": "", "t": c.Host.InviteToken}, nil); code != 400 {
		t.Fatalf("empty name: %d", code)
	}
}

func TestPasscode(t *testing.T) {
	h := newHarness(t)
	c := h.create("Secret")
	pass := "hunter2"
	if code := h.do("PATCH", "/api/rooms/secret/settings", c.HostSecret, map[string]any{"passcode": pass, "listenerCap": 10, "whoCanRequest": "everyone"}, nil); code != 200 {
		t.Fatalf("settings: %d", code)
	}
	var v roomView
	h.do("GET", "/api/rooms/secret?t="+c.Host.InviteToken, "", nil, &v)
	if !v.NeedsPasscode || v.Settings.ListenerCap != 10 {
		t.Fatalf("view %+v", v)
	}
	if code := h.do("POST", "/api/rooms/secret/join", "", map[string]string{"name": "A", "t": c.Host.InviteToken, "passcode": "nope"}, nil); code != 401 {
		t.Fatalf("wrong passcode: %d", code)
	}
	if code := h.do("POST", "/api/rooms/secret/join", "", map[string]string{"name": "A", "t": c.Host.InviteToken, "passcode": pass}, nil); code != 200 {
		t.Fatalf("right passcode: %d", code)
	}
}

func TestSessionsAndTracklist(t *testing.T) {
	h := newHarness(t)
	c := h.create("Sets")
	if code := h.do("POST", "/api/rooms/sets/plays", c.HostSecret, map[string]string{"title": "x"}, nil); code != 409 {
		t.Fatalf("play before live: %d", code)
	}
	var s1, s2 Session
	h.do("POST", "/api/rooms/sets/sessions", c.HostSecret, nil, &s1)
	h.do("POST", "/api/rooms/sets/sessions", c.HostSecret, nil, &s2)
	if s1.ID == "" || s1.ID != s2.ID {
		t.Fatalf("going live twice should keep one session: %v %v", s1.ID, s2.ID)
	}
	for _, title := range []string{"One", "Two"} {
		if code := h.do("POST", "/api/rooms/sets/plays", c.HostSecret, map[string]any{"title": title, "artist": "Me", "source": "deck1", "isOwnTrack": true}, nil); code != 201 {
			t.Fatalf("add play: %d", code)
		}
	}
	var ended Session
	if code := h.do("POST", "/api/rooms/sets/sessions/end", c.HostSecret, nil, &ended); code != 200 || ended.EndedAt == 0 {
		t.Fatalf("end: %d %+v", code, ended)
	}
	var tl struct {
		Plays []Play `json:"plays"`
	}
	if code := h.do("GET", "/api/sessions/"+s1.ID+"/tracklist", "", nil, nil); code != 404 {
		t.Fatalf("tracklist without token: %d", code)
	}
	if code := h.do("GET", "/api/sessions/"+s1.ID+"/tracklist?t="+c.Host.InviteToken, "", nil, &tl); code != 200 || len(tl.Plays) != 2 || tl.Plays[1].Title != "Two" || !tl.Plays[0].IsOwnTrack {
		t.Fatalf("tracklist: %d %+v", code, tl)
	}
}

func TestClock(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(h.srv.URL, "http")+"/api/clock", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.CloseNow()
	t0 := float64(time.Now().UnixMicro()) / 1000
	_ = c.Write(ctx, websocket.MessageText, []byte(`{"i":3,"t0":`+jsonNum(t0)+`}`))
	_, data, err := c.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var p clockPong
	_ = json.Unmarshal(data, &p)
	if p.I != 3 || p.T0 != t0 || p.TS < t0 || p.TS-t0 > 1000 {
		t.Fatalf("pong %+v", p)
	}
}

func jsonNum(f float64) string {
	b, _ := json.Marshal(f)
	return string(b)
}

func TestSlugify(t *testing.T) {
	for in, want := range map[string]string{"Late Night!": "late-night", "  --a  b--": "a-b", "Ünïcode 123": "n-code-123"} {
		if got := slugify(in); got != want {
			t.Errorf("slugify(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSetRoles(t *testing.T) {
	h := newHarness(t)
	c := h.create("VJs")
	path := "/api/rooms/vjs/participants/l-abc123/roles"
	if code := h.do("PUT", path+"?t="+c.Host.InviteToken, "", map[string]bool{"vj": true}, nil); code != 403 {
		t.Fatalf("guest set roles: %d", code)
	}
	if code := h.do("PUT", path, c.HostSecret, map[string]bool{"vj": true}, nil); code != 200 {
		t.Fatalf("host set roles: %d", code)
	}
	if r := h.presence.roles["l-abc123"]; len(r) != 2 || r[1] != RoleVJ {
		t.Fatalf("roles: %v", r)
	}
	if code := h.do("PUT", "/api/rooms/vjs/participants/dj-abc/roles", c.HostSecret, map[string]bool{"vj": true}, nil); code != 400 {
		t.Fatalf("dj identity: %d", code)
	}
	if code := h.do("PUT", "/api/rooms/vjs/participants/l-gone/roles", c.HostSecret, map[string]bool{"vj": true}, nil); code != 404 {
		t.Fatalf("gone: %d", code)
	}
	h.do("PUT", path, c.HostSecret, map[string]bool{"vj": false}, nil)
	if r := h.presence.roles["l-abc123"]; len(r) != 1 || r[0] != RoleListener {
		t.Fatalf("roles after removal: %v", r)
	}
}
