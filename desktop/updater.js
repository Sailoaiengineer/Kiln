// In-app updates for the Windows build, without electron-updater.
//
// How it works:
//   1. Ask the GitHub API for the latest release of the repo named in package.json `build.publish`
//      (drafts and pre-releases are never "latest" there, and are refused here too).
//   2. Download that release's latest.yml (written by electron-builder next to the installer) and read
//      the version, the installer's file name, its sha512 (base64) and its size.
//   3. If that version is newer than app.getVersion(), offer it. On the person's click, download the
//      installer to a temp folder, check its size and sha512, and refuse it if either differs.
//   4. Quit Kiln and, once its windows and local server have closed (afterQuit), start the installer with
//      `/S --updated --force-run`. The NSIS installer that
//      electron-builder makes then updates in place (asking Windows for permission when Kiln is
//      installed for all users) and starts Kiln again.
//
// Every request goes only to https hosts in the allow-lists below, redirects included, and sends no login.
// The pure parts (versions, latest.yml, asset choice, hosts, hashes, when to check) are exported for tests.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const API_HOSTS = ['api.github.com'];
export const DOWNLOAD_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
// Used only when package.json has no GitHub publish entry (for example a fork that removed it).
export const FALLBACK_REPO = { owner: 'saileshrajaram1-cmyk', repo: 'Kiln-1' };
export const DAY_MS = 24 * 60 * 60 * 1000;
export const INSTALLER_ARGS = ['/S', '--updated', '--force-run'];
const MAX_YML_BYTES = 64 * 1024;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_INSTALLER_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const NAME_RE = /^[A-Za-z0-9._-]+$/;
const GH_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

// '1.2.3-beta.1+build' -> { major: 1, minor: 2, patch: 3, pre: ['beta', '1'] }. null when not semver.
export function parseVersion(v) {
  const m = typeof v === 'string' ? SEMVER_RE.exec(v.trim()) : null;
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

function comparePre(a, b) {
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1; // a release is newer than any pre-release of the same version
  if (!b.length) return -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i >= a.length) return -1;
    if (i >= b.length) return 1;
    const x = a[i]; const y = b[i];
    const xn = /^\d+$/.test(x); const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const d = Number(x) - Number(y);
      if (d) return d < 0 ? -1 : 1;
    } else if (xn !== yn) {
      return xn ? -1 : 1; // numeric identifiers sort before alphanumeric ones
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

// Semver order: -1, 0 or 1. Build metadata is ignored. Throws on a version that is not semver.
export function compareVersions(a, b) {
  const x = parseVersion(a); const y = parseVersion(b);
  if (!x) throw new Error(`Not a version: ${a}`);
  if (!y) throw new Error(`Not a version: ${b}`);
  for (const k of ['major', 'minor', 'patch']) {
    if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  }
  return comparePre(x.pre, y.pre);
}

// True when latest is newer than current. A pre-release is never offered unless allowPrerelease.
export function isNewer(latest, current, { allowPrerelease = false } = {}) {
  const l = parseVersion(latest);
  if (!l || !parseVersion(current)) return false;
  if (l.pre.length && !allowPrerelease) return false;
  return compareVersions(latest, current) > 0;
}

function unquote(raw) {
  const v = raw.trim();
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  return v;
}

// Reads the small YAML subset electron-builder writes to latest.yml:
//   version: 1.2.3
//   files:
//     - url: Kiln-Setup-1.2.3.exe
//       sha512: <base64>
//       size: 123
//   path: Kiln-Setup-1.2.3.exe
//   sha512: <base64>
//   releaseDate: '2027-01-01T00:00:00.000Z'
// Returns { version, path, sha512, releaseDate, files: [{ url, sha512, size }] }. Unknown keys are kept as strings.
export function parseLatestYml(text) {
  if (typeof text !== 'string') throw new Error('latest.yml is empty.');
  const out = { files: [] };
  let inFiles = false;
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const line = rawLine.trim();
    if (indent === 0) {
      current = null;
      const m = /^([A-Za-z0-9_]+):(.*)$/.exec(line);
      if (!m) throw new Error(`latest.yml: cannot read the line "${line.slice(0, 60)}".`);
      inFiles = m[1] === 'files' && !m[2].trim();
      if (!inFiles) out[m[1]] = unquote(m[2]);
      continue;
    }
    if (!inFiles) continue; // nested data under another key: not needed
    let body = line;
    if (body.startsWith('- ')) {
      current = {};
      out.files.push(current);
      body = body.slice(2).trim();
    }
    if (!current) throw new Error('latest.yml: a files entry does not start with "-".');
    const m = /^([A-Za-z0-9_]+):(.*)$/.exec(body);
    if (m) current[m[1]] = unquote(m[2]);
  }
  for (const f of out.files) if (f.size !== undefined) f.size = Number(f.size);
  if (!parseVersion(out.version)) throw new Error('latest.yml has no valid version.');
  return out;
}

