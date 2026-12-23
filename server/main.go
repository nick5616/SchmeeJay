// The ShmeeJay room server: rooms, invite links, sessions, tracklists, media
// server tokens, and the room clock. Also serves the built web app.
package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func env(name, def string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return def
}

func main() {
	addr := flag.String("addr", env("SHMEEJAY_ADDR", "127.0.0.1:8787"), "listen address")
	dbPath := flag.String("db", env("SHMEEJAY_DB", "shmeejay.db"), "SQLite database file")
	static := flag.String("static", env("SHMEEJAY_STATIC", ""), "built web app to serve (the dist folder); empty in development")
	lkURL := flag.String("livekit-url", env("LIVEKIT_URL", "ws://localhost:7880"), "LiveKit URL browsers connect to")
	lkAPI := flag.String("livekit-api", env("LIVEKIT_API_URL", ""), "LiveKit URL this server calls (default: from -livekit-url)")
	lkKey := flag.String("livekit-key", env("LIVEKIT_API_KEY", "devkey"), "LiveKit API key")
	lkSecret := flag.String("livekit-secret", env("LIVEKIT_API_SECRET", "secret"), "LiveKit API secret")
	createKey := flag.String("create-key", env("SHMEEJAY_CREATE_KEY", ""), "if set, required to create rooms")
	resolverBase := flag.String("resolver-base", env("SHMEEJAY_RESOLVER_BASE", ""), "tests only: one fake server for every link-resolver and lyrics upstream")
	lyricsAgent := flag.String("lyrics-agent", env("SHMEEJAY_LYRICS_AGENT", ""), "User-Agent for LRCLIB: app name, version, and a project link or contact")
	flag.Parse()

	store, err := OpenStore(*dbPath)
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer store.Close()

	lk := NewLiveKit(*lkURL, *lkAPI, *lkKey, *lkSecret)
	api := &API{store: store, lk: lk, presence: lk, resolver: NewResolver(store, *resolverBase), lyricSource: NewLyrics(store, *resolverBase, *lyricsAgent), createKey: *createKey}
	mux := http.NewServeMux()
	api.Routes(mux)
	mux.HandleFunc("GET /api/clock", clockHandler)
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, 200, map[string]bool{"ok": true}) })
	if *static != "" {
		mux.Handle("/", appHandler(*static))
	}

	srv := &http.Server{Addr: *addr, Handler: isolate(mux), ReadHeaderTimeout: 10 * time.Second}
	log.Printf("ShmeeJay room server on http://%s (LiveKit %s)", *addr, *lkURL)
	log.Fatal(srv.ListenAndServe())
}

// isolate adds the cross-origin isolation headers the DJ app needs for its
// SharedArrayBuffer deck clock.
func isolate(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cross-Origin-Opener-Policy", "same-origin")
		w.Header().Set("Cross-Origin-Embedder-Policy", "require-corp")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		h.ServeHTTP(w, r)
	})
}

// appHandler serves the built app: room links (/r/<slug>) get the listener
// page, files are served as they are, and anything else gets the DJ app.
func appHandler(dir string) http.Handler {
	files := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/r/") {
			http.ServeFile(w, r, filepath.Join(dir, "listen.html"))
			return
		}
		if r.URL.Path != "/" {
			if _, err := os.Stat(filepath.Join(dir, filepath.FromSlash(strings.TrimPrefix(r.URL.Path, "/")))); err == nil {
				if strings.HasPrefix(r.URL.Path, "/assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				}
				files.ServeHTTP(w, r)
				return
			}
		}
		http.ServeFile(w, r, filepath.Join(dir, "index.html"))
	})
}
