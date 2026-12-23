package main

// LiveKit access: join tokens carrying each participant's role permissions,
// and a participant count for the listener cap.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
	"github.com/twitchtv/twirp"
)

type Role string

const (
	RoleHost     Role = "host"
	RoleDJ       Role = "dj"
	RoleVJ       Role = "vj"
	RoleListener Role = "listener"
	RoleSinger   Role = "singer"
)

// ParticipantMeta is set by the server in the join token. Clients can't change
// it (no canUpdateOwnMetadata), so listeners trust "dj" messages only from it.
type ParticipantMeta struct {
	Roles []Role `json:"roles"`
}

type Presence interface {
	// ListenerCount is how many non-host participants are in the media room.
	ListenerCount(ctx context.Context, room string) (int, error)
	// SetRoles replaces a connected participant's roles (their server-set metadata).
	SetRoles(ctx context.Context, room, identity string, roles []Role) error
	// SendData sends a reliable data message from the server to the room (or to some identities).
	SendData(ctx context.Context, room string, data []byte, to []string) error
}

// ErrNotConnected means the participant isn't in the media room.
var ErrNotConnected = errors.New("participant not connected")

type LiveKit struct {
	URL    string // what browsers connect to, e.g. ws://localhost:7880
	APIURL string // what this server calls, e.g. http://localhost:7880
	Key    string
	Secret string
	rooms  livekit.RoomService
}

func NewLiveKit(url, apiURL, key, secret string) *LiveKit {
	if apiURL == "" {
		apiURL = strings.Replace(strings.Replace(url, "wss://", "https://", 1), "ws://", "http://", 1)
	}
	return &LiveKit{
		URL: url, APIURL: apiURL, Key: key, Secret: secret,
		rooms: livekit.NewRoomServiceProtobufClient(apiURL, &http.Client{Timeout: 5 * time.Second}),
	}
}

func (lk *LiveKit) JoinToken(room, identity, name string, roles []Role) (string, error) {
	grant := &auth.VideoGrant{RoomJoin: true, Room: room}
	isHost := hasRole(roles, RoleHost) || hasRole(roles, RoleDJ)
	grant.SetCanSubscribe(true)
	grant.SetCanPublish(isHost)
	// Everyone may send data (reactions); listeners only act on DJ messages from DJ identities.
	grant.SetCanPublishData(true)
	grant.SetCanUpdateOwnMetadata(false)
	meta, _ := json.Marshal(ParticipantMeta{Roles: roles})
	return auth.NewAccessToken(lk.Key, lk.Secret).
		SetVideoGrant(grant).
		SetIdentity(identity).
		SetName(name).
		SetMetadata(string(meta)).
		SetValidFor(8 * time.Hour).
		ToJWT()
}

// admin returns ctx carrying a short-lived room-admin token for the RoomService API.
func (lk *LiveKit) admin(ctx context.Context, room string) (context.Context, error) {
	tok, err := auth.NewAccessToken(lk.Key, lk.Secret).
		SetVideoGrant(&auth.VideoGrant{RoomAdmin: true, Room: room}).
		SetValidFor(time.Minute).
		ToJWT()
	if err != nil {
		return nil, err
	}
	h := http.Header{}
	h.Set("Authorization", "Bearer "+tok)
	return twirp.WithHTTPRequestHeaders(ctx, h)
}

func (lk *LiveKit) SetRoles(ctx context.Context, room, identity string, roles []Role) error {
	ctx, err := lk.admin(ctx, room)
	if err != nil {
		return err
	}
	meta, _ := json.Marshal(ParticipantMeta{Roles: roles})
	_, err = lk.rooms.UpdateParticipant(ctx, &livekit.UpdateParticipantRequest{Room: room, Identity: identity, Metadata: string(meta)})
	if te, ok := err.(twirp.Error); ok && te.Code() == twirp.NotFound {
		return ErrNotConnected
	}
	return err
}

func (lk *LiveKit) SendData(ctx context.Context, room string, data []byte, to []string) error {
	ctx, err := lk.admin(ctx, room)
	if err != nil {
		return err
	}
	topic := "server"
	_, err = lk.rooms.SendData(ctx, &livekit.SendDataRequest{Room: room, Data: data, Kind: livekit.DataPacket_RELIABLE, DestinationIdentities: to, Topic: &topic})
	if te, ok := err.(twirp.Error); ok && te.Code() == twirp.NotFound {
		return nil // nobody is in the media room
	}
	return err
}

func (lk *LiveKit) ListenerCount(ctx context.Context, room string) (int, error) {
	ctx, err := lk.admin(ctx, room)
	if err != nil {
		return 0, err
	}
	res, err := lk.rooms.ListParticipants(ctx, &livekit.ListParticipantsRequest{Room: room})
	if err != nil {
		if te, ok := err.(twirp.Error); ok && te.Code() == twirp.NotFound {
			return 0, nil // the media room doesn't exist until someone joins
		}
		return 0, err
	}
	n := 0
	for _, p := range res.Participants {
		var m ParticipantMeta
		_ = json.Unmarshal([]byte(p.Metadata), &m)
		if !hasRole(m.Roles, RoleHost) {
			n++
		}
	}
	return n, nil
}

func hasRole(roles []Role, r Role) bool {
	for _, x := range roles {
		if x == r {
			return true
		}
	}
	return false
}