const SHA512_B64_RE = /^[A-Za-z0-9+/]{86}==$/;

// Picks the Windows installer from parsed latest.yml: the files entry named by `path`, else the first .exe.
// Returns { name, sha512, size }. Throws when the name, hash or size is missing or unsafe.
export function selectInstaller(info) {
  const files = Array.isArray(info?.files) ? info.files : [];
  const entry = files.find((f) => f.url && f.url === info.path) ?? files.find((f) => /\.exe$/i.test(f.url ?? ''));
  const name = entry?.url ?? info?.path;
  const sha512 = entry?.sha512 ?? (name === info?.path ? info?.sha512 : undefined);
  const size = entry?.size;
  if (!name || !NAME_RE.test(name) || !/\.exe$/i.test(name) || name.startsWith('.')) throw new Error('latest.yml names no usable Windows installer.');
  if (!SHA512_B64_RE.test(sha512 ?? '')) throw new Error('latest.yml has no valid sha512 for the installer.');
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_INSTALLER_BYTES) throw new Error('latest.yml has no valid size for the installer.');
  return { name, sha512, size };
}

// True only for an https URL on one of the hosts, with no login and the default port.
export function isAllowedUrl(url, hosts) {
  let u;
  try {
    u = url instanceof URL ? url : new URL(url);
  } catch {
    return false;
  }
  return u.protocol === 'https:' && !u.username && !u.password && (u.port === '' || u.port === '443') && hosts.includes(u.hostname.toLowerCase());
}

export function sha512Base64(data) {
  return createHash('sha512').update(data).digest('base64');
}

// Compares a computed digest (base64) with the expected one from latest.yml.
export function sha512Matches(actualBase64, expectedBase64) {
  return typeof actualBase64 === 'string' && typeof expectedBase64 === 'string' && SHA512_B64_RE.test(expectedBase64) && actualBase64 === expectedBase64;
}

// { owner, repo } from package.json's build.publish (an object or an array; the first GitHub entry wins).
export function repoFromPackage(pkg) {
  const pub = pkg?.build?.publish;
  const list = Array.isArray(pub) ? pub : pub ? [pub] : [];
  const gh = list.find((p) => p && typeof p === 'object' && p.provider === 'github');
  if (gh && GH_NAME_RE.test(gh.owner ?? '') && GH_NAME_RE.test(gh.repo ?? '')) return { owner: gh.owner, repo: gh.repo };
  return { ...FALLBACK_REPO };
}

// { owner, repo } from the app-update.yml that electron-builder writes into the installed app's resources folder from
// build.publish. The packed package.json cannot be used for this: electron-builder deletes its "build" key when it packs
// the app (app-builder-lib/out/fileTransformer.js, ignoredPackageMetadataProperties). null when it names no GitHub repo.
export function repoFromAppUpdateYml(text) {
  if (typeof text !== 'string') return null;
  const top = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z]+):(.*)$/.exec(line);
    if (m) top[m[1]] = unquote(m[2]);
  }
  if (top.provider !== 'github' || !GH_NAME_RE.test(top.owner ?? '') || !GH_NAME_RE.test(top.repo ?? '')) return null;
  return { owner: top.owner, repo: top.repo };
}

export function latestReleaseApiUrl({ owner, repo }) {
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
}

export function releasesPageUrl({ owner, repo }) {
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
}

// The quiet check at start runs when it is on and the last one was a day or more ago (or never, or in the future).
export function shouldAutoCheck(updates, now) {
  if (!updates || updates.autoCheck === false) return false;
  const last = updates.lastCheck;
  if (!Number.isFinite(last) || last > now) return true;
  return now - last >= DAY_MS;
}

