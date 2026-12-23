package main

// HTTP API for rooms, sessions, joining, and tracklists. Hosts authenticate
// with the host secret returned when the room was created (Authorization:
// Bearer <secret>); everyone else needs the room's invite token (?t= or "t").

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"
)

type API struct {
	store       *Store
	lk          *LiveKit
	presence    Presence
	resolver    *Resolver
	lyricSource *LyricsSource
	createKey   string // if set, creating a room needs X-Create-Key
}

func (a *API) Routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/rooms", a.createRoom)
	mux.HandleFunc("GET /api/rooms/{slug}", a.getRoom)
	mux.HandleFunc("POST /api/rooms/{slug}/rotate", a.rotateToken)
	mux.HandleFunc("PATCH /api/rooms/{slug}/settings", a.updateSettings)
	mux.HandleFunc("POST /api/rooms/{slug}/join", a.join)
	mux.HandleFunc("POST /api/rooms/{slug}/sessions", a.startSession)
	mux.HandleFunc("POST /api/rooms/{slug}/sessions/end", a.endSession)
	mux.HandleFunc("GET /api/rooms/{slug}/sessions", a.listSessions)
	mux.HandleFunc("POST /api/rooms/{slug}/plays", a.addPlay)
	mux.HandleFunc("PUT /api/rooms/{slug}/participants/{identity}/roles", a.setRoles)
	mux.HandleFunc("POST /api/rooms/{slug}/resolve", a.resolve)
	mux.HandleFunc("GET /api/rooms/{slug}/requests", a.listRequests)
	mux.HandleFunc("POST /api/rooms/{slug}/requests", a.createRequest)
	mux.HandleFunc("PATCH /api/rooms/{slug}/requests/{id}", a.updateRequest)
	mux.HandleFunc("POST /api/rooms/{slug}/requests/{id}/vote", a.voteRequest)
	mux.HandleFunc("GET /api/rooms/{slug}/lyrics", a.lyrics)
	mux.HandleFunc("GET /api/sessions/{id}/tracklist", a.tracklist)
}

type apiError struct {
	Error string `json:"error"`
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, apiError{msg})
}

func readJSON(r *http.Request, v any) error {
	r.Body = http.MaxBytesReader(nil, r.Body, 64<<10)
	if r.ContentLength == 0 {
		return nil
	}
	return json.NewDecoder(r.Body).Decode(v)
}

var slugRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$`)

func slugify(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	dash := false
	for _, c := range s {
		switch {
		case c >= 'a' && c <= 'z', c >= '0' && c <= '9':
			b.WriteRune(c)
			dash = false
		case !dash && b.Len() > 0:
			b.WriteByte('-')
			dash = true
		}
	}
	out := strings.Trim(b.String(), "-")
	if len(out) > 40 {
		out = strings.Trim(out[:40], "-")
	}
	return out
}

func cleanName(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	for utf8.RuneCountInString(s) > max {
		_, size := utf8.DecodeLastRuneInString(s)
		s = s[:len(s)-size]
	}
	return s
}

func bearer(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if strings.HasPrefix(h, "Bearer ") {
		return strings.TrimPrefix(h, "Bearer ")
	}
	return ""
}

type access int

const (
	accessNone access = iota
	accessGuest
	accessHost
)

// load finds the room and what the caller may do. Unknown rooms and wrong
// tokens both answer 404, so links can't be probed.
func (a *API) load(w http.ResponseWriter, r *http.Request, token string) (*Room, access, bool) {
	room, err := a.store.RoomBySlug(r.Context(), r.PathValue("slug"))
	if errors.Is(err, ErrNotFound) {
		fail(w, http.StatusNotFound, "No room at this link.")
		return nil, accessNone, false
	}
	if err != nil {
		log.Printf("load room: %v", err)
		fail(w, http.StatusInternalServerError, "Server error.")
		return nil, accessNone, false
	}
	if SecretMatches(bearer(r), room.HostHash) {
		return room, accessHost, true
	}
	if token == "" {
		token = r.URL.Query().Get("t")
	}
	if TokenMatches(token, room.InviteToken) {
		return room, accessGuest, true
	}
	fail(w, http.StatusNotFound, "No room at this link.")
	return nil, accessNone, false
}

func (a *API) loadHost(w http.ResponseWriter, r *http.Request) (*Room, bool) {
	room, acc, ok := a.load(w, r, "")
	if !ok {
		return nil, false
	}
	if acc != accessHost {
		fail(w, http.StatusForbidden, "Only the host can do that.")
		return nil, false
	}
	return room, true
}

type roomView struct {
	Slug          string       `json:"slug"`
	Name          string       `json:"name"`
	Live          bool         `json:"live"`
	LiveSessionID string       `json:"liveSessionId,omitempty"`
	NeedsPasscode bool         `json:"needsPasscode"`
	Settings      RoomSettings `json:"settings"`
	Host          *hostView    `json:"host,omitempty"`
}

type hostView struct {
	InviteToken string `json:"inviteToken"`
}

func view(room *Room, acc access) roomView {
	v := roomView{
		Slug: room.Slug, Name: room.Name, Live: room.LiveSessionID != "", LiveSessionID: room.LiveSessionID,
		NeedsPasscode: room.PasscodeHash != "" && acc != accessHost, Settings: room.Settings,
	}
	if acc == accessHost {
		v.Host = &hostView{InviteToken: room.InviteToken}
	} else {
		// Who the DJ named is the DJ's business.
		v.Settings.Requesters = nil
	}
	return v
}

func (a *API) createRoom(w http.ResponseWriter, r *http.Request) {
	if a.createKey != "" && !TokenMatches(r.Header.Get("X-Create-Key"), a.createKey) {
		fail(w, http.StatusForbidden, "This server needs a create key to make rooms.")
		return
	}
	var in struct {
		Name     string `json:"name"`
		Slug     string `json:"slug"`
		Passcode string `json:"passcode"`
	}
	if err := readJSON(r, &in); err != nil {
		fail(w, http.StatusBadRequest, "Bad request.")
		return
	}
	in.Name = cleanName(in.Name, 60)
	if in.Name == "" {
		fail(w, http.StatusBadRequest, "Give the room a name.")
		return
	}
	slug := slugify(in.Slug)
	if slug == "" {
		slug = slugify(in.Name)
	}
	if !slugRe.MatchString(slug) {
		fail(w, http.StatusBadRequest, "Use letters, numbers, and dashes for the link.")
		return
	}
	secret := RandomToken(24)
	room := &Room{
		ID: RandomToken(9), Slug: slug, Name: in.Name, HostHash: HashSecret(secret),
		InviteToken: RandomToken(12), Settings: DefaultSettings(), CreatedAt: now(),
	}
	if in.Passcode != "" {
		h, err := bcrypt.GenerateFromPassword([]byte(in.Passcode), bcrypt.DefaultCost)
		if err != nil {
			fail(w, http.StatusBadRequest, "Bad passcode.")
			return
		}
		room.PasscodeHash = string(h)
	}
	if err := a.store.CreateRoom(r.Context(), room); err != nil {
		if errors.Is(err, ErrSlugTaken) {
			fail(w, http.StatusConflict, "That link is taken. Try another name.")
			return
		}
		log.Printf("create room: %v", err)
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	writeJSON(w, http.StatusCreated, struct {
		roomView
		HostSecret string `json:"hostSecret"`
	}{view(room, accessHost), secret})
}

func (a *API) getRoom(w http.ResponseWriter, r *http.Request) {
	room, acc, ok := a.load(w, r, "")
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, view(room, acc))
}

func (a *API) rotateToken(w http.ResponseWriter, r *http.Request) {
	room, ok := a.loadHost(w, r)
	if !ok {
		return
	}
	room.InviteToken = RandomToken(12)
	if err := a.store.SetInviteToken(r.Context(), room.ID, room.InviteToken); err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	writeJSON(w, http.StatusOK, view(room, accessHost))
}

func (a *API) updateSettings(w http.ResponseWriter, r *http.Request) {
	room, ok := a.loadHost(w, r)
	if !ok {
		return
	}
	var in struct {
		RoomSettings
		Passcode *string `json:"passcode"`
	}
	in.RoomSettings = room.Settings
	if err := readJSON(r, &in); err != nil {
		fail(w, http.StatusBadRequest, "Bad request.")
		return
	}
	st := in.RoomSettings
	if st.ListenerCap < 1 || st.ListenerCap > 100 {
		fail(w, http.StatusBadRequest, "Listener cap must be 1 to 100.")
		return
	}
	switch st.WhoCanRequest {
	case "everyone", "named", "nobody":
	default:
		fail(w, http.StatusBadRequest, "whoCanRequest must be everyone, named, or nobody.")
		return
	}
	if st.OpenRequestLimit < 1 || st.OpenRequestLimit > 10 {
		fail(w, http.StatusBadRequest, "Open requests per person must be 1 to 10.")
		return
	}
	if st.RequestCooldownSec < 0 || st.RequestCooldownSec > 3600 {
		fail(w, http.StatusBadRequest, "The request cooldown must be 0 to 3600 seconds.")
		return
	}
	names := []string{}
	for _, n := range st.Requesters {
		if n = cleanName(n, 32); n != "" && len(names) < 100 {
			names = append(names, n)
		}
	}
	st.Requesters = names
	if err := a.store.SetSettings(r.Context(), room.ID, st); err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	room.Settings = st
	if in.Passcode != nil {
		hash := ""
		if *in.Passcode != "" {
			h, err := bcrypt.GenerateFromPassword([]byte(*in.Passcode), bcrypt.DefaultCost)
			if err != nil {
				fail(w, http.StatusBadRequest, "Bad passcode.")
				return
			}
			hash = string(h)
		}
		if err := a.store.SetPasscodeHash(r.Context(), room.ID, hash); err != nil {
			fail(w, http.StatusInternalServerError, "Server error.")
			return
		}
		room.PasscodeHash = hash
	}
	writeJSON(w, http.StatusOK, view(room, accessHost))
}

type joinResponse struct {
	URL      string   `json:"url"`
	Token    string   `json:"token"`
	Identity string   `json:"identity"`
	Roles    []Role   `json:"roles"`
	Room     roomView `json:"room"`
	// GuestKey identifies this listener to the request API (X-Guest).
	GuestKey string `json:"guestKey,omitempty"`
}

func (a *API) join(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name     string `json:"name"`
		T        string `json:"t"`
		Passcode string `json:"passcode"`
	}
	if err := readJSON(r, &in); err != nil {
		fail(w, http.StatusBadRequest, "Bad request.")
		return
	}
	room, acc, ok := a.load(w, r, in.T)
	if !ok {
		return
	}
	name := cleanName(in.Name, 32)
	if name == "" {
		fail(w, http.StatusBadRequest, "Type a display name.")
		return
	}
	roles := []Role{RoleListener}
	prefix := "l-"
	if acc == accessHost {
		roles = []Role{RoleHost, RoleDJ}
		prefix = "dj-"
	} else {
		if room.PasscodeHash != "" && bcrypt.CompareHashAndPassword([]byte(room.PasscodeHash), []byte(in.Passcode)) != nil {
			fail(w, http.StatusUnauthorized, "Wrong passcode.")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		n, err := a.presence.ListenerCount(ctx, room.ID)
		if err != nil {
			log.Printf("listener count: %v", err)
			fail(w, http.StatusServiceUnavailable, "The media server isn't reachable. Try again in a moment.")
			return
		}
		if n >= room.Settings.ListenerCap {
			fail(w, http.StatusForbidden, "This room is full.")
			return
		}
	}
	identity := prefix + RandomToken(6)
	token, err := a.lk.JoinToken(room.ID, identity, name, roles)
	if err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	res := joinResponse{URL: a.lk.URL, Token: token, Identity: identity, Roles: roles, Room: view(room, acc)}
	if acc != accessHost {
		if res.GuestKey, err = a.guestKey(r.Context(), guest{ID: identity, Name: name, Room: room.ID}); err != nil {
			fail(w, http.StatusInternalServerError, "Server error.")
			return
		}
	}
	writeJSON(w, http.StatusOK, res)
}

// setRoles lets the host make a connected listener a VJ (or take it back).
// Roles live in the participant's server-set metadata, so they last until that
// listener leaves.
func (a *API) setRoles(w http.ResponseWriter, r *http.Request) {
	room, ok := a.loadHost(w, r)
	if !ok {
		return
	}
	var in struct {
		VJ bool `json:"vj"`
	}
	if err := readJSON(r, &in); err != nil {
		fail(w, http.StatusBadRequest, "Bad request.")
		return
	}
	identity := r.PathValue("identity")
	if !strings.HasPrefix(identity, "l-") || len(identity) > 40 {
		fail(w, http.StatusBadRequest, "Only listeners can be given roles.")
		return
	}
	roles := []Role{RoleListener}
	if in.VJ {
		roles = append(roles, RoleVJ)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	err := a.presence.SetRoles(ctx, room.ID, identity, roles)
	if errors.Is(err, ErrNotConnected) {
		fail(w, http.StatusNotFound, "That listener has left.")
		return
	}
	if err != nil {
		log.Printf("set roles: %v", err)
		fail(w, http.StatusServiceUnavailable, "The media server isn't reachable. Try again in a moment.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"identity": identity, "roles": roles})
}

func (a *API) startSession(w http.ResponseWriter, r *http.Request) {
	room, ok := a.loadHost(w, r)
	if !ok {
		return
	}
	sess, err := a.store.StartSession(r.Context(), room)
	if err == nil {
		err = a.store.AdoptLobbyRequests(r.Context(), room.ID, sess.ID)
	}
	if err != nil {
		log.Printf("start session: %v", err)
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	writeJSON(w, http.StatusOK, sess)
}

func (a *API) endSession(w http.ResponseWriter, r *http.Request) {
	room, ok := a.loadHost(w, r)
	if !ok {
		return
	}
	sess, err := a.store.EndSession(r.Context(), room)
	if errors.Is(err, ErrNotFound) {
		fail(w, http.StatusConflict, "The room isn't live.")
		return
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	writeJSON(w, http.StatusOK, sess)
}

func (a *API) listSessions(w http.ResponseWriter, r *http.Request) {
	room, _, ok := a.load(w, r, "")
	if !ok {
		return
	}
	list, err := a.store.Sessions(r.Context(), room.ID, 50)
	if err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (a *API) addPlay(w http.ResponseWriter, r *http.Request) {
	room, ok := a.loadHost(w, r)
	if !ok {
		return
	}
	if room.LiveSessionID == "" {
		fail(w, http.StatusConflict, "The room isn't live.")
		return
	}
	var p Play
	if err := readJSON(r, &p); err != nil {
		fail(w, http.StatusBadRequest, "Bad request.")
		return
	}
	p.SessionID = room.LiveSessionID
	p.Title = cleanName(p.Title, 200)
	p.Artist = cleanName(p.Artist, 200)
	p.Source = cleanName(p.Source, 20)
	p.RequestedBy = cleanName(p.RequestedBy, 32)
	if p.At == 0 {
		p.At = now()
	}
	if p.Title == "" {
		fail(w, http.StatusBadRequest, "A play needs a title.")
		return
	}
	if err := a.store.AddPlay(r.Context(), &p); err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	writeJSON(w, http.StatusCreated, p)
}

func (a *API) tracklist(w http.ResponseWriter, r *http.Request) {
	sess, err := a.store.SessionByID(r.Context(), r.PathValue("id"))
	if err != nil {
		fail(w, http.StatusNotFound, "No such session.")
		return
	}
	// Access goes through the session's room: host secret or invite token.
	var slug string
	if err := a.store.db.QueryRowContext(r.Context(), `SELECT slug FROM rooms WHERE id = ?`, sess.RoomID).Scan(&slug); err != nil {
		fail(w, http.StatusNotFound, "No such session.")
		return
	}
	r.SetPathValue("slug", slug)
	if _, _, ok := a.load(w, r, ""); !ok {
		return
	}
	plays, err := a.store.Tracklist(r.Context(), sess.ID)
	if err != nil {
		fail(w, http.StatusInternalServerError, "Server error.")
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Session *Session `json:"session"`
		Plays   []Play   `json:"plays"`
	}{sess, plays})
}
