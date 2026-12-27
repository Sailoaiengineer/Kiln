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

test('every extraResources filter excludes *.test.js and test/ folders', () => {
  for (const r of build.extraResources) {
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

// The Linux launcher takes the files a file manager passes (%F), and claims the text and folder types Kiln opens.
test('linux launcher takes %F and claims text, folder and code types', () => {
  assert.deepEqual(build.linux.executableArgs, ['%F']);
  assert.equal(build.linux.desktop, undefined, 'desktop.entry.Exec is refused by electron-builder; use executableArgs');
  for (const t of ['text/plain', 'inode/directory', 'text/javascript', 'text/x-python']) {
    assert.ok(build.linux.mimeTypes.includes(t), `linux.mimeTypes lacks ${t}`);
  }
});
