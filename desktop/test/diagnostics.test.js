import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { fileLog, redact, watchApp, watchFrames, watchWindow } from '../diagnostics.js';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('watchApp logs every way the app and its helper processes go away', () => {
  const app = new EventEmitter(), proc = new EventEmitter(), logs = [];
  watchApp(app, (...a) => logs.push(a.join(' ')), proc);
  app.emit('window-all-closed');
  app.emit('before-quit', {});
  app.emit('will-quit', {});
  app.emit('quit', {}, 0);
  app.emit('render-process-gone', {}, { getURL: () => 'http://127.0.0.1:5123/#tkn=secret' }, { reason: 'crashed', exitCode: -1073741819 });
  app.emit('render-process-gone', {}, { getURL: () => { throw new Error('destroyed'); } }, { reason: 'oom', exitCode: 1 });
  app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed', exitCode: 3 });
  proc.emit('exit', 0);
  assert.deepEqual(logs, [
    'diag: all windows closed', 'diag: before-quit', 'diag: will-quit', 'diag: quit, exit code 0',
    'diag: renderer gone: crashed exit code -1073741819 url http://127.0.0.1:5123',
    'diag: renderer gone: oom exit code 1 url ',
    'diag: child process gone: GPU  crashed exit code 3',
    'diag: process exit, code 0',
  ]);
  assert.ok(!logs.join().includes('secret'), 'no hash or query in the log');
});

test('watchWindow logs closing, hangs and full page loads, without hashes or queries', () => {
  const win = new EventEmitter(), logs = [];
  win.webContents = new EventEmitter();
  watchWindow(win, 'app', (...a) => logs.push(a.join(' ')));
  win.emit('close', {});
  win.emit('unresponsive');
  win.emit('responsive');
  win.webContents.emit('did-start-navigation', { url: 'http://127.0.0.1:5123/p?invite=abc#code', isMainFrame: true, isSameDocument: false });
  win.webContents.emit('did-start-navigation', { url: 'http://127.0.0.1:5123/#ext', isMainFrame: true, isSameDocument: true }); // hash change: not logged
  win.webContents.emit('did-start-navigation', { url: 'https://open-vsx.org/x', isMainFrame: false, isSameDocument: false }); // a frame: not logged
  win.webContents.emit('did-start-navigation', { url: 'file:///C:/Users/x/picker/index.html', isMainFrame: true, isSameDocument: false });
  win.webContents.emit('destroyed');
  win.emit('closed');
  assert.deepEqual(logs, [
    'diag: app window closing', 'diag: app window not responding', 'diag: app window responding again',
    'diag: app page loading http://127.0.0.1:5123/p', 'diag: app page loading file:', 'diag: app page destroyed', 'diag: app window closed',
  ]);
});

test('watchFrames logs a webview frame that failed, and console errors from any frame, once each and without tokens', () => {
  const wc = new EventEmitter(), logs = [];
  wc.getURL = () => 'http://127.0.0.1:5123/';
  watchFrames(wc, 'app', (...a) => logs.push(a.join(' ')));
  wc.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://127.0.0.1:5123/assets/index-x.html?id=1', false); // aborted: not logged
  wc.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:5123/', true); // main frame: main.js logs that
  wc.emit('did-fail-load', {}, -27, 'ERR_BLOCKED_BY_RESPONSE', 'http://127.0.0.1:5123/assets/index-x.html?id=1&tkn=s3', false);
  const frame = { url: 'http://127.0.0.1:5123/assets/index-x.html?id=1' };
  wc.emit('console-message', { level: 'error', message: 'Error loading webview: Could not register service workers', sourceId: 'http://127.0.0.1:5123/assets/index-x.html?x', lineNumber: 260, frame });
  wc.emit('console-message', { level: 'error', message: 'Error loading webview: Could not register service workers', sourceId: 'http://127.0.0.1:5123/assets/index-x.html?x', lineNumber: 260, frame });
  wc.emit('console-message', { level: 'info', message: 'fine', sourceId: '', lineNumber: 1 });
  wc.emit('console-message', {}, 3, "Refused to frame 'x' because of CSP. tkn=abc", 7, 'http://127.0.0.1:5123/assets/w.js'); // older Electron
  assert.deepEqual(logs, [
    'diag: app frame failed to load: -27 ERR_BLOCKED_BY_RESPONSE http://127.0.0.1:5123/assets/index-x.html',
    'diag: app console error: Error loading webview: Could not register service workers (http://127.0.0.1:5123/assets/index-x.html:260) [frame http://127.0.0.1:5123/assets/index-x.html]',
    "diag: app console error: Refused to frame 'x' because of CSP. tkn=… (http://127.0.0.1:5123/assets/w.js:7)",
  ]);
});

test('watchFrames stops after its limit', () => {
  const wc = new EventEmitter(), logs = [];
  watchFrames(wc, 'app', (...a) => logs.push(a.join(' ')));
  for (let i = 0; i < 400; i++) wc.emit('console-message', { level: 'error', message: 'e' + i });
  assert.equal(logs.length, 301);
  assert.equal(logs.at(-1), 'diag: app page: more errors not logged');
});

test('fileLog appends timestamped, redacted lines to main.log and keeps one old file', () => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'kiln-log-'));
  const logsDir = join(dir, 'logs');
  const log = fileLog(() => logsDir, { fs, join, max: 200, now: () => new Date('2027-01-01T00:00:00Z') });
  log('engine started', 'http://127.0.0.1:1/x?tkn=secret', { a: 1 });
  log(new Error('boom'));
  const text = fs.readFileSync(join(logsDir, 'main.log'), 'utf8');
  assert.match(text, /^2027-01-01T00:00:00.000Z engine started http:\/\/127.0.0.1:1\/x\?tkn=… \{"a":1\}\n/);
  assert.match(text, /Error: boom/);
  assert.ok(!text.includes('secret'));
  for (let i = 0; i < 10; i++) log('line ' + i);
  assert.ok(fs.existsSync(join(logsDir, 'main.old.log')), 'rotated past max');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('fileLog never throws, even when the folder cannot be made', () => {
  const log = fileLog(() => { throw new Error('no userData'); }, { fs, join });
  assert.doesNotThrow(() => { log('a'); log('b'); });
  assert.equal(redact('x?token=1&tkn=2#code=3'), 'x?token=…&tkn=…#code=…');
});
