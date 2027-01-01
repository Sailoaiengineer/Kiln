import { defineConfig } from 'vite';
import { vscodeCss } from './vite.vscode-css.js';
import { kilnMonarch } from './vite.monarch.js';
// Relative base so the build works when served by the Kiln server or any static host.
// Dev: the Kiln server runs on :8787 and Vite proxies API, WebSocket and preview traffic to it.
const target = process.env.KILN_SERVER ?? 'http://localhost:8787';
export default defineConfig({
  base: './',
  // y-monaco deep-imports editor.api.js, which monaco 0.58's export map no longer resolves; share the main instance.
  resolve: { alias: [{ find: /^monaco-editor\/esm\/vs\/editor\/editor\.api(\.js)?$/, replacement: 'monaco-editor' }] },
  plugins: [vscodeCss, kilnMonarch],
  build: { target: 'es2022', chunkSizeWarningLimit: 15000 },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@codingame/monaco-vscode-api', '@codingame/monaco-vscode-editor-api', '@codingame/monaco-vscode-view-common-service-override', '@codingame/monaco-vscode-theme-defaults-default-extension'] },
  server: {
    proxy: {
      '/api': target,
      '/preview': target,
      '/ws': { target, ws: true },
      '/yjs': { target, ws: true },
    },
  },
});
