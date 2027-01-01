// main.js needs Electron, so these read its source. They keep two quit fixes from coming undone:
// - VS Code's page vetoes unload while changes are unsaved; without a will-prevent-unload handler Electron cancels the
//   close or quit silently (the X button did nothing).
// - The local server closes in will-quit, after every window has closed. In before-quit, a window that refused to close
//   stayed open on a dead server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');

test('the app window asks before losing unsaved changes instead of silently refusing to close', () => {
  assert.match(main, /webContents\.on\('will-prevent-unload'/);
});

test('the local server is closed in will-quit, not before-quit, and the updater waits for it', () => {
  const willQuit = main.indexOf("app.on('will-quit'");
  assert.ok(willQuit > 0, 'no will-quit handler');
  assert.ok(main.indexOf('localServer?.close()', willQuit) > willQuit);
  assert.doesNotMatch(main, /app\.on\('before-quit'/);
  assert.match(main, /afterQuit: \(fn\) => afterQuit\.push\(fn\)/);
});
