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

// Auto-update: installed apps find updates in the public Kiln repo's releases, never with a token.
test('publishing goes to the public Kiln repo as a published release, and the release scripts publish', () => {
  assert.deepEqual(build.publish, { provider: 'github', owner: 'Sailoaiengineer', repo: 'Kiln', releaseType: 'release' });
  assert.ok(build.files.includes('updater.js'), 'updater.js is in the app');
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  for (const os of ['mac', 'win', 'linux']) {
    assert.match(pkg.scripts[`release:${os}`], /electron-builder .*--publish always/);
  }
  for (const script of Object.values(pkg.scripts).filter((s) => s.includes('electron-builder'))) {
    assert.ok(!/GH_TOKEN|ghp_|github_pat_/.test(script), 'no token in a script');
  }
});

test('the NSIS installer keeps the assisted flow that auto-update relies on', () => {
  assert.equal(build.nsis.oneClick, false);
  assert.equal(build.nsis.allowToChangeInstallationDirectory, true);
});
