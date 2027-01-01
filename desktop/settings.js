// Desktop settings (mode, saved servers, window bounds) as JSON in the app's userData folder. Plain Node.
import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

export const MAX_SERVERS = 20;
const NAME_MAX = 60;
const MIN_WIDTH = 480;
const MIN_HEIGHT = 320;
const MAX_SIZE = 10000;
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function defaults() {
  return {
    mode: 'local',
    servers: [],
    activeServer: null,
    localPort: null, // the port This computer last used: reused so the app's origin (and its saved sign-in) stays the same
    window: { x: null, y: null, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, maximized: false },
    // In-app updates (updater.js): autoCheck is the quiet check at start (at most once a day, it only offers);
    // lastCheck is when that check last ran (ms since 1970); skipVersion is a version the person chose to skip.
    updates: { autoCheck: true, lastCheck: null, skipVersion: null },
  };
}

const VERSION_RE = /^\d{1,9}\.\d{1,9}\.\d{1,9}(-[0-9A-Za-z.-]{1,40})?$/;

function sanitizeUpdates(raw) {
  const u = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    autoCheck: u.autoCheck !== false,
    lastCheck: Number.isFinite(u.lastCheck) && u.lastCheck >= 0 ? Math.round(u.lastCheck) : null,
    skipVersion: typeof u.skipVersion === 'string' && VERSION_RE.test(u.skipVersion) ? u.skipVersion : null,
  };
}

// Returns the normalized origin (e.g. 'https://kiln.example.com:8443'). Throws an Error with a message for the user.
export function validateServerUrl(input) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Enter a server address, for example https://kiln.example.com.');
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error('That is not a valid address. Enter a full address, for example https://kiln.example.com.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Only https:// addresses are allowed.');
  }
  if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) {
    throw new Error('http:// is allowed only for localhost, 127.0.0.1 or [::1]. Use https:// for a remote server.');
  }
  if (url.username || url.password) {
    throw new Error('Remove the username and password from the address. Kiln does not accept credentials in a server address.');
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Enter only the server address, without a path, query or fragment.');
  }
  return url.origin;
}

function cleanName(name) {
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n || [...n].length > NAME_MAX || /\p{Cc}/u.test(n)) {
    throw new Error(`The server name must be 1 to ${NAME_MAX} characters, with no control characters.`);
  }
  return n;
}

// Adds a server to s (in place) and returns s.
export function addServer(s, { name, url } = {}) {
  const entry = { name: cleanName(name), url: validateServerUrl(url) };
  if (s.servers.some((x) => x.url === entry.url)) throw new Error('That server is already saved.');
  if (s.servers.length >= MAX_SERVERS) throw new Error(`You can save up to ${MAX_SERVERS} servers. Remove one first.`);
  s.servers.push(entry);
  return s;
}

// Removes a server from s (in place) and returns s. Clears activeServer when it was that server.
export function removeServer(s, url) {
  const target = validateServerUrl(url);
  s.servers = s.servers.filter((x) => x.url !== target);
  if (s.activeServer === target) s.activeServer = null;
  return s;
}

function clampSize(v, fallback, min) {
  return Number.isFinite(v) ? Math.min(MAX_SIZE, Math.max(min, Math.round(v))) : fallback;
}

// Keeps every valid field and drops the rest, so a hand-edited or old file still loads.
function sanitize(raw) {
  const d = defaults();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d;
  const port = Number.isInteger(raw.localPort) && raw.localPort >= 1024 && raw.localPort <= 65535 ? raw.localPort : null;
  const s = { mode: raw.mode === 'remote' ? 'remote' : 'local', servers: [], activeServer: null, localPort: port, window: d.window, updates: sanitizeUpdates(raw.updates) };
  const seen = new Set();
  for (const item of Array.isArray(raw.servers) ? raw.servers : []) {
    if (s.servers.length >= MAX_SERVERS) break;
    try {
      const entry = { name: cleanName(item?.name), url: validateServerUrl(item?.url) };
      if (seen.has(entry.url)) continue;
      seen.add(entry.url);
      s.servers.push(entry);
    } catch {
      // invalid entry: dropped
    }
  }
  try {
    const active = validateServerUrl(raw.activeServer);
    if (seen.has(active)) s.activeServer = active;
  } catch {
    // not a valid saved address: no active server
  }
  const w = raw.window && typeof raw.window === 'object' ? raw.window : {};
  const int = (v) => (Number.isInteger(v) ? v : null);
  s.window = {
    x: int(w.x),
    y: int(w.y),
    width: clampSize(w.width, DEFAULT_WIDTH, MIN_WIDTH),
    height: clampSize(w.height, DEFAULT_HEIGHT, MIN_HEIGHT),
    maximized: w.maximized === true,
  };
  return s;
}

// Missing file: defaults. Unparseable file: renamed to <file>.bak, then defaults.
export async function loadSettings(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return defaults();
    throw e;
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    await rename(file, `${file}.bak`); // keep the broken file for inspection; the next save writes a fresh one
    return defaults();
  }
  return sanitize(raw);
}

// Writes to a temp file, fsyncs, then renames over the target, so a crash never leaves a half-written file.
export async function saveSettings(file, s) {
  const clean = sanitize(s);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const fh = await open(tmp, 'w', 0o600);
    try {
      await fh.writeFile(`${JSON.stringify(clean, null, 2)}\n`);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  return clean;
}
