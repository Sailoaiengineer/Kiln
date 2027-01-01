import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareVersions, createUpdater, DAY_MS, downloadVerified, DOWNLOAD_HOSTS, fetchAllowed, findUpdate, INSTALLER_ARGS,
  isAllowedUrl, isNewer, launchInstaller, parseLatestYml, parseVersion, planFromRelease, repoFromAppUpdateYml, repoFromPackage, selectInstaller,
  sha512Base64, sha512Matches, shouldAutoCheck, FALLBACK_REPO, latestReleaseApiUrl,
} from '../updater.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const INSTALLER = Buffer.from('MZ fake Kiln installer bytes '.repeat(1000));
const SHA = sha512Base64(INSTALLER);
const REPO = { owner: 'saileshrajaram1-cmyk', repo: 'Kiln-1' };
const yml = (version = '0.5.0', { sha = SHA, size = INSTALLER.length, name = `Kiln-Setup-${version}.exe` } = {}) => `version: ${version}
files:
  - url: ${name}
    sha512: ${sha}
    size: ${size}
path: ${name}
sha512: ${sha}
sha2: 0123abcd
releaseDate: '2027-01-02T10:00:00.000Z'
`;

test('parseVersion and compareVersions follow semver, pre-releases included', () => {
  assert.deepEqual(parseVersion('v1.2.3-beta.1+build.5'), { major: 1, minor: 2, patch: 3, pre: ['beta', '1'] });
  assert.equal(parseVersion('1.2'), null);
  assert.equal(parseVersion('01.2.3'), null);
  const ordered = ['0.9.9', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '1.10.0', '2.0.0'];
  for (let i = 0; i < ordered.length; i++) {
    for (let j = 0; j < ordered.length; j++) {
      assert.equal(compareVersions(ordered[i], ordered[j]), Math.sign(i - j), `${ordered[i]} vs ${ordered[j]}`);
    }
  }
  assert.equal(compareVersions('1.0.0+a', '1.0.0+b'), 0);
  assert.throws(() => compareVersions('nope', '1.0.0'));
});

test('isNewer ignores pre-releases unless allowed, and bad versions', () => {
  assert.equal(isNewer('0.5.0', '0.4.0'), true);
  assert.equal(isNewer('0.4.0', '0.4.0'), false);
  assert.equal(isNewer('0.3.9', '0.4.0'), false);
  assert.equal(isNewer('0.5.0-beta.1', '0.4.0'), false);
  assert.equal(isNewer('0.5.0-beta.1', '0.4.0', { allowPrerelease: true }), true);
  assert.equal(isNewer('0.4.0', '0.4.0-beta.3'), true);
  assert.equal(isNewer('garbage', '0.4.0'), false);
  assert.equal(isNewer('0.5.0', 'garbage'), false);
});

test('parseLatestYml reads what electron-builder writes', () => {
  const info = parseLatestYml(yml('1.2.3').replace(/\n/g, '\r\n'));
  assert.equal(info.version, '1.2.3');
  assert.equal(info.path, 'Kiln-Setup-1.2.3.exe');
  assert.equal(info.releaseDate, '2027-01-02T10:00:00.000Z');
  assert.deepEqual(info.files, [{ url: 'Kiln-Setup-1.2.3.exe', sha512: SHA, size: INSTALLER.length }]);
  assert.throws(() => parseLatestYml('files:\n  - url: a.exe\n'), /no valid version/);
  assert.throws(() => parseLatestYml('version: 1.0.0\nfiles:\n    url: a.exe\n'), /does not start/);
  assert.throws(() => parseLatestYml(null));
  // quoted values and extra keys
  const q = parseLatestYml(`version: '2.0.0'\nfiles:\n  - url: "Kiln-Setup-2.0.0.exe"\n    sha512: ${SHA}\n    size: 10\n    blockMapSize: 5\npath: Kiln-Setup-2.0.0.exe\n`);
  assert.equal(q.version, '2.0.0');
  assert.equal(q.files[0].url, 'Kiln-Setup-2.0.0.exe');
  assert.equal(q.files[0].blockMapSize, '5');
});

