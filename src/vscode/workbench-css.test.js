import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./workbench.css', import.meta.url), 'utf8');

test("VS Code's empty-editor logo is hidden, so only the Kiln flame shows", () => {
  assert.match(css, /\.monaco-workbench \.editor-group-watermark \.letterpress\s*\{\s*display:\s*none\s*!important;\s*\}/);
});

test("extension webviews are drawn above Kiln's editor host (z-index 1), so Claude Code's view is not blank", () => {
  assert.match(css, /#vs-root > div:not\(\[class\]\)\[style\*="pointer-events: none"\]\s*\{\s*z-index:\s*10;\s*\}/);
  const kiln = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  const host = kiln.match(/\.editor-stage > \.monaco-host\s*\{[^}]*z-index:\s*(\d+)/);
  assert.ok(host && Number(host[1]) < 10, 'the webview layer must stay above .monaco-host');
});
