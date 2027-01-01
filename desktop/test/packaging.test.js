import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The electron-builder config must keep tests, data, databases and screenshots out of the installer.
const { build } = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));

const TEST_FILE = /\.test\.js$/;
const TEST_DIR = /(^|\/)tests?\/\*\*$/;
const DATA_DIR = /(^|\/)data\/\*\*$/;
const DB_FILE = /\.db(-\*)?$/;
const SCREENSHOTS = /(^|\/)screenshots\/\*\*$/;

// The exclusion patterns of a filter: the entries that start with "!", without the "!".
const excluded = (filter) => (filter ?? []).filter((p) => p.startsWith('!')).map((p) => p.slice(1));
const excludes = (filter, re) => excluded(filter).some((p) => re.test(p));

test('files (what goes into the app) names no tests, data, databases or screenshots', () => {
  const bad = /\.test\.js$|(^|\/)tests?(\/|$)|(^|\/)data(\/|$)|\.db(-|$)|screenshots/;
  assert.deepEqual((build.files ?? []).filter((p) => bad.test(p)), []);
});

// Top-level extraResources plus the per-platform ones, which electron-builder adds to them.
const allExtraResources = [...build.extraResources, ...['mac', 'win', 'linux'].flatMap((os) => build[os]?.extraResources ?? [])];

test('every extraResources filter excludes *.test.js and test/ folders', () => {
  for (const r of allExtraResources) {
    assert.ok(excludes(r.filter, TEST_FILE), `${r.from} does not exclude *.test.js`);
    assert.ok(excludes(r.filter, TEST_DIR), `${r.from} does not exclude test/**`);
  }
});

test('the server resource also excludes data/, databases and screenshots', () => {
  const server = build.extraResources.find((r) => r.from === '../server');
  assert.ok(server, 'no extraResources entry for ../server');
  assert.ok(excludes(server.filter, DATA_DIR), 'server does not exclude data/**');
  assert.ok(excludes(server.filter, DB_FILE), 'server does not exclude *.db');
  assert.ok(excludes(server.filter, SCREENSHOTS), 'server does not exclude screenshots');
});

test('the Windows build ships the extension engine in resources/engine, where main.js looks for it', () => {
  const engine = (build.win?.extraResources ?? []).find((r) => r.from === 'engine');
  assert.ok(engine, 'no win.extraResources entry for engine');
  assert.equal(engine.to, 'engine');
  assert.ok(engine.filter.includes('**/*'), 'the engine filter must include the whole folder');
  const main = readFileSync(fileURLToPath(new URL('../main.js', import.meta.url)), 'utf8');
  assert.match(main, /join\(process\.resourcesPath, 'engine'\)/);
});

// electron-builder packs only the files listed, so a module main.js imports but the list leaves out breaks the installed app.
test('files lists every local module main.js imports', () => {
  const main = readFileSync(fileURLToPath(new URL('../main.js', import.meta.url)), 'utf8');
  const local = [...main.matchAll(/from '\.\/([^']+)'/g)].map((m) => m[1]);
  assert.ok(local.includes('diagnostics.js'));
  for (const f of local) assert.ok(build.files.includes(f), `${f} is imported by main.js but not in build.files`);
});

// electron-builder's copy filter always drops a node_modules folder at the top of an extraResources source,
// whatever the filter says (app-builder-lib util/filter.js). The engine cannot start without it, so it needs its own entry.
test('the Windows build also ships the engine\'s own node_modules', () => {
  const mods = (build.win?.extraResources ?? []).find((r) => r.from === 'engine/node_modules');
  assert.ok(mods, 'no win.extraResources entry for engine/node_modules');
  assert.equal(mods.to, 'engine/node_modules');
  assert.ok(mods.filter.includes('**/*'), 'the engine\'s node_modules filter must include the whole folder');
});

// The Linux launcher takes the files a file manager passes (%F), and claims the text and folder types Kiln opens.
test('linux launcher takes %F and claims text, folder and code types', () => {
  assert.deepEqual(build.linux.executableArgs, ['%F']);
  assert.equal(build.linux.desktop, undefined, 'desktop.entry.Exec is refused by electron-builder; use executableArgs');
  for (const t of ['text/plain', 'inode/directory', 'text/javascript', 'text/x-python']) {
    assert.ok(build.linux.mimeTypes.includes(t), `linux.mimeTypes lacks ${t}`);
  }
});