test('selectInstaller picks the exe named by path and refuses unsafe names, hashes and sizes', () => {
  assert.deepEqual(selectInstaller(parseLatestYml(yml('1.0.0'))), { name: 'Kiln-Setup-1.0.0.exe', sha512: SHA, size: INSTALLER.length });
  const bad = (over) => selectInstaller(parseLatestYml(yml('1.0.0', over)));
  assert.throws(() => bad({ name: '../evil.exe' }), /no usable/);
  assert.throws(() => bad({ name: 'Kiln-Setup-1.0.0.zip' }), /no usable/);
  assert.throws(() => bad({ sha: 'abc' }), /sha512/);
  assert.throws(() => bad({ size: 0 }), /size/);
  assert.throws(() => bad({ size: 'big' }), /size/);
  assert.throws(() => selectInstaller({ files: [] }), /no usable/);
});

test('isAllowedUrl accepts only https on the listed hosts', () => {
  assert.equal(isAllowedUrl('https://github.com/o/r/releases/download/v1/a.exe', DOWNLOAD_HOSTS), true);
  assert.equal(isAllowedUrl('https://objects.githubusercontent.com/x', DOWNLOAD_HOSTS), true);
  assert.equal(isAllowedUrl('https://release-assets.githubusercontent.com/x', DOWNLOAD_HOSTS), true);
  assert.equal(isAllowedUrl('https://GitHub.com/x', DOWNLOAD_HOSTS), true);
  for (const url of ['http://github.com/x', 'https://github.com.evil.com/x', 'https://evil.com/github.com', 'https://user:pw@github.com/x', 'https://github.com:8443/x', 'file:///c:/x.exe', 'not a url', 'https://api.github.com/x']) {
    assert.equal(isAllowedUrl(url, DOWNLOAD_HOSTS), false, url);
  }
});

test('sha512Matches compares base64 digests and rejects malformed expectations', () => {
  assert.equal(sha512Matches(SHA, SHA), true);
  assert.equal(sha512Matches(sha512Base64('other'), SHA), false);
  assert.equal(sha512Matches(SHA, 'short'), false);
  assert.equal(sha512Matches(undefined, SHA), false);
});

test('repoFromPackage reads build.publish and falls back when missing or odd', () => {
  assert.deepEqual(repoFromPackage({ build: { publish: [{ provider: 's3' }, { provider: 'github', owner: 'a', repo: 'b' }] } }), { owner: 'a', repo: 'b' });
  assert.deepEqual(repoFromPackage({ build: { publish: { provider: 'github', owner: 'a', repo: 'b' } } }), { owner: 'a', repo: 'b' });
  assert.deepEqual(repoFromPackage({ build: { publish: { provider: 'github', owner: 'a/../x', repo: 'b' } } }), FALLBACK_REPO);
  assert.deepEqual(repoFromPackage(null), FALLBACK_REPO);
  assert.equal(latestReleaseApiUrl(REPO), 'https://api.github.com/repos/saileshrajaram1-cmyk/Kiln-1/releases/latest');
});

// electron-builder deletes "build" from the package.json it packs, so the installed app reads app-update.yml instead
// (written from build.publish into resources). This is the file's shape as serializeToYaml writes it.
test('repoFromAppUpdateYml reads the repo the installed app updates from', () => {
  const yml = 'owner: saileshrajaram1-cmyk\nrepo: Kiln-1\nprovider: github\nreleaseType: release\nupdaterCacheDirName: kiln-desktop-updater\n';
  assert.deepEqual(repoFromAppUpdateYml(yml), REPO);
  assert.deepEqual(repoFromAppUpdateYml(yml.replace(/\n/g, '\r\n')), REPO);
  assert.deepEqual(repoFromAppUpdateYml("owner: 'a'\nrepo: \"b\"\nprovider: github\n"), { owner: 'a', repo: 'b' });
  assert.equal(repoFromAppUpdateYml('provider: generic\nurl: https://example.com\n'), null);
  assert.equal(repoFromAppUpdateYml('owner: a/../x\nrepo: b\nprovider: github\n'), null);
  assert.equal(repoFromAppUpdateYml(undefined), null);
});

