// Update prompts for two kinds of app. The desktop app reports its own updates through window.kilnDesktop.update.
// A Kiln page in a browser tab notices a redeploy: the server now names another hashed entry script in its index.html.
// Both show a toast once per version per start, and a status bar item that stays until the update is done.
import { icon } from '../icons.js';
import { get } from '../api.js';

export const CHECK_GAP_MS = 5 * 60_000; // the least time between two checks from one tab
export const CHECK_JITTER_MS = 30_000; // spreads the checks of many tabs after a server restart

const ENTRY_RE = /<script\b[^>]*\bsrc="([^"]+\.js)"/;
// The entry script a served index.html names, as an absolute URL.
export function servedEntry(html, base) {
  const m = ENTRY_RE.exec(html);
  return m ? new URL(m[1], base).href : null;
}
// True when the server now serves a different build than the one this tab runs.
export const isNewBuild = (running, html, base) => {
  const served = servedEntry(html, base);
  return !!running && !!served && served !== running;
};
// Milliseconds until the next check: CHECK_GAP_MS after the last one at the earliest, plus jitter.
export const checkDelay = (now, last, jitter) => Math.max(0, last + CHECK_GAP_MS - now) + jitter;

// What each state shows. act runs when the status bar item is clicked; actions are toast buttons [key, label].
const VIEWS = {
  available: (s) => (s.web
    ? { ic: 'download', msg: 'A new version of Kiln is available', badge: 'Reload to update', act: 'reload', actions: [['reload', 'Reload'], ['later', 'Later']] }
    : { ic: 'download', msg: `Update available: Kiln ${s.version}`, badge: 'Update available', act: 'download', actions: [['download', 'Download and update'], ['later', 'Later']] }),
  downloading: (s) => ({ ic: 'download', msg: `Downloading Kiln ${s.version}`, badge: s.percent == null ? 'Downloading' : `Downloading ${s.percent}%`, progress: s.percent ?? true, actions: [] }),
  ready: (s) => ({ ic: 'circle-check', msg: `Kiln ${s.version} is ready. Restart to update.`, badge: 'Restart to update', act: 'install', actions: [['install', 'Restart']] }),
  error: (s) => ({ ic: 'triangle-alert', msg: s.message || 'The update failed.', badge: 'Update failed', act: 'download', actions: [['download', 'Try again']] }),
};

// Pure: what to show for a state. popped is the key of the version whose toast already popped in this app start.
export function updateView(s, popped) {
  const make = Object.hasOwn(VIEWS, s?.status) ? VIEWS[s.status] : null;
  if (!make) return null;
  const view = make(s);
  const key = s.web ? 'web' : s.version;
  return { ...view, key, pop: s.status !== 'available' || key !== popped };
}

let deps = null; // { toast, hasUnsent, onReconnect }
let current = null; // the last state
let popped = null; // key of the version whose toast already popped
let toastEl = null;

const desk = () => globalThis.kilnDesktop?.update;
const fail = (e) => deps.toast(e?.message || 'The update failed.', 'triangle-alert');
function call(fn) { try { Promise.resolve(fn()).catch(fail); } catch (e) { fail(e); } }
// A reload would drop edits that have not reached the server, so ask the user to reconnect first.
function reload() {
  if (deps.hasUnsent()) return deps.toast('Your edits have not reached the server yet. Reconnect, then reload.', 'info');
  location.reload();
}
const ACTIONS = { download: () => desk().download(), install: () => desk().install(), reload, later: () => {} };
const run = (key) => call(ACTIONS[key]);

function paint() {
  const v = updateView(current, popped);
  const item = document.getElementById('sb-update');
  if (item) { item.hidden = !v; if (v) { item.querySelector('span').textContent = v.badge; item.setAttribute('aria-label', v.badge); } }
  if (!v) return toastEl?.remove();
  if (!v.pop || !document.getElementById('toasts')) return;
  toastEl?.remove();
  toastEl = deps.toast(v.msg, v.ic, v.actions.map(([k, label]) => ({ label, run: () => run(k) })), { sticky: true, progress: v.progress });
  if (current.status === 'available') popped = v.key;
}

// The status bar item. statusbar.js renders it, so a shell render keeps the badge.
export function updateItemHtml() {
  const v = updateView(current, popped);
  return `<button class="sb-item" id="sb-update" data-act="update" title="Kiln update" aria-label="${v?.badge ?? 'Kiln update'}" ${v ? '' : 'hidden'}>${icon('download', 14)}<span>${v?.badge ?? ''}</span></button>`;
}
// The status bar item was clicked: run the action its badge offers.
export function badgeClick() {
  const v = updateView(current, popped);
  if (v?.act) run(v.act);
}
// Shows a toast that was due before the shell existed. Call after the shell renders.
export function repaintUpdates() { if (deps) paint(); }

// Call once at startup. d: { toast, hasUnsent, onReconnect, dev, inPage }.
export function initUpdates(d) {
  deps = d;
  if (desk()) return desk().onState((s) => { current = s; paint(); });
  // Vite dev has no deployed build to compare with; the Claude edition runs Kiln's server in the page.
  if (d.dev || d.inPage) return;
  const running = document.querySelector('script[type="module"][src]')?.src;
  let last = Date.now(), timer = 0, hiddenAt = 0; // the page was just served, so its first check waits a full gap
  const check = () => {
    if (timer || current?.web) return;
    timer = setTimeout(async () => {
      timer = 0; last = Date.now();
      try {
        const html = await (await fetch(location.href, { cache: 'no-store' })).text();
        if (isNewBuild(running, html, location.href)) { current = { status: 'available', web: true }; paint(); }
      } catch { /* offline: the next reconnect or return to the tab checks again */ }
    }, checkDelay(Date.now(), last, Math.random() * CHECK_JITTER_MS));
  };
  d.onReconnect(check); // a deploy restarts the server, which drops every socket
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else if (Date.now() - hiddenAt > CHECK_GAP_MS) check();
  });
}

// The version for About: the desktop app's, else the server's.
export async function currentVersion() {
  try {
    if (globalThis.kilnDesktop?.version) return String(await globalThis.kilnDesktop.version());
    return (await get('/api/health')).version ?? '';
  } catch { return ''; }
}
