import { defineConfig } from 'vite';
// Relative base so the build works when served by the Kiln server or any static host.
// Dev: the Kiln server runs on :8787 and Vite proxies API, WebSocket and preview traffic to it.
const target = process.env.KILN_SERVER ?? 'http://localhost:8787';
export default defineConfig({
  base: './',
  // y-monaco deep-imports editor.api.js, which monaco 0.58's export map no longer resolves; share the main instance.
  resolve: { alias: [{ find: /^monaco-editor\/esm\/vs\/editor\/editor\.api(\.js)?$/, replacement: 'monaco-editor' }] },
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