test('the fallback repo is the one build.publish names, so an app without app-update.yml still checks the right place', () => {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  assert.deepEqual(repoFromPackage(pkg), FALLBACK_REPO);
});

test('package.json publishes to the Kiln-1 repo, names the installer without spaces and never uploads from dist', () => {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  assert.deepEqual(repoFromPackage(pkg), REPO);
  assert.equal(pkg.build.nsis.artifactName, '${productName}-Setup-${version}.${ext}');
  for (const [name, cmd] of Object.entries(pkg.scripts)) {
    if (cmd.includes('electron-builder')) assert.match(cmd, /--publish never/, name);
  }
  assert.match(pkg.scripts['update:kiln'], /scripts\/update-kiln\.ps1/);
});

test('shouldAutoCheck: on, and at most once a day', () => {
  const now = 1_800_000_000_000;
  assert.equal(shouldAutoCheck({ autoCheck: true, lastCheck: null }, now), true);
  assert.equal(shouldAutoCheck({ autoCheck: true, lastCheck: now - DAY_MS + 1000 }, now), false);
  assert.equal(shouldAutoCheck({ autoCheck: true, lastCheck: now - DAY_MS }, now), true);
  assert.equal(shouldAutoCheck({ autoCheck: true, lastCheck: now + 5000 }, now), true);
  assert.equal(shouldAutoCheck({ autoCheck: false, lastCheck: null }, now), false);
  assert.equal(shouldAutoCheck(undefined, now), false);
});

const release = (version, extra = {}) => ({
  tag_name: `v${version}`,
  html_url: `https://github.com/${REPO.owner}/${REPO.repo}/releases/tag/v${version}`,
  draft: false,
  prerelease: false,
  assets: [
    { name: 'latest.yml', size: 300, browser_download_url: `https://github.com/${REPO.owner}/${REPO.repo}/releases/download/v${version}/latest.yml` },
    { name: `Kiln-Setup-${version}.exe`, size: INSTALLER.length, browser_download_url: `https://github.com/${REPO.owner}/${REPO.repo}/releases/download/v${version}/Kiln-Setup-${version}.exe` },
  ],
  ...extra,
});

test('planFromRelease matches latest.yml to the release asset', () => {
  const plan = planFromRelease(release('0.5.0'), parseLatestYml(yml('0.5.0')));
  assert.equal(plan.version, '0.5.0');
  assert.equal(plan.installer.url, release('0.5.0').assets[1].browser_download_url);
  assert.throws(() => planFromRelease(release('0.5.0', { prerelease: true }), parseLatestYml(yml('0.5.0'))), /pre-release/);
  assert.throws(() => planFromRelease(release('0.5.0', { assets: [] }), parseLatestYml(yml('0.5.0'))), /no file named/);
  const wrongSize = release('0.5.0');
  wrongSize.assets[1].size = 5;
  assert.throws(() => planFromRelease(wrongSize, parseLatestYml(yml('0.5.0'))), /bytes/);
  const elsewhere = release('0.5.0');
  elsewhere.assets[1].browser_download_url = 'https://evil.example/Kiln-Setup-0.5.0.exe';
  assert.throws(() => planFromRelease(elsewhere, parseLatestYml(yml('0.5.0'))), /not on github/);
});

// A fake fetch: routes by URL; GitHub downloads redirect to release-assets like the real site.
function fakeGitHub({ version = '0.5.0', ymlText = yml(version), installer = INSTALLER, apiStatus = 200, redirectTo = 'https://release-assets.githubusercontent.com/blob' } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    assert.equal(opts.redirect, 'manual');
    const u = new URL(url);
    if (u.hostname === 'api.github.com') {
      return apiStatus === 200 ? Response.json(release(version)) : new Response('{}', { status: apiStatus });
    }
    if (u.hostname === 'github.com') {
      return new Response(null, { status: 302, headers: { location: `${redirectTo}?f=${encodeURIComponent(u.pathname.split('/').pop())}` } });
    }
    const f = u.searchParams.get('f');
    if (f === 'latest.yml') return new Response(ymlText);
    return new Response(installer, { headers: { 'content-length': String(installer.length) } });
  };
  return { fetchImpl, calls };
}

