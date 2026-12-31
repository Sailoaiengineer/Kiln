// Build of Kiln as a self-contained Claude app artifact: the client plus Kiln's own server running in the page.
// node:* imports of the server resolve to browser shims in browser/shims.
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
const shim = (f) => fileURLToPath(new URL('./browser/shims/' + f, import.meta.url));
export default defineConfig({
  base: './',
  resolve: {
    dedupe: ['yjs', 'lib0', 'y-protocols'],
    alias: [
      { find: /^monaco-editor\/esm\/vs\/editor\/editor\.api(\.js)?$/, replacement: 'monaco-editor' },
      { find: 'node:sqlite', replacement: shim('sqlite.js') },
      { find: 'node:crypto', replacement: shim('crypto.js') },
      { find: 'node:util', replacement: shim('util.js') },
      { find: /^node:fs\/promises$/, replacement: shim('fs.js') },
      { find: /^node:fs$/, replacement: shim('fs.js') },
      { find: 'node:stream/promises', replacement: shim('stream-promises.js') },
      { find: 'node:path', replacement: 'path-browserify' },
      { find: /^node:(child_process|os|http|string_decoder|perf_hooks|vm)$/, replacement: shim('stubs.js') },
      { find: /^ws$/, replacement: shim('ws.js') },
    ],
  },
  define: { 'process.env.NODE_ENV': '"development"' },
  plugins: [{
    // This page never has the desktop app's extension engine, so VS Code's editor (15 MB) stays out of it.
    name: 'kiln-no-vscode', enforce: 'pre',
    resolveId(source) { if (source === './workbench.js') return '\0no-workbench'; },
    load(id) { if (id === '\0no-workbench') return 'export const start = null;'; },
  }, {
    // Node timers have unref(); browser timers are numbers.
    name: 'kiln-unref',
    transform(code, id) { if (id.includes('/server/') && code.includes('.unref()')) return code.replaceAll('.unref()', '.unref?.()'); },
  }, {
    // The app's only AI source is Claude, reached through the server's Ollama slot (browser/claude-ai.js). Provider APIs
    // are unreachable from an artifact page, so their key forms are hidden.
    name: 'kiln-claude-labels',
    transform(code, id) {
      if (id.endsWith('/src/ai/model-catalog.js')) return code
        .replace(/export const PROVIDERS = \[[\s\S]*?\];/, "export const PROVIDERS = [['ollama', 'Claude (built into the app)']];")
        .replace('`${m.id} · Local model, no cost`', "'Claude · uses the Claude plan of whoever is signed in'");
      if (id.endsWith('/server/modules/ai/index.js') || id.endsWith('/server/modules/ai/providers.js')) return code.replace("ollama: 'Ollama' }", "ollama: 'Claude' }");
    },
  }],
  build: { outDir: 'dist-app', target: 'es2022', chunkSizeWarningLimit: 8000, rollupOptions: { input: 'app.html' } },
  worker: { format: 'es' },
});
