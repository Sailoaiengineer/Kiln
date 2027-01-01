import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { watchApp, watchWindow } from '../diagnostics.js';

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