// Picks what to install from a GitHub "latest release" answer and the parsed latest.yml.
// Returns { version, tag, pageUrl, installer: { name, url, sha512, size } }.
export function planFromRelease(release, info) {
  if (!release || release.draft || release.prerelease) throw new Error('The latest release is a draft or a pre-release.');
  const installer = selectInstaller(info);
  const asset = (release.assets ?? []).find((a) => a?.name === installer.name);
  if (!asset) throw new Error(`The latest release has no file named ${installer.name}.`);
  if (Number.isSafeInteger(asset.size) && asset.size !== installer.size) throw new Error(`${installer.name} on GitHub is ${asset.size} bytes, but latest.yml says ${installer.size}.`);
  if (!isAllowedUrl(asset.browser_download_url, DOWNLOAD_HOSTS)) throw new Error('The installer download address is not on github.com.');
  const pageUrl = isAllowedUrl(release.html_url, ['github.com']) ? release.html_url : null;
  return { version: info.version, tag: release.tag_name ?? null, pageUrl, installer: { ...installer, url: asset.browser_download_url } };
}

// ---------------------------------------------------------------------------
// Network and files
// ---------------------------------------------------------------------------

// GET that follows up to 5 redirects, each only to an https host in hosts. Returns the final Response.
// API calls pass API_HOSTS (a renamed repo answers with a redirect inside api.github.com); downloads pass DOWNLOAD_HOSTS.
export async function fetchAllowed(url, { hosts, fetchImpl = globalThis.fetch, headers = {}, signal } = {}) {
  let target = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedUrl(target, hosts)) throw new Error(`Refusing to download from ${target.protocol}//${target.host}.`);
    const res = await fetchImpl(target.href, { redirect: 'manual', headers, signal });
    if (![301, 302, 303, 307, 308].includes(res.status)) return res;
    const location = res.headers.get('location');
    await res.body?.cancel?.().catch(() => {});
    if (!location) throw new Error(`Redirect without an address from ${target.host}.`);
    target = new URL(location, target); // checked against the same hosts at the top of the loop
  }
  throw new Error('Too many redirects.');
}

