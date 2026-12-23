package main

// Song requests: listeners send them through a fixed form, the DJ works the
// queue. Requests live in SQLite; every change goes out to the room over the
// media server's data channel, sent by this server, so clients trust it.

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"
)

type SongRequest struct {
	ID            string   `json:"id"`
	From          string   `json:"from"`
	FromName      string   `json:"fromName"`
	Input         string   `json:"input"`
	Song          *Song    `json:"song,omitempty"`
	PlayableVia   []string `json:"playableVia"`
	Note          string   `json:"note,omitempty"`
	DedicateTo    string   `json:"dedicateTo,omitempty"`
	When          string   `json:"when"`
	Upvotes       []string `json:"upvotes"`
	Status        string   `json:"status"`
	DeclineReason string   `json:"declineReason,omitempty"`
	CreatedAt     int64    `json:"createdAt"`
	UpdatedAt     int64    `json:"updatedAt"`
	sessionID     string
	roomID        string
}

var requestStatuses = map[string]bool{"open": true, "upNext": true, "played": true, "declined": true, "saved": true}

// DeclineReasons are the reasons the DJ can pick from.
var DeclineReasons = map[string]bool{"": true, "Not tonight": true, "Doesn't fit the set": true, "Can't play this one": true}

const requestSchema = `
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  session_id TEXT NOT NULL DEFAULT '',
  from_id TEXT NOT NULL,
  from_name TEXT NOT NULL,
  input TEXT NOT NULL,
  song TEXT NOT NULL DEFAULT '',
  playable TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  dedicate_to TEXT NOT NULL DEFAULT '',
  when_ TEXT NOT NULL,
  status TEXT NOT NULL,
  decline_reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS requests_room ON requests(room_id, session_id);
CREATE TABLE IF NOT EXISTS request_votes (
  request_id TEXT NOT NULL REFERENCES requests(id),
  voter TEXT NOT NULL,
  PRIMARY KEY (request_id, voter)
);
CREATE TABLE IF NOT EXISTS resolve_cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

// ---- Store ----

const requestCols = `id, room_id, session_id, from_id, from_name, input, song, playable, note, dedicate_to, when_, status, decline_reason, created_at, updated_at`

func scanRequest(row interface{ Scan(...any) error }) (*SongRequest, error) {
	var q SongRequest
	var song, playable string
	if err := row.Scan(&q.ID, &q.roomID, &q.sessionID, &q.From, &q.FromName, &q.Input, &song, &playable, &q.Note, &q.DedicateTo, &q.When, &q.Status, &q.DeclineReason, &q.CreatedAt, &q.UpdatedAt); err != nil {
		return nil, err
	}
	if song != "" {
		q.Song = &Song{}
		_ = json.Unmarshal([]byte(song), q.Song)
	}
	_ = json.Unmarshal([]byte(playable), &q.PlayableVia)
	q.Upvotes = []string{}
	return &q, nil
}

func (s *Store) withVotes(ctx context.Context, qs []*SongRequest) error {
	for _, q := range qs {
		rows, err := s.db.QueryContext(ctx, `SELECT voter FROM request_votes WHERE request_id = ? ORDER BY rowid`, q.ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var v string
			if err := rows.Scan(&v); err != nil {
				rows.Close()
				return err
			}
			q.Upvotes = append(q.Upvotes, v)
		}
		rows.Close()
	}
	return nil
}

func (s *Store) AddRequest(ctx context.Context, q *SongRequest) error {
	song := ""
	if q.Song != nil {
		b, _ := json.Marshal(q.Song)
		song = string(b)
	}
	playable, _ := json.Marshal(q.PlayableVia)
	_, err := s.db.ExecContext(ctx, `INSERT INTO requests (`+requestCols+`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		q.ID, q.roomID, q.sessionID, q.From, q.FromName, q.Input, song, string(playable), q.Note, q.DedicateTo, q.When, q.Status, q.DeclineReason, q.CreatedAt, q.UpdatedAt)
	return err
}

