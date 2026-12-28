import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createUpdater } from '../updater.js';

// A stand-in for electron-updater's autoUpdater: the same events and methods, scripted by each test.
// Like the real one, a failed check or download emits 'error' and then rejects.
function fakeUpdater({ check = async () => null, download = async () => null } = {}) {
  const u = new EventEmitter();
  u.checks = 0;
  u.installs = 0;
  const failing = (fn) => async () => {
    try {
      return await fn();
    } catch (err) {
      u.emit('error', err);
      throw err;
    }
  };
  u.checkForUpdates = failing(async () => {
    u.checks++;
    return check();
  });
  u.downloadUpdate = failing(download);
  u.quitAndInstall = () => {
    u.installs++;
  };
  return u;
}

const WIN = { packaged: true, platform: 'win32' };

test('configures electron-updater for explicit downloads and no downgrade or prerelease', () => {
  const u = fakeUpdater();
  createUpdater({ updater: u, ...WIN });
  assert.equal(u.autoDownload, false);
  assert.equal(u.autoInstallOnAppQuit, true);
  assert.equal(u.allowDowngrade, false);
  assert.equal(u.allowPrerelease, false);
});

test('updates are enabled only in packaged builds, and on Linux only as an AppImage', () => {
  const on = (opts) => createUpdater({ updater: fakeUpdater(), ...opts }).enabled;
  assert.equal(on({ packaged: false, platform: 'win32' }), false);
  assert.equal(on({ packaged: false, platform: 'linux', appImage: '/x.AppImage' }), false);
  assert.equal(on({ packaged: true, platform: 'darwin' }), true);
  assert.equal(on({ packaged: true, platform: 'win32' }), true);
  assert.equal(on({ packaged: true, platform: 'linux' }), false, 'a deb or unpacked install cannot update itself');
  assert.equal(on({ packaged: true, platform: 'linux', appImage: '/home/u/Kiln.AppImage' }), true);
});

test('start checks once about 10 s later and then every 4 hours, and only once', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const u = fakeUpdater();
  const updater = createUpdater({ updater: u, ...WIN });
  updater.start();
  updater.start();
  t.mock.timers.tick(9_999);
  assert.equal(u.checks, 0);
  t.mock.timers.tick(1);
  assert.equal(u.checks, 1);
  t.mock.timers.tick(4 * 60 * 60e3);
  assert.equal(u.checks, 2);
});

test('start does nothing when updates are not enabled', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const u = fakeUpdater();
  createUpdater({ updater: u, packaged: false, platform: 'win32' }).start();
  t.mock.timers.tick(5 * 60 * 60e3);
  assert.equal(u.checks, 0);
});

test('a background check that fails is only logged and leaves the state idle', async () => {
  const logged = [];
  const u = fakeUpdater({ check: async () => { throw new Error('offline'); } });
  const updater = createUpdater({ updater: u, ...WIN, log: (...a) => logged.push(a.join(' ')) });
  const s = await updater.check();
  assert.deepEqual(s, { status: 'idle', version: null, percent: null, message: null });
  assert.ok(logged.some((line) => line.includes('offline')));
});

test('a check the user asked for that fails shows status error', async () => {
  const u = fakeUpdater({ check: async () => { throw new Error('offline'); } });
  const s = await createUpdater({ updater: u, ...WIN }).check({ manual: true });
  assert.equal(s.status, 'error');
  assert.equal(s.message, 'offline');
});

test('an available update is reported, and the state is sent on each change', async () => {
  const seen = [];
  const u = fakeUpdater({ check: async () => { u.emit('update-available', { version: '0.5.0' }); return null; } });
  const updater = createUpdater({ updater: u, ...WIN, notify: (s) => seen.push(s.status) });
  await updater.check();
  assert.equal(updater.state.status, 'available');
  assert.equal(updater.state.version, '0.5.0');
  assert.deepEqual(seen, ['available']);
});

test('download reports progress and ends ready, and nothing installs until install()', async () => {
  const u = fakeUpdater({
    check: async () => { u.emit('update-available', { version: '0.5.0' }); return null; },
    download: async () => {
      u.emit('download-progress', { percent: 42.6 });
      u.emit('update-downloaded', { version: '0.5.0' });
      return [];
    },
  });
  const updater = createUpdater({ updater: u, ...WIN });
  await updater.check();
  const s = await updater.download();
  assert.deepEqual(s, { status: 'ready', version: '0.5.0', percent: 100, message: null });
  assert.equal(u.installs, 0);
  assert.equal(updater.install(), true);
  assert.equal(u.installs, 1);
});

test('a failed download shows an error, and Update can retry it', async () => {
  let attempts = 0;
  const u = fakeUpdater({
    check: async () => { u.emit('update-available', { version: '0.5.0' }); return null; },
    download: async () => {
      attempts++;
      if (attempts === 1) throw new Error('connection reset');
      u.emit('update-downloaded', { version: '0.5.0' });
      return [];
    },
  });
  const updater = createUpdater({ updater: u, ...WIN });
  await updater.check();
  assert.equal((await updater.download()).status, 'error');
  assert.equal(updater.state.message, 'connection reset');
  assert.equal(updater.state.version, '0.5.0', 'the version is kept for the retry');
  assert.equal((await updater.download()).status, 'ready');
});

test('download and install do nothing unless an update is available or ready', async () => {
  const u = fakeUpdater();
  const updater = createUpdater({ updater: u, ...WIN });
  assert.equal((await updater.download()).status, 'idle');
  assert.equal(updater.install(), false);
  assert.equal(u.installs, 0);
});

test('a ready update is not checked again, and a stray update-available does not undo it', async () => {
  const u = fakeUpdater({
    check: async () => { u.emit('update-available', { version: '0.5.0' }); return null; },
    download: async () => { u.emit('update-downloaded', { version: '0.5.0' }); return []; },
  });
  const updater = createUpdater({ updater: u, ...WIN });
  await updater.check();
  await updater.download();
  await updater.check();
  assert.equal(u.checks, 1, 'no check runs while an update is ready');
  u.emit('update-available', { version: '0.6.0' });
  assert.equal(updater.state.status, 'ready');
});

test('Try again after a failed check runs the check again', async () => {
  let offline = true;
  const u = fakeUpdater({ check: async () => { if (offline) throw new Error('offline'); u.emit('update-not-available'); } });
  const up = createUpdater({ updater: u, ...WIN });
  assert.equal((await up.check({ manual: true })).status, 'error');
  offline = false;
  assert.equal((await up.download()).status, 'idle');
});
