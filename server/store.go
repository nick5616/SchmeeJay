package main

// SQLite storage for rooms, sessions, and tracklists. Live state (who is
// listening, what is playing right now) moves over the media server instead.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	_ "modernc.org/sqlite"
)

// RoomSettings mirrors RoomSettings in the spec's data model.
type RoomSettings struct {
	ListenerCap                int    `json:"listenerCap"`
	WhoCanRequest              string `json:"whoCanRequest"`
	OpenRequestLimit           int    `json:"openRequestLimit"`
	RequestCooldownSec         int    `json:"requestCooldownSec"`
	AllowYouTube               bool   `json:"allowYouTube"`
	ListenersCanSetRoomVisuals bool   `json:"listenersCanSetRoomVisuals"`
	LyricsOnByDefault          bool   `json:"lyricsOnByDefault"`
	OriginalsOnly              bool   `json:"originalsOnly"`
	// Requesters are the display names that may request when WhoCanRequest is "named".
	Requesters []string `json:"requesters"`
}

func DefaultSettings() RoomSettings {
	return RoomSettings{
		ListenerCap:        25,
		WhoCanRequest:      "everyone",
		OpenRequestLimit:   2,
		RequestCooldownSec: 300,
		AllowYouTube:       true,
		LyricsOnByDefault:  true,
		Requesters:         []string{},
	}
}

type Room struct {
	ID            string       `json:"id"`
	Slug          string       `json:"slug"`
	Name          string       `json:"name"`
	HostHash      string       `json:"-"`
	InviteToken   string       `json:"-"`
	PasscodeHash  string       `json:"-"`
	Settings      RoomSettings `json:"settings"`
	LiveSessionID string       `json:"liveSessionId,omitempty"`
	CreatedAt     int64        `json:"createdAt"`
}

type Session struct {
	ID        string `json:"id"`
	RoomID    string `json:"roomId"`
	StartedAt int64  `json:"startedAt"`
	EndedAt   int64  `json:"endedAt,omitempty"`
}

type Play struct {
	ID          int64  `json:"id"`
	SessionID   string `json:"sessionId"`
	At          int64  `json:"at"`
	Title       string `json:"title"`
	Artist      string `json:"artist"`
	Source      string `json:"source"`
	IsOwnTrack  bool   `json:"isOwnTrack"`
	RequestedBy string `json:"requestedBy,omitempty"`
}

var ErrNotFound = errors.New("not found")
var ErrSlugTaken = errors.New("slug taken")

type Store struct{ db *sql.DB }

const schema = `
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  host_hash TEXT NOT NULL,
  invite_token TEXT NOT NULL,
  passcode_hash TEXT NOT NULL DEFAULT '',
  settings TEXT NOT NULL,
  live_session_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sessions_room ON sessions(room_id, started_at);
CREATE TABLE IF NOT EXISTS plays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  at INTEGER NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  source TEXT NOT NULL,
  is_own INTEGER NOT NULL DEFAULT 0,
  requested_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS plays_session ON plays(session_id, at);
`

func OpenStore(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema + requestSchema); err != nil {
		return nil, err
	}
	return &Store{db}, nil
}

func (s *Store) Close() error { return s.db.Close() }

// RandomToken returns n random bytes, URL-safe base64 encoded.
func RandomToken(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func HashSecret(secret string) string {
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:])
}

func SecretMatches(secret, hash string) bool {
	return secret != "" && subtle.ConstantTimeCompare([]byte(HashSecret(secret)), []byte(hash)) == 1
}

func TokenMatches(given, want string) bool {
	return given != "" && subtle.ConstantTimeCompare([]byte(given), []byte(want)) == 1
}

func now() int64 { return time.Now().UnixMilli() }

