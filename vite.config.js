import { defineConfig } from 'vite';
// Relative base so the build works when served by the Kiln server or any static host.
// Dev: the Kiln server runs on :8787 and Vite proxies API, WebSocket and preview traffic to it.
const target = process.env.KILN_SERVER ?? 'http://localhost:8787';
export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 4000 },
  server: {
    proxy: {
      '/api': target,
      '/preview': target,
      '/ws': { target, ws: true },
      '/yjs': { target, ws: true },
    },
  },
});
