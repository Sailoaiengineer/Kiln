import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./workbench.css', import.meta.url), 'utf8');

test("VS Code's empty-editor logo is hidden, so only the Kiln flame shows", () => {
  assert.match(css, /\.monaco-workbench \.editor-group-watermark \.letterpress\s*\{\s*display:\s*none\s*!important;\s*\}/);
});
