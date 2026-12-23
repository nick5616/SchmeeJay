package main

// The room clock. Clients send {"i":n,"t0":ms} over a WebSocket and get the
// server's wall time back; they keep the replies with the shortest round trip
// and estimate their offset NTP-style (see src/room/clock.ts).

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

type clockPing struct {
	I  int     `json:"i"`
	T0 float64 `json:"t0"`
}

type clockPong struct {
	I  int     `json:"i"`
	T0 float64 `json:"t0"`
	TS float64 `json:"ts"`
}

func serverMillis() float64 {
	return float64(time.Now().UnixMicro()) / 1000
}

func clockHandler(w http.ResponseWriter, r *http.Request) {
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer c.CloseNow()
	c.SetReadLimit(1024)
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Hour)
	defer cancel()
	for {
		_, data, err := c.Read(ctx)
		if err != nil {
			return
		}
		var p clockPing
		if json.Unmarshal(data, &p) != nil {
			continue
		}
		reply, _ := json.Marshal(clockPong{I: p.I, T0: p.T0, TS: serverMillis()})
		if c.Write(ctx, websocket.MessageText, reply) != nil {
			return
		}
	}
}