test('fetchAllowed follows redirects only to allowed hosts', async () => {
  const { fetchImpl } = fakeGitHub({ redirectTo: 'https://evil.example/blob' });
  await assert.rejects(fetchAllowed('https://github.com/o/r/releases/download/v1/latest.yml', { hosts: DOWNLOAD_HOSTS, fetchImpl }), /Refusing to download from https:\/\/evil\.example/);
  await assert.rejects(fetchAllowed('http://github.com/x', { hosts: DOWNLOAD_HOSTS, fetchImpl }), /Refusing/);
  let n = 0;
  const loop = async () => { n++; return new Response(null, { status: 302, headers: { location: 'https://github.com/again' } }); };
  await assert.rejects(fetchAllowed('https://github.com/x', { hosts: DOWNLOAD_HOSTS, fetchImpl: loop }), /Too many redirects/);
  assert.equal(n, 6);
});

test('findUpdate reports a newer release and sends no credentials', async () => {
  const { fetchImpl, calls } = fakeGitHub();
  const found = await findUpdate({ repo: REPO, currentVersion: '0.4.0', fetchImpl });
  assert.equal(found.newer, true);
  assert.equal(found.version, '0.5.0');
  assert.equal(found.current, '0.4.0');
  assert.equal(found.installer.name, 'Kiln-Setup-0.5.0.exe');
  for (const c of calls) assert.equal(Object.keys(c.opts.headers).some((h) => /authorization|cookie/i.test(h)), false);
  assert.equal((await findUpdate({ repo: REPO, currentVersion: '0.5.0', fetchImpl })).newer, false);
  await assert.rejects(findUpdate({ repo: REPO, currentVersion: '0.4.0', fetchImpl: fakeGitHub({ apiStatus: 404 }).fetchImpl }), /No release is published/);
  await assert.rejects(findUpdate({ repo: REPO, currentVersion: '0.4.0', fetchImpl: fakeGitHub({ apiStatus: 403 }).fetchImpl }), /limiting/);
});