func (s *Store) RequestByID(ctx context.Context, roomID, id string) (*SongRequest, error) {
	q, err := scanRequest(s.db.QueryRowContext(ctx, `SELECT `+requestCols+` FROM requests WHERE id = ? AND room_id = ?`, id, roomID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return q, s.withVotes(ctx, []*SongRequest{q})
}

// Queue is the room's current requests: from the live session, or the lobby
// before it. With saved, also everything the DJ saved for later.
func (s *Store) Queue(ctx context.Context, r *Room, saved bool) ([]*SongRequest, error) {
	query := `SELECT ` + requestCols + ` FROM requests WHERE room_id = ? AND (session_id = ? OR session_id = '')`
	if saved {
		query += ` OR (room_id = ? AND status = 'saved')`
	}
	query += ` ORDER BY created_at`
	args := []any{r.ID, r.LiveSessionID}
	if saved {
		args = append(args, r.ID)
	}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	out := []*SongRequest{}
	for rows.Next() {
		q, err := scanRequest(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		if q.Status == "saved" && !saved {
			continue
		}
		out = append(out, q)
	}
	rows.Close()
	return out, s.withVotes(ctx, out)
}

func (s *Store) SetRequestStatus(ctx context.Context, id, status, reason string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE requests SET status = ?, decline_reason = ?, updated_at = ? WHERE id = ?`, status, reason, now(), id)
	return err
}

func (s *Store) Vote(ctx context.Context, id, voter string, up bool) error {
	var err error
	if up {
		_, err = s.db.ExecContext(ctx, `INSERT OR IGNORE INTO request_votes (request_id, voter) VALUES (?,?)`, id, voter)
	} else {
		_, err = s.db.ExecContext(ctx, `DELETE FROM request_votes WHERE request_id = ? AND voter = ?`, id, voter)
	}
	return err
}

// OpenRequestsFrom counts a listener's open and up-next requests, and when they last asked.
func (s *Store) OpenRequestsFrom(ctx context.Context, r *Room, from string) (open int, last int64, err error) {
	err = s.db.QueryRowContext(ctx,
		`SELECT COUNT(CASE WHEN status IN ('open','upNext') AND (session_id = ? OR session_id = '') THEN 1 END), COALESCE(MAX(created_at), 0) FROM requests WHERE room_id = ? AND from_id = ?`,
		r.LiveSessionID, r.ID, from).Scan(&open, &last)
	return
}

// AdoptLobbyRequests moves requests made before ON AIR into the new session.
func (s *Store) AdoptLobbyRequests(ctx context.Context, roomID, sessionID string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE requests SET session_id = ? WHERE room_id = ? AND session_id = '' AND status IN ('open','upNext')`, sessionID, roomID)
	return err
}

func (s *Store) CacheGet(ctx context.Context, key string, maxAge time.Duration) (string, bool) {
	var v string
	var at int64
	err := s.db.QueryRowContext(ctx, `SELECT value, at FROM resolve_cache WHERE key = ?`, key).Scan(&v, &at)
	if err != nil || now()-at > maxAge.Milliseconds() {
		return "", false
	}
	return v, true
}

func (s *Store) CachePut(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO resolve_cache (key, value, at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at`, key, value, now())
	return err
}

// Secret returns a random server secret, made once and kept in the database.
func (s *Store) Secret(ctx context.Context, name string) ([]byte, error) {
	var v string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM meta WHERE key = ?`, name).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		v = RandomToken(32)
		if _, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO meta (key, value) VALUES (?,?)`, name, v); err != nil {
			return nil, err
		}
		err = s.db.QueryRowContext(ctx, `SELECT value FROM meta WHERE key = ?`, name).Scan(&v)
	}
	return []byte(v), err
}

// ---- Guest keys ----

// A guest key proves which listener (media identity and display name) is
// calling, so request limits and votes follow the person. Issued at join.
type guest struct {
	ID   string `json:"i"`
	Name string `json:"n"`
	Room string `json:"r"`
}

func (a *API) guestKey(ctx context.Context, g guest) (string, error) {
	secret, err := a.store.Secret(ctx, "guest")
	if err != nil {
		return "", err
	}
	body, _ := json.Marshal(g)
	m := hmac.New(sha256.New, secret)
	m.Write(body)
	return base64.RawURLEncoding.EncodeToString(body) + "." + base64.RawURLEncoding.EncodeToString(m.Sum(nil)), nil
}

func (a *API) guestFrom(r *http.Request, room *Room) (*guest, bool) {
	key := r.Header.Get("X-Guest")
	body64, sig64, ok := strings.Cut(key, ".")
	if !ok {
		return nil, false
	}
	body, err1 := base64.RawURLEncoding.DecodeString(body64)
	sig, err2 := base64.RawURLEncoding.DecodeString(sig64)
	secret, err3 := a.store.Secret(r.Context(), "guest")
	if err1 != nil || err2 != nil || err3 != nil {
		return nil, false
	}
	m := hmac.New(sha256.New, secret)
	m.Write(body)
	if !hmac.Equal(sig, m.Sum(nil)) {
		return nil, false
	}
	var g guest
	if json.Unmarshal(body, &g) != nil || g.Room != room.ID || g.ID == "" {
		return nil, false
	}
	return &g, true
}

// ---- Handlers ----

// view is what a caller may see of a request: decline reasons only go to the
// requester and the host.
func (q *SongRequest) view(viewer string, host bool) *SongRequest {
	c := *q
	if !host && viewer != q.From {
		c.DeclineReason = ""
	}
	return &c
}

func (a *API) broadcastRequest(room *Room, q *SongRequest) {
	if a.presence == nil {
		return
	}
	msg, _ := json.Marshal(map[string]any{"type": "request", "request": q.view("", false)})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := a.presence.SendData(ctx, room.ID, msg, nil); err != nil {
		log.Printf("send request update: %v", err)
	}
}

func (a *API) resolve(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Input string `json:"input"`
		T     string `json:"t"`
	}
	if err := readJSON(r, &in); err != nil {
		fail(w, http.StatusBadRequest, "Bad request.")
		return
	}
	if _, _, ok := a.load(w, r, in.T); !ok {
		return
	}
	res, err := a.resolver.Resolve(r.Context(), in.Input)
	if errors.Is(err, errInput) {
		fail(w, http.StatusBadRequest, "Type a song or paste a link.")
		return
	}
	if err != nil {
		fail(w, http.StatusBadGateway, "Couldn't look that up.")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (a *API) listRequests(w http.ResponseWriter, r *http.Request) {
	room, acc, ok := a.load(w, r, "")
	if !ok {
		return
	}
	host := acc == accessHost
	viewer := ""
	if g, ok := a.guestFrom(r, room); ok {
		viewer = g.ID
	}
	qs, err := a.store.Queue(r.Context(), room, host && r.URL.Query().Get("saved") == "1")
	if err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	out := make([]*SongRequest, len(qs))
	for i, q := range qs {
		out[i] = q.view(viewer, host)
	}
	writeJSON(w, http.StatusOK, map[string]any{"requests": out})
}

func (a *API) createRequest(w http.ResponseWriter, r *http.Request) {
	var in struct {
		T          string `json:"t"`
		Input      string `json:"input"`
		Candidate  *int   `json:"candidate"`
		Library    *Song  `json:"library"`
		OnDeck     bool   `json:"onDeck"`
		Note       string `json:"note"`
		DedicateTo string `json:"dedicateTo"`
		When       string `json:"when"`
	}
	if err := readJSON(r, &in); err != nil {
		fail(w, http.StatusBadRequest, "Bad request.")
		return
	}
	room, _, ok := a.load(w, r, in.T)
	if !ok {
		return
	}
	g, ok := a.guestFrom(r, room)
	if !ok {
		fail(w, http.StatusForbidden, "Join the room to send requests.")
		return
	}
	st := room.Settings
	switch st.WhoCanRequest {
	case "nobody":
		fail(w, http.StatusForbidden, "Requests are off in this room.")
		return
	case "named":
		allowed := false
		for _, n := range st.Requesters {
			allowed = allowed || strings.EqualFold(strings.TrimSpace(n), g.Name)
		}
		if !allowed {
			fail(w, http.StatusForbidden, "Only people the DJ named can request in this room.")
			return
		}
	}
	open, last, err := a.store.OpenRequestsFrom(r.Context(), room, g.ID)
	if err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	if open >= st.OpenRequestLimit {
		fail(w, http.StatusTooManyRequests, "You have the most open requests this room allows. Wait for one to play.")
		return
	}
	if wait := last + int64(st.RequestCooldownSec)*1000 - now(); last > 0 && wait > 0 {
		fail(w, http.StatusTooManyRequests, "Wait "+humanWait(wait)+" before your next request.")
		return
	}
	in.Input = cleanName(in.Input, 300)
	if in.Input == "" {
		fail(w, http.StatusBadRequest, "Type a song or paste a link.")
		return
	}
	q := &SongRequest{
		ID: RandomToken(9), roomID: room.ID, sessionID: room.LiveSessionID, From: g.ID, FromName: g.Name,
		Input: in.Input, Note: cleanName(in.Note, 140), DedicateTo: cleanName(in.DedicateTo, 32),
		When: "whenever", Status: "open", Upvotes: []string{}, CreatedAt: now(),
	}
	q.UpdatedAt = q.CreatedAt
	if in.When == "next" {
		q.When = "next"
	}
	switch {
	case in.Library != nil:
		// A track the DJ's library offered: text only, checked by the DJ's app again.
		q.Song = &Song{Title: cleanName(in.Library.Title, 200), Artist: cleanName(in.Library.Artist, 200), DurationMs: in.Library.DurationMs, IsOwnTrack: in.Library.IsOwnTrack, Links: map[string]string{}}
		if q.Song.Title == "" {
			q.Song = nil
		}
		in.OnDeck = q.Song != nil
	case in.Candidate != nil:
		// Songs come from the resolver again (cached), never from the client.
		res, err := a.resolver.Resolve(r.Context(), in.Input)
		if err == nil && *in.Candidate >= 0 && *in.Candidate < len(res.Candidates) {
			s := res.Candidates[*in.Candidate]
			q.Song = &s
		}
	}
	q.PlayableVia = playableVia(q.Song, in.OnDeck, st.AllowYouTube)
	if err := a.store.AddRequest(r.Context(), q); err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	go a.broadcastRequest(room, q)
	writeJSON(w, http.StatusCreated, q.view(g.ID, false))
}

func playableVia(s *Song, onDeck, youtube bool) []string {
	out := []string{}
	if onDeck {
		out = append(out, "deck")
	}
	if s != nil {
		if s.Links["tidal"] != "" {
			out = append(out, "tidal")
		}
		if youtube && s.Links["youtube"] != "" {
			out = append(out, "youtube")
		}
		if s.Links["soundcloud"] != "" {
			out = append(out, "soundcloud")
		}
	}
	if len(out) == 0 {
		out = append(out, "none")
	}
	return out
}

func humanWait(ms int64) string {
	s := (ms + 999) / 1000
	n, unit := s, "second"
	if s >= 60 {
		n, unit = (s+59)/60, "minute"
	}
	if n == 1 {
		return "1 " + unit
	}
	return fmt.Sprintf("%d %ss", n, unit)
}

func (a *API) updateRequest(w http.ResponseWriter, r *http.Request) {
	room, ok := a.loadHost(w, r)
	if !ok {
		return
	}
	var in struct {
		Status        string `json:"status"`
		DeclineReason string `json:"declineReason"`
	}
	if err := readJSON(r, &in); err != nil || !requestStatuses[in.Status] {
		fail(w, http.StatusBadRequest, "Bad status.")
		return
	}
	if in.Status != "declined" {
		in.DeclineReason = ""
	}
	if !DeclineReasons[in.DeclineReason] {
		fail(w, http.StatusBadRequest, "Pick one of the decline reasons.")
		return
	}
	q, err := a.store.RequestByID(r.Context(), room.ID, r.PathValue("id"))
	if errors.Is(err, ErrNotFound) {
		fail(w, http.StatusNotFound, "No such request.")
		return
	}
	if err != nil || a.store.SetRequestStatus(r.Context(), q.ID, in.Status, in.DeclineReason) != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	q.Status, q.DeclineReason, q.UpdatedAt = in.Status, in.DeclineReason, now()
	go a.broadcastRequest(room, q)
	writeJSON(w, http.StatusOK, q)
}

func (a *API) voteRequest(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Up bool   `json:"up"`
		T  string `json:"t"`
	}
	if err := readJSON(r, &in); err != nil {
		fail(w, http.StatusBadRequest, "Bad request.")
		return
	}
	room, _, ok := a.load(w, r, in.T)
	if !ok {
		return
	}
	g, ok := a.guestFrom(r, room)
	if !ok {
		fail(w, http.StatusForbidden, "Join the room to vote.")
		return
	}
	q, err := a.store.RequestByID(r.Context(), room.ID, r.PathValue("id"))
	if errors.Is(err, ErrNotFound) {
		fail(w, http.StatusNotFound, "No such request.")
		return
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	if q.From == g.ID {
		fail(w, http.StatusBadRequest, "You can't upvote your own request.")
		return
	}
	if q.Status != "open" && q.Status != "upNext" {
		fail(w, http.StatusConflict, "That request isn't open.")
		return
	}
	if err := a.store.Vote(r.Context(), q.ID, g.ID, in.Up); err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	q, _ = a.store.RequestByID(r.Context(), room.ID, q.ID)
	go a.broadcastRequest(room, q)
	writeJSON(w, http.StatusOK, q.view(g.ID, false))
}