func (s *Store) CreateRoom(ctx context.Context, r *Room) error {
	settings, _ := json.Marshal(r.Settings)
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO rooms (id, slug, name, host_hash, invite_token, passcode_hash, settings, created_at) VALUES (?,?,?,?,?,?,?,?)`,
		r.ID, r.Slug, r.Name, r.HostHash, r.InviteToken, r.PasscodeHash, string(settings), r.CreatedAt)
	if err != nil {
		var exists int
		if s.db.QueryRowContext(ctx, `SELECT 1 FROM rooms WHERE slug = ?`, r.Slug).Scan(&exists) == nil {
			return ErrSlugTaken
		}
	}
	return err
}

func (s *Store) RoomBySlug(ctx context.Context, slug string) (*Room, error) {
	r := &Room{}
	var settings string
	err := s.db.QueryRowContext(ctx,
		`SELECT id, slug, name, host_hash, invite_token, passcode_hash, settings, live_session_id, created_at FROM rooms WHERE slug = ?`, slug).
		Scan(&r.ID, &r.Slug, &r.Name, &r.HostHash, &r.InviteToken, &r.PasscodeHash, &settings, &r.LiveSessionID, &r.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	r.Settings = DefaultSettings()
	_ = json.Unmarshal([]byte(settings), &r.Settings)
	return r, nil
}

func (s *Store) SetInviteToken(ctx context.Context, roomID, token string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE rooms SET invite_token = ? WHERE id = ?`, token, roomID)
	return err
}

func (s *Store) SetPasscodeHash(ctx context.Context, roomID, hash string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE rooms SET passcode_hash = ? WHERE id = ?`, hash, roomID)
	return err
}

func (s *Store) SetSettings(ctx context.Context, roomID string, st RoomSettings) error {
	b, _ := json.Marshal(st)
	_, err := s.db.ExecContext(ctx, `UPDATE rooms SET settings = ? WHERE id = ?`, string(b), roomID)
	return err
}

// StartSession goes live, or returns the session that is already live.
func (s *Store) StartSession(ctx context.Context, r *Room) (*Session, error) {
	if r.LiveSessionID != "" {
		if sess, err := s.SessionByID(ctx, r.LiveSessionID); err == nil && sess.EndedAt == 0 {
			return sess, nil
		}
	}
	sess := &Session{ID: RandomToken(9), RoomID: r.ID, StartedAt: now()}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO sessions (id, room_id, started_at) VALUES (?,?,?)`, sess.ID, sess.RoomID, sess.StartedAt); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE rooms SET live_session_id = ? WHERE id = ?`, sess.ID, r.ID); err != nil {
		return nil, err
	}
	return sess, tx.Commit()
}

func (s *Store) EndSession(ctx context.Context, r *Room) (*Session, error) {
	if r.LiveSessionID == "" {
		return nil, ErrNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `UPDATE sessions SET ended_at = ? WHERE id = ? AND ended_at = 0`, now(), r.LiveSessionID); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE rooms SET live_session_id = '' WHERE id = ?`, r.ID); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.SessionByID(ctx, r.LiveSessionID)
}

func (s *Store) SessionByID(ctx context.Context, id string) (*Session, error) {
	sess := &Session{}
	err := s.db.QueryRowContext(ctx, `SELECT id, room_id, started_at, ended_at FROM sessions WHERE id = ?`, id).
		Scan(&sess.ID, &sess.RoomID, &sess.StartedAt, &sess.EndedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return sess, err
}

func (s *Store) Sessions(ctx context.Context, roomID string, limit int) ([]Session, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, room_id, started_at, ended_at FROM sessions WHERE room_id = ? ORDER BY started_at DESC LIMIT ?`, roomID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Session{}
	for rows.Next() {
		var sess Session
		if err := rows.Scan(&sess.ID, &sess.RoomID, &sess.StartedAt, &sess.EndedAt); err != nil {
			return nil, err
		}
		out = append(out, sess)
	}
	return out, rows.Err()
}

func (s *Store) AddPlay(ctx context.Context, p *Play) error {
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO plays (session_id, at, title, artist, source, is_own, requested_by) VALUES (?,?,?,?,?,?,?)`,
		p.SessionID, p.At, p.Title, p.Artist, p.Source, p.IsOwnTrack, p.RequestedBy)
	if err != nil {
		return err
	}
	p.ID, _ = res.LastInsertId()
	return nil
}

func (s *Store) Tracklist(ctx context.Context, sessionID string) ([]Play, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, session_id, at, title, artist, source, is_own, requested_by FROM plays WHERE session_id = ? ORDER BY at`, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Play{}
	for rows.Next() {
		var p Play
		if err := rows.Scan(&p.ID, &p.SessionID, &p.At, &p.Title, &p.Artist, &p.Source, &p.IsOwnTrack, &p.RequestedBy); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