test('downloadVerified writes the installer only when size and sha512 match', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-update-'));
  try {
    const url = 'https://github.com/o/r/releases/download/v0.5.0/Kiln-Setup-0.5.0.exe';
    const dest = join(dir, 'Kiln-Setup-0.5.0.exe');
    const seen = [];
    await downloadVerified({ url, dest, sha512: SHA, size: INSTALLER.length, fetchImpl: fakeGitHub().fetchImpl, onProgress: (f) => seen.push(f) });
    assert.deepEqual(await readFile(dest), INSTALLER);
    assert.equal(seen.at(-1), 1);
    assert.ok(seen.every((f) => f >= 0 && f <= 1));

    // A file that is already there and matches is reused without a download.
    let fetched = 0;
    await downloadVerified({ url, dest, sha512: SHA, size: INSTALLER.length, fetchImpl: async () => { fetched++; throw new Error('no'); } });
    assert.equal(fetched, 0);

    // Tampered bytes of the same size: refused, nothing left behind.
    const tampered = Buffer.from(INSTALLER);
    tampered[10] ^= 1;
    const dest2 = join(dir, 'b.exe');
    await assert.rejects(downloadVerified({ url, dest: dest2, sha512: SHA, size: INSTALLER.length, fetchImpl: fakeGitHub({ installer: tampered }).fetchImpl }), /does not match the sha512/);
    // Wrong size (declared and actual): refused.
    await assert.rejects(downloadVerified({ url, dest: dest2, sha512: SHA, size: INSTALLER.length + 1, fetchImpl: fakeGitHub().fetchImpl }), /bytes/);
    const noLength = async (u) => (new URL(u).hostname === 'github.com'
      ? new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/x' } })
      : new Response(Buffer.concat([INSTALLER, Buffer.from('extra')])));
    await assert.rejects(downloadVerified({ url, dest: dest2, sha512: SHA, size: INSTALLER.length, fetchImpl: noLength }), /larger than/);
    assert.deepEqual((await readdir(dir)).sort(), ['Kiln-Setup-0.5.0.exe']);

    // A stale file at dest that does not match is replaced.
    await writeFile(dest, 'old');
    await downloadVerified({ url, dest, sha512: SHA, size: INSTALLER.length, fetchImpl: fakeGitHub().fetchImpl });
    assert.deepEqual(await readFile(dest), INSTALLER);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function fakeSpawn({ fail } = {}) {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.unref = () => { child.unrefd = true; };
    const err = typeof fail === 'function' ? fail(cmd) : null;
    queueMicrotask(() => (err ? child.emit('error', err) : child.emit('spawn')));
    return child;
  };
  return { spawnImpl, calls };
}

test('launchInstaller runs the installer silently, detached, and falls back to RunAs on EACCES', async () => {
  const ok = fakeSpawn();
  await launchInstaller('C:\\Temp\\Kiln-Setup-0.5.0.exe', { spawnImpl: ok.spawnImpl });
  assert.deepEqual(ok.calls[0].args, ['/S', '--updated', '--force-run']);
  assert.deepEqual(INSTALLER_ARGS, ['/S', '--updated', '--force-run']);
  assert.equal(ok.calls[0].opts.detached, true);

  const denied = fakeSpawn({ fail: (cmd) => (cmd.endsWith('.exe') && cmd !== 'powershell.exe' ? Object.assign(new Error('denied'), { code: 'EACCES' }) : null) });
  await launchInstaller("C:\\Users\\O'Neil\\Kiln-Setup-0.5.0.exe", { spawnImpl: denied.spawnImpl });
  assert.equal(denied.calls[1].cmd, 'powershell.exe');
  const command = denied.calls[1].args.at(-1);
  assert.match(command, /-Verb RunAs$/);
  assert.match(command, /'C:\\Users\\O''Neil\\Kiln-Setup-0\.5\.0\.exe'/);

  const missing = fakeSpawn({ fail: () => Object.assign(new Error('nope'), { code: 'ENOENT' }) });
  await assert.rejects(launchInstaller('C:\\x.exe', { spawnImpl: missing.spawnImpl }), /nope/);
  assert.equal(missing.calls.length, 1);
});

function fakeElectron({ version = '0.4.0', responses = [] } = {}) {
  const dialogs = [];
  const opened = [];
  const bar = [];
  const quits = [];
  const win = { isDestroyed: () => false, setProgressBar: (v) => bar.push(v) };
  return {
    dialogs, opened, bar, quits, win,
    app: { getVersion: () => version, getPath: () => tmpdir() },
    dialog: {
      showMessageBox: async (w, opts) => {
        dialogs.push(opts ?? w);
        return { response: responses.shift() ?? 0 };
      },
    },
    shell: { openExternal: async (url) => { opened.push(url); } },
    quit: (why) => quits.push(why),
  };
}

test('createUpdater: manual check, download, verify, install and quit on Windows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-update-'));
  try {
    const e = fakeElectron({ responses: [0, 0] });
    const sp = fakeSpawn();
    const settings = { updates: { autoCheck: true, lastCheck: null, skipVersion: null } };
    const u = createUpdater({ ...e, getWindow: () => e.win, getSettings: () => settings, platform: 'win32', isPackaged: true, repo: REPO, tempDir: dir, fetchImpl: fakeGitHub().fetchImpl, spawnImpl: sp.spawnImpl });
    const r = await u.check();
    assert.equal(r.status, 'installing');
    assert.equal(e.dialogs[0].message, 'Kiln 0.5.0 is available (you have 0.4.0).');
    assert.match(e.dialogs[0].detail, /Download and install now\?/);
    assert.equal(e.dialogs[1].buttons[0], 'Install and restart');
    assert.equal(sp.calls[0].cmd, join(dir, 'Kiln-Setup-0.5.0.exe'));
    assert.deepEqual(e.quits, ['installing Kiln 0.5.0']);
    assert.equal(e.bar[0], 0);
    assert.ok(e.bar.includes(1));
    assert.equal(e.bar.at(-1), -1);
    assert.equal(settings.updates.lastCheck, null, 'a manual check does not move the daily check');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('createUpdater: Later installs nothing; a bad download shows an error and runs nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-update-'));
  try {
    const later = fakeElectron({ responses: [1] });
    const sp = fakeSpawn();
    const base = { getSettings: () => ({}), platform: 'win32', isPackaged: true, repo: REPO, tempDir: dir, spawnImpl: sp.spawnImpl };
    assert.equal((await createUpdater({ ...later, ...base, fetchImpl: fakeGitHub().fetchImpl }).check()).status, 'later');

    const tampered = Buffer.from(INSTALLER);
    tampered[0] ^= 1;
    const bad = fakeElectron({ responses: [0] });
    const r = await createUpdater({ ...bad, ...base, fetchImpl: fakeGitHub({ installer: tampered }).fetchImpl }).check();
    assert.equal(r.status, 'error');
    assert.equal(bad.dialogs.at(-1).type, 'error');
    assert.match(bad.dialogs.at(-1).detail, /sha512/);
    assert.equal(sp.calls.length, 0);
    assert.deepEqual(bad.quits, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('createUpdater: with afterQuit the installer starts only once Kiln has closed; Later at the last step is Later', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-update-'));
  try {
    const e = fakeElectron({ responses: [0, 0, 0, 0] });
    const sp = fakeSpawn();
    const queued = [];
    const base = { ...e, getSettings: () => ({}), platform: 'win32', isPackaged: true, repo: REPO, tempDir: dir, fetchImpl: fakeGitHub().fetchImpl, spawnImpl: sp.spawnImpl, afterQuit: (fn) => queued.push(fn) };
    const u = createUpdater(base);
    assert.equal((await u.check()).status, 'installing');
    assert.deepEqual(e.quits, ['installing Kiln 0.5.0']);
    assert.equal(sp.calls.length, 0, 'nothing runs while Kiln still holds its files');
    assert.equal(queued.length, 1);
    // The quit was cancelled (unsaved changes: Stay) and the person asks again: still one installer.
    assert.equal((await u.check()).status, 'installing');
    assert.equal(queued.length, 1);
    await queued[0]();
    assert.equal(sp.calls.length, 1);
    assert.deepEqual(sp.calls[0].args, INSTALLER_ARGS);

    const failing = fakeElectron({ responses: [0, 0] });
    const q2 = [];
    const bad = fakeSpawn({ fail: () => Object.assign(new Error('gone'), { code: 'ENOENT' }) });
    await createUpdater({ ...base, ...failing, spawnImpl: bad.spawnImpl, afterQuit: (fn) => q2.push(fn) }).check();
    await q2[0]();
    assert.equal(failing.dialogs.at(-1).type, 'error');
    assert.match(failing.dialogs.at(-1).detail, /gone/);

    const later = fakeElectron({ responses: [0, 1] });
    const r = await createUpdater({ ...base, ...later }).check();
    assert.equal(r.status, 'later');
    assert.deepEqual(later.quits, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('createUpdater: up to date, other platforms and development copies', async () => {
  const same = fakeElectron({ version: '0.5.0' });
  const base = { getSettings: () => ({}), repo: REPO, fetchImpl: fakeGitHub().fetchImpl, spawnImpl: fakeSpawn().spawnImpl };
  assert.equal((await createUpdater({ ...same, ...base, platform: 'win32' }).check()).status, 'latest');
  assert.equal(same.dialogs[0].message, 'You have the latest Kiln (0.5.0).');

  const mac = fakeElectron({ responses: [0] });
  assert.equal((await createUpdater({ ...mac, ...base, platform: 'darwin' }).check()).status, 'page');
  assert.match(mac.dialogs[0].detail, /only on Windows/);
  assert.deepEqual(mac.opened, ['https://github.com/saileshrajaram1-cmyk/Kiln-1/releases/tag/v0.5.0']);

  const dev = fakeElectron({ responses: [1] });
  assert.equal((await createUpdater({ ...dev, ...base, platform: 'win32', isPackaged: false }).check()).status, 'page');
  assert.match(dev.dialogs[0].detail, /development copy/);
  assert.deepEqual(dev.opened, []);
});

test('createUpdater: the quiet check records the time, stays silent on errors and honours Skip', async () => {
  const now = () => 1_800_000_000_000;
  const settings = { updates: { autoCheck: true, lastCheck: null, skipVersion: null } };
  let saved = 0;
  const e = fakeElectron({ responses: [2] }); // Download, Later, Skip this version, Release notes
  const base = { getSettings: () => settings, persist: () => saved++, platform: 'win32', isPackaged: true, repo: REPO, now, spawnImpl: fakeSpawn().spawnImpl };
  const u = createUpdater({ ...e, ...base, fetchImpl: fakeGitHub().fetchImpl });
  assert.equal((await u.check({ quiet: true })).status, 'skipped');
  assert.equal(settings.updates.lastCheck, now());
  assert.equal(settings.updates.skipVersion, '0.5.0');
  assert.ok(saved >= 2);
  assert.deepEqual(e.dialogs[0].buttons, ['Download and install', 'Later', 'Skip this version', 'Release notes']);

  // Skipped version: the quiet check says nothing, the menu check still offers it.
  const e2 = fakeElectron({ responses: [1] });
  const u2 = createUpdater({ ...e2, ...base, fetchImpl: fakeGitHub().fetchImpl });
  assert.equal((await u2.check({ quiet: true })).status, 'skipped');
  assert.equal(e2.dialogs.length, 0);
  assert.equal((await u2.check()).status, 'later');
  assert.equal(e2.dialogs.length, 1);

  // Errors in the quiet check show nothing.
  const e3 = fakeElectron();
  const r = await createUpdater({ ...e3, ...base, fetchImpl: async () => { throw new Error('offline'); } }).check({ quiet: true });
  assert.equal(r.status, 'error');
  assert.equal(e3.dialogs.length, 0);
});

test('createUpdater: scheduleStartupCheck runs once a day, only when on and packaged', () => {
  const now = () => 1_800_000_000_000;
  const timers = [];
  const setTimeoutImpl = (fn, ms) => { timers.push(ms); return { unref() {} }; };
  const mk = (updates, isPackaged = true) => createUpdater({ ...fakeElectron(), getSettings: () => ({ updates }), isPackaged, repo: REPO, now });
  assert.equal(mk({ autoCheck: true, lastCheck: null }).scheduleStartupCheck({ setTimeoutImpl }), true);
  assert.equal(mk({ autoCheck: true, lastCheck: now() - 1000 }).scheduleStartupCheck({ setTimeoutImpl }), false);
  assert.equal(mk({ autoCheck: false, lastCheck: null }).scheduleStartupCheck({ setTimeoutImpl }), false);
  assert.equal(mk({ autoCheck: true, lastCheck: null }, false).scheduleStartupCheck({ setTimeoutImpl }), false);
  assert.deepEqual(timers, [15000]);
  const s = { updates: { autoCheck: true, lastCheck: null, skipVersion: null } };
  let saved = 0;
  createUpdater({ ...fakeElectron(), getSettings: () => s, persist: () => saved++, repo: REPO }).setAutoCheck(false);
  assert.equal(s.updates.autoCheck, false);
  assert.equal(saved, 1);
});

test('update-kiln.ps1 uses the same hosts, installer switches and restart script', () => {
  const ps = readFileSync(fileURLToPath(new URL('../scripts/update-kiln.ps1', import.meta.url)), 'utf8');
  const hosts = /\$DownloadHosts = @\(([^)]*)\)/.exec(ps)[1].match(/'([^']+)'/g).map((h) => h.slice(1, -1));
  assert.deepEqual(hosts, DOWNLOAD_HOSTS);
  assert.match(ps, /\$ApiHosts = @\('api\.github\.com'\)/);
  assert.match(ps, /\$DefaultRepo = 'saileshrajaram1-cmyk\/Kiln-1'/);
  assert.match(ps, /& \$RestartScript -Path \$kiln\.Exe -NoStart/);
  assert.match(ps, /-ArgumentList '\/S', '--updated'/);
  assert.match(ps, /AllowAutoRedirect = \$false/);
  for (const sw of ['Check', 'Force', 'Path', 'Repo']) assert.match(ps, new RegExp(`\\$${sw}\\b`));
});