async function readLimited(res, max) {
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body ?? []) {
    total += chunk.length;
    if (total > max) throw new Error('The answer is larger than expected.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function userAgent(currentVersion) {
  return `Kiln-Desktop/${currentVersion ?? '0'}`;
}

// Looks up the latest release and returns { newer, current, ...planFromRelease() }.
export async function findUpdate({ repo, currentVersion, fetchImpl = globalThis.fetch, allowPrerelease = false, timeoutMs = 30000 }) {
  const headers = { 'User-Agent': userAgent(currentVersion) };
  const apiRes = await fetchAllowed(latestReleaseApiUrl(repo), {
    hosts: API_HOSTS, fetchImpl, signal: AbortSignal.timeout(timeoutMs),
    headers: { ...headers, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
  });
  if (apiRes.status === 404) throw new Error(`No release is published on github.com/${repo.owner}/${repo.repo} yet.`);
  if (apiRes.status === 403 || apiRes.status === 429) throw new Error('GitHub is limiting requests right now. Try again in an hour.');
  if (!apiRes.ok) throw new Error(`GitHub answered ${apiRes.status}.`);
  let release;
  try {
    release = JSON.parse(await readLimited(apiRes, MAX_JSON_BYTES));
  } catch (err) {
    throw new Error(`GitHub's answer could not be read: ${err.message}`);
  }
  if (release.draft || release.prerelease) throw new Error('The latest release is a draft or a pre-release.');
  const yml = (release.assets ?? []).find((a) => a?.name === 'latest.yml');
  if (!yml) throw new Error(`The latest release (${release.tag_name ?? 'no tag'}) has no latest.yml, so Kiln cannot check the installer. Upload latest.yml from desktop/dist with the installer.`);
  const ymlRes = await fetchAllowed(yml.browser_download_url, { hosts: DOWNLOAD_HOSTS, fetchImpl, headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!ymlRes.ok) throw new Error(`latest.yml could not be downloaded (${ymlRes.status}).`);
  const info = parseLatestYml(await readLimited(ymlRes, MAX_YML_BYTES));
  const plan = planFromRelease(release, info);
  return { ...plan, current: currentVersion, newer: isNewer(plan.version, currentVersion, { allowPrerelease }) };
}

export async function hashFile(file) {
  const hash = createHash('sha512');
  await pipeline(createReadStream(file), hash);
  return hash.digest('base64');
}

// Downloads to <dest>.part, checks size and sha512, then renames to dest. A file already at dest that
// matches is reused. Throws (and deletes the part file) on any mismatch.
export async function downloadVerified({ url, dest, sha512, size, fetchImpl = globalThis.fetch, onProgress = () => {}, currentVersion, timeoutMs = 30 * 60 * 1000 }) {
  const existing = await stat(dest).catch(() => null);
  if (existing?.isFile() && existing.size === size && sha512Matches(await hashFile(dest), sha512)) {
    onProgress(1);
    return dest;
  }
  await rm(dest, { force: true });
  const part = `${dest}.part`;
  const res = await fetchAllowed(url, { hosts: DOWNLOAD_HOSTS, fetchImpl, headers: { 'User-Agent': userAgent(currentVersion) }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`The installer could not be downloaded (${res.status}).`);
  const declared = Number(res.headers.get('content-length'));
  if (declared && declared !== size) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`The installer on GitHub is ${declared} bytes, but latest.yml says ${size}.`);
  }
  const hash = createHash('sha512');
  let got = 0;
  try {
    await pipeline(
      Readable.fromWeb(res.body),
      async function* count(source) {
        for await (const chunk of source) {
          got += chunk.length;
          if (got > size) throw new Error(`The installer is larger than latest.yml says (${size} bytes).`);
          hash.update(chunk);
          onProgress(got / size);
          yield chunk;
        }
      },
      createWriteStream(part),
    );
    if (got !== size) throw new Error(`The installer download is ${got} bytes, but latest.yml says ${size}.`);
    const digest = hash.digest('base64');
    if (!sha512Matches(digest, sha512)) throw new Error('The installer does not match the sha512 in latest.yml. It was deleted and not run.');
    await rename(part, dest);
  } catch (err) {
    await rm(part, { force: true });
    throw err;
  }
  return dest;
}

// Deletes old downloads in the update folder, except keep (a file name).
export async function cleanFolder(dir, keep) {
  for (const name of await readdir(dir).catch(() => [])) {
    if (name !== keep) await rm(join(dir, name), { force: true, recursive: true }).catch(() => {});
  }
}

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

// Starts the installer detached. Resolves once Windows has started it. If Windows refuses to start it
// directly (EACCES: it wants administrator rights first), starts it through PowerShell's -Verb RunAs.
export function launchInstaller(file, { spawnImpl = spawn, args = INSTALLER_ARGS } = {}) {
  const start = (cmd, cmdArgs) => new Promise((resolvePromise, reject) => {
    let child;
    try {
      child = spawnImpl(cmd, cmdArgs, { detached: true, stdio: 'ignore', windowsHide: false });
    } catch (err) {
      reject(err);
      return;
    }
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref?.();
      resolvePromise();
    });
  });
  return start(file, args).catch((err) => {
    if (err?.code !== 'EACCES' && err?.code !== 'UNKNOWN') throw err;
    const command = `Start-Process -FilePath ${psQuote(file)} -ArgumentList ${args.map(psQuote).join(',')} -Verb RunAs`;
    return start('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command]);
  });
}

// ---------------------------------------------------------------------------
// Menu and dialogs
// ---------------------------------------------------------------------------

// Wires the check to Electron's dialogs. Everything Electron-specific is passed in, so tests can fake it.
//   getSettings(): the settings object (reads and writes settings.updates); persist(): saves it.
//   quit(reason): quits Kiln (main.js's quit, which closes the local server first).
//   afterQuit(fn): runs fn once Kiln has closed its windows and the local server, just before it exits. The installer
//   starts there, so it never replaces files that Kiln or the extension engine's node.exe still hold, and a quit the
//   person cancels (unsaved changes: Stay) starts no installer under them; the update then runs at the next quit.
//   Without afterQuit the installer starts at once, before the quit.
export function createUpdater({
  app, dialog, shell, getWindow = () => null, getSettings, persist = () => {}, quit, log = () => {}, afterQuit,
  platform = process.platform, isPackaged = true, repo, tempDir, fetchImpl = globalThis.fetch, spawnImpl = spawn, now = () => Date.now(),
}) {
  let busy = false;
  let installQueued = false; // an installer waits for the quit (afterQuit)
  const win = () => {
    const w = getWindow();
    return w && !w.isDestroyed?.() ? w : null;
  };
  const show = (opts) => {
    const w = win();
    return w ? dialog.showMessageBox(w, { title: 'Kiln', ...opts }) : dialog.showMessageBox({ title: 'Kiln', ...opts });
  };
  const progress = (value) => win()?.setProgressBar?.(value);
  const updates = () => {
    const s = getSettings();
    s.updates ??= { autoCheck: true, lastCheck: null, skipVersion: null };
    return s.updates;
  };
  const openPage = (url) => shell.openExternal(url ?? releasesPageUrl(repo)).catch((err) => log('openExternal failed', err.message));

  async function offerPageOnly(found, why) {
    const { response } = await show({
      type: 'info',
      message: `Kiln ${found.version} is available (you have ${found.current}).`,
      detail: `${why} Open the download page to get it.`,
      buttons: ['Open download page', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) await openPage(found.pageUrl);
  }

  async function install(found) {
    const dir = tempDir ?? join(app.getPath('temp'), 'kiln-update');
    await mkdir(dir, { recursive: true });
    await cleanFolder(dir, basename(found.installer.name));
    const dest = join(dir, basename(found.installer.name));
    progress(0);
    log('update: downloading', found.installer.url);
    await downloadVerified({ ...found.installer, dest, fetchImpl, currentVersion: found.current, onProgress: (f) => progress(Math.min(1, Math.max(0, f))) });
    progress(-1);
    log('update: installer verified', dest);
    const { response } = await show({
      type: 'question',
      message: `Kiln ${found.version} is downloaded.`,
      detail: 'Kiln will close, install the update and open again. Windows may ask for permission first. The installer is not signed, so Windows may warn about it.',
      buttons: ['Install and restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return false;
    if (!afterQuit) {
      await launchInstaller(dest, { spawnImpl });
    } else if (!installQueued) {
      installQueued = true;
      afterQuit(async () => {
        try {
          await launchInstaller(dest, { spawnImpl });
          log('update: installer started', dest);
        } catch (err) {
          log('update: the installer could not be started:', err.message);
          await dialog.showMessageBox({ type: 'error', title: 'Kiln', message: 'The Kiln update could not be started.', detail: `${err.message}\n\nThe installer is at ${dest}. Kiln will close; start Kiln again from the Start menu.`, buttons: ['OK'] });
        }
      });
    }
    quit(`installing Kiln ${found.version}`);
    return true;
  }

  // quiet: the check at start. It says nothing unless an update is there, and never installs by itself.
  async function check({ quiet = false } = {}) {
    if (busy) {
      if (!quiet) await show({ type: 'info', message: 'Kiln is already checking for updates.', buttons: ['OK'] });
      return { status: 'busy' };
    }
    busy = true;
    try {
      if (quiet) {
        updates().lastCheck = now();
        persist();
      }
      const found = await findUpdate({ repo, currentVersion: app.getVersion(), fetchImpl });
      if (!found.newer) {
        if (!quiet) await show({ type: 'info', message: `You have the latest Kiln (${found.current}).`, buttons: ['OK'] });
        return { status: 'latest', found };
      }
      if (quiet && updates().skipVersion === found.version) return { status: 'skipped', found };
      if (platform !== 'win32') {
        await offerPageOnly(found, 'Kiln can install updates by itself only on Windows.');
        return { status: 'page', found };
      }
      if (!isPackaged) {
        await offerPageOnly(found, 'This is a development copy, so it cannot update itself.');
        return { status: 'page', found };
      }
      const buttons = ['Download and install', 'Later', ...(quiet ? ['Skip this version'] : []), 'Release notes'];
      const { response } = await show({
        type: 'info',
        message: `Kiln ${found.version} is available (you have ${found.current}).`,
        detail: 'Download and install now? Nothing is installed until you say so.',
        buttons,
        defaultId: 0,
        cancelId: 1,
      });
      const choice = buttons[response];
      if (choice === 'Skip this version') {
        updates().skipVersion = found.version;
        persist();
        return { status: 'skipped', found };
      }
      if (choice === 'Release notes') {
        await openPage(found.pageUrl);
        return { status: 'page', found };
      }
      if (choice !== 'Download and install') return { status: 'later', found };
      if (!(await install(found))) return { status: 'later', found };
      return { status: 'installing', found };
    } catch (err) {
      progress(-1);
      log('update check failed:', err.message);
      if (!quiet) await show({ type: 'error', message: 'Kiln could not update.', detail: err.message, buttons: ['OK'] });
      return { status: 'error', error: err };
    } finally {
      busy = false;
    }
  }

  // Called once after start. Waits a little so it does not compete with the first page load.
  function scheduleStartupCheck({ delayMs = 15000, setTimeoutImpl = setTimeout } = {}) {
    if (!isPackaged || !shouldAutoCheck(updates(), now())) return false;
    const t = setTimeoutImpl(() => { check({ quiet: true }); }, delayMs);
    t?.unref?.();
    return true;
  }

  function setAutoCheck(on) {
    updates().autoCheck = !!on;
    persist();
  }

  return { check, scheduleStartupCheck, setAutoCheck, get busy() { return busy; } };
}
