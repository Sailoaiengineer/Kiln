import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addServer, defaults, loadSettings, MAX_SERVERS, removeServer, saveSettings, validateServerUrl,
} from '../settings.js';

async function tempDir() {
  return mkdtemp(join(tmpdir(), 'kiln-settings-'));
}

test('defaults has the documented shape', () => {
  assert.deepEqual(defaults(), {
    mode: 'local',
    servers: [],
    activeServer: null,
    localPort: null,
    window: { x: null, y: null, width: 1280, height: 800, maximized: false },
    updates: { autoCheck: true, lastCheck: null, skipVersion: null },
  });
});

test('updates settings keep valid values and fall back to defaults otherwise', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'settings.json');
    const cases = [
      [undefined, { autoCheck: true, lastCheck: null, skipVersion: null }],
      [{ autoCheck: false, lastCheck: 1700000000000.4, skipVersion: '1.2.3-beta.1' }, { autoCheck: false, lastCheck: 1700000000000, skipVersion: '1.2.3-beta.1' }],
      [{ autoCheck: 'no', lastCheck: -5, skipVersion: 'latest' }, { autoCheck: true, lastCheck: null, skipVersion: null }],
      [[1, 2], { autoCheck: true, lastCheck: null, skipVersion: null }],
    ];
    for (const [raw, want] of cases) {
      await writeFile(file, JSON.stringify({ updates: raw }));
      assert.deepEqual((await loadSettings(file)).updates, want, JSON.stringify(raw));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('localPort is kept when it is a usable port, and dropped otherwise', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'settings.json');
    for (const [raw, want] of [[49152, 49152], [1023, null], [0, null], [65536, null], [8.5, null], ['8787', null], [null, null]]) {
      await writeFile(file, JSON.stringify({ localPort: raw }));
      assert.equal((await loadSettings(file)).localPort, want, String(raw));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('save then load round-trips every field', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'settings.json');
    const s = defaults();
    s.mode = 'remote';
    addServer(s, { name: 'Team', url: 'https://kiln.example.com/' });
    addServer(s, { name: 'Laptop', url: 'http://localhost:8787' });
    s.activeServer = 'https://kiln.example.com';
    s.window = { x: 40, y: -12, width: 1600, height: 900, maximized: true };
    await saveSettings(file, s);
    assert.deepEqual(await loadSettings(file), s);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('missing file loads as defaults', async () => {
  const dir = await tempDir();
  try {
    assert.deepEqual(await loadSettings(join(dir, 'nope.json')), defaults());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('corrupt file loads as defaults and is kept as .bak', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'settings.json');
    await writeFile(file, '{"mode": "remote", "servers": [');
    assert.deepEqual(await loadSettings(file), defaults());
    assert.equal(await readFile(`${file}.bak`, 'utf8'), '{"mode": "remote", "servers": [');
    await assert.rejects(stat(file), { code: 'ENOENT' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a JSON value that is not an object counts as corrupt', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'settings.json');
    await writeFile(file, '[1, 2, 3]');
    assert.deepEqual(await loadSettings(file), defaults());
    await stat(`${file}.bak`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('invalid entries are dropped and sizes are clamped on load', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'settings.json');
    await writeFile(file, JSON.stringify({
      mode: 'bogus',
      servers: [
        { name: 'Good', url: 'https://kiln.example.com' },
        { name: 'Plain http', url: 'http://kiln.example.com' },
        { name: 'Creds', url: 'https://u:p@kiln.example.com' },
        { name: '', url: 'https://empty-name.example.com' },
        { name: 'Dup', url: 'https://kiln.example.com/' },
        'not an object',
      ],
      activeServer: 'https://other.example.com',
      window: { x: 1.5, y: 'left', width: 10, height: 99999, maximized: 'yes' },
    }));
    const s = await loadSettings(file);
    assert.equal(s.mode, 'local');
    assert.deepEqual(s.servers, [{ name: 'Good', url: 'https://kiln.example.com' }]);
    assert.equal(s.activeServer, null);
    assert.deepEqual(s.window, { x: null, y: null, width: 480, height: 10000, maximized: false });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('saved file is mode 0600 and no temp file is left behind', { skip: process.platform === 'win32' }, async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'settings.json');
    await saveSettings(file, defaults());
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(dir), ['settings.json']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('validateServerUrl accepts https, and http only for loopback hosts', () => {
  const ok = [
    ['https://kiln.example.com', 'https://kiln.example.com'],
    ['https://kiln.example.com/', 'https://kiln.example.com'],
    ['https://kiln.example.com:8443', 'https://kiln.example.com:8443'],
    ['HTTPS://Kiln.Example.com', 'https://kiln.example.com'],
    ['  https://kiln.example.com  ', 'https://kiln.example.com'],
    ['https://localhost:8787', 'https://localhost:8787'],
    ['http://localhost:8787', 'http://localhost:8787'],
    ['http://127.0.0.1:8787/', 'http://127.0.0.1:8787'],
    ['http://[::1]:8787', 'http://[::1]:8787'],
  ];
  for (const [input, expected] of ok) assert.equal(validateServerUrl(input), expected, input);
});

test('validateServerUrl rejects everything else with a user-facing message', () => {
  const bad = [
    'http://kiln.example.com',
    'http://192.168.1.20:8787',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,hi',
    'ftp://kiln.example.com',
    'https://user:pass@kiln.example.com',
    'https://user@kiln.example.com',
    'https://kiln.example.com/team',
    'https://kiln.example.com/?x=1',
    'https://kiln.example.com/#top',
    'not a url',
    'https://',
    '',
    '   ',
    null,
    42,
  ];
  for (const input of bad) {
    assert.throws(() => validateServerUrl(input), (e) => e instanceof Error && e.message.length > 0, String(input));
  }
});

test('addServer validates name and url, rejects duplicates and the 21st server', () => {
  const s = defaults();
  addServer(s, { name: '  Team  ', url: 'https://kiln.example.com/' });
  assert.deepEqual(s.servers, [{ name: 'Team', url: 'https://kiln.example.com' }]);
  assert.throws(() => addServer(s, { name: 'Again', url: 'https://kiln.example.com' }), /already saved/);
  assert.throws(() => addServer(s, { name: 'x'.repeat(61), url: 'https://a.example.com' }), /1 to 60/);
  assert.throws(() => addServer(s, { name: '   ', url: 'https://a.example.com' }), /1 to 60/);
  assert.throws(() => addServer(s, { name: 'Tab\tname', url: 'https://a.example.com' }), /control/);
  assert.throws(() => addServer(s, { name: 'Bad', url: 'http://a.example.com' }), /only for localhost/);
  addServer(s, { name: 'x'.repeat(60), url: 'https://long.example.com' });
  assert.equal(s.servers.at(-1).name.length, 60);
  for (let i = s.servers.length; i < MAX_SERVERS; i++) addServer(s, { name: `S${i}`, url: `https://s${i}.example.com` });
  assert.equal(s.servers.length, MAX_SERVERS);
  assert.throws(() => addServer(s, { name: 'One too many', url: 'https://extra.example.com' }), /up to 20/);
});

test('removeServer drops the entry and clears activeServer when it was that server', () => {
  const s = defaults();
  addServer(s, { name: 'A', url: 'https://a.example.com' });
  addServer(s, { name: 'B', url: 'https://b.example.com' });
  s.activeServer = 'https://a.example.com';
  removeServer(s, 'https://a.example.com/');
  assert.deepEqual(s.servers, [{ name: 'B', url: 'https://b.example.com' }]);
  assert.equal(s.activeServer, null);
  assert.throws(() => removeServer(s, 'javascript:alert(1)'), /Only https/);
});
