import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import type { Connect, Plugin } from 'vite';

// Room links (/r/<slug>?t=...) open the listener page.
const roomLinks: Connect.NextHandleFunction = (req, _res, next) => {
  if (req.url?.startsWith('/r/')) req.url = '/listen.html';
  next();
};
const roomLinksPlugin: Plugin = {
  name: 'shmeejay-room-links',
  configureServer: (server) => void server.middlewares.use(roomLinks),
  configurePreviewServer: (server) => void server.middlewares.use(roomLinks),
};

// The room server (server/, Go) answers /api, including the clock WebSocket.
const roomServer = process.env.SHMEEJAY_ROOM_SERVER ?? 'http://127.0.0.1:8787';
const proxy = { '/api': { target: roomServer, ws: true, changeOrigin: false } };

// The deck clock lives in a SharedArrayBuffer, which browsers only allow on
// cross-origin isolated pages. These two headers turn isolation on.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [react(), roomLinksPlugin],
  server: { headers: isolation, port: 5173, proxy },
  preview: { headers: isolation, port: 4173, proxy },
  worker: { format: 'es' },
  // ffmpeg.wasm starts its own worker from a relative URL; pre-bundling would break that path.
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'] },
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: { input: { main: 'index.html', listen: 'listen.html' } },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
