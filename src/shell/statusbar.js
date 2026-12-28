// VS Code-style status bar. Static markup comes from statusBarHtml(); the live values are set by the functions below.
import { icon } from '../icons.js';
import { brandMark } from '../brand.js';
import { runCommand } from './commands.js';

// Pure text for the live items.
export const cursorLabel = (line, col) => `Ln ${line}, Col ${col}`;
export const problemsSummary = (errors, warnings) => ({ errors: Math.max(0, errors | 0), warnings: Math.max(0, warnings | 0) });
export const onlineLabel = (n) => n > 0 ? `${n} online` : 'Only you';

export function statusBarHtml() {
  return `<div class="sb-left" id="sb-left">
      <button class="sb-item sb-remote" id="sb-remote" data-act="ws-menu" aria-haspopup="menu" title="Switch project">${brandMark(12)}<span id="sb-remote-name">Kiln</span></button>
      <button class="sb-item" id="sb-branch" title="Source Control">${icon('source-control', 14)}<span>main</span></button>
      <button class="sb-item" id="sb-sync" data-act="sync-status" aria-label="Sync status" title="Changes sync live with your team">${icon('sync', 14)}</button>
      <button class="sb-item" id="sb-problems" title="Problems">${icon('error', 14)}<span id="sb-err">0</span>${icon('warning', 14)}<span id="sb-warn">0</span></button>
      <span class="sb-item" id="sb-online">${icon('account', 14)}<span id="sb-online-text">Only you</span></span>
    </div>
    <div class="sb-right" id="sb-right">
      <span class="sb-item" id="sb-cursor" hidden>Ln 1, Col 1</span>
      <span class="sb-item">Spaces: 2</span>
      <span class="sb-item">UTF-8</span>
      <span class="sb-item">LF</span>
      <span class="mono sb-item" id="sb-lang">Plain text</span>
      <button class="sb-item" data-act="notifs" aria-label="Notifications" title="Notifications">${icon('bell', 14)}</button>
    </div>`;
}

// Connects the static items: wires the clicks that are not data-act. Called after each shell render.
export function initStatusBar(root = document) {
  root.querySelector('#sb-branch')?.addEventListener('click', () => { location.hash = 'scm'; });
  root.querySelector('#sb-problems')?.addEventListener('click', () => runCommand('workbench.actions.view.problems'));
}

const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };

export function setProject(name) { set('sb-remote-name', `Kiln: ${name || 'no project'}`); }
export function setOnline(n) { set('sb-online-text', onlineLabel(n)); }
// status comes from the project's sync connection; 'connecting' is skipped because it alternates with 'offline' while retrying.
export function setSync(status) {
  const el = document.getElementById('sb-sync'); if (!el || status === 'connecting') return;
  const on = status === 'connected';
  el.innerHTML = icon('sync', 14) + (on ? '' : '<span>Offline</span>');
  el.title = on ? 'Changes sync live with your team' : 'Not connected. Keep this tab open: your edits are saved when Kiln reconnects.';
}
export function setCursor(line, col) {
  const el = document.getElementById('sb-cursor'); if (!el) return;
  el.textContent = cursorLabel(line, col); el.hidden = false;
}
export function setProblems(errors, warnings) {
  const p = problemsSummary(errors, warnings);
  set('sb-err', String(p.errors)); set('sb-warn', String(p.warnings));
}

// Agents that report diagnostics fire `kiln:problems`; the listener is global, so it is attached once.
let listening = false;
if (!listening && typeof addEventListener === 'function') {
  listening = true;
  addEventListener('kiln:problems', (e) => setProblems(e.detail?.errors, e.detail?.warnings));
}
