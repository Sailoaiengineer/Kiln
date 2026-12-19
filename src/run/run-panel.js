// Bottom run panel for the code workspace: Run/Stop, Output (program stdio), Terminal (term.* session), Problems,
// plus a Watch tab for each teammate terminal the user opens (shared terminals, see watch.js).
import { on, request, send } from '../realtime.js';
import { get } from '../api.js';
import { icon } from '../icons.js';
import { createTerminal } from './terminal.js';
import { SHARE_MODES, teammateTerminals, peopleLine } from './sharing.js';
import { openWatch } from './watch.js';
import './run.css';

const HEIGHT_KEY = 'kiln.run.height';
const MIN_H = 120;
const DIM = (s) => `\x1b[90m${s}\x1b[39m`;
const RED = (s) => `\x1b[31m${s}\x1b[39m`;
const SEV_ICON = { error: 'circle-alert', warning: 'triangle-alert', info: 'info', hint: 'info' };
const extOf = (p) => (/\.([^./]+)$/.exec(p)?.[1] ?? '').toLowerCase();

// me() -> { id, role } of the signed-in user in the open project.
export function mountRunPanel(host, { getProjectId, getActivePath, onOpenLocation, onDiagnostics, onPreview, me }) {
  const panel = document.createElement('section');
  panel.className = 'run-panel';
  panel.setAttribute('aria-label', 'Run panel');
  panel.hidden = true;
  panel.innerHTML = `
    <div class="run-resize" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="Resize run panel" aria-valuemin="${MIN_H}" title="Drag to resize"></div>
    <div class="run-head">
      <div class="tabs" role="tablist" aria-label="Run views">
        <button class="tab" role="tab" id="run-tab-output" aria-controls="run-view-output" data-tab="output" aria-selected="true" tabindex="0">Output</button>
        <button class="tab" role="tab" id="run-tab-terminal" aria-controls="run-view-terminal" data-tab="terminal" aria-selected="false" tabindex="-1">Terminal</button>
        <button class="tab" role="tab" id="run-tab-problems" aria-controls="run-view-problems" data-tab="problems" aria-selected="false" tabindex="-1">Problems <span class="badge accent" hidden>0</span></button>
      </div>
      <span class="run-status" role="status" aria-live="polite"></span>
      <button class="icon-btn" data-act="close" aria-label="Hide run panel" title="Hide run panel">${icon('x', 14)}</button>
    </div>
    <div class="run-bar">
      <span class="badge run-lang" hidden></span>
      <input class="input run-args" type="text" aria-label="Program arguments" placeholder="Arguments" spellcheck="false" autocomplete="off">
      <button class="btn ghost" data-act="preview" title="Open live preview">${icon('monitor', 14)} Preview</button>
      <button class="btn primary run-go" data-act="run" aria-keyshortcuts="Control+Enter" title="Run (Ctrl+Enter)"></button>
    </div>
    <div class="run-views">
      <div class="run-view" role="tabpanel" id="run-view-output" aria-labelledby="run-tab-output"><div class="run-xterm run-out"></div></div>
      <div class="run-view" role="tabpanel" id="run-view-terminal" aria-labelledby="run-tab-terminal" hidden>
        <div class="run-share-bar">
          <label class="run-share-label">Share <select class="input run-share" aria-label="Share this terminal" disabled>${SHARE_MODES.map((m) => `<option value="${m.id}">${m.label}</option>`).join('')}</select></label>
          <span class="run-people" aria-live="polite"></span>
          <div class="run-shared" role="group" aria-label="Teammates' shared terminals"></div>
        </div>
        <div class="run-xterm run-pty"></div>
      </div>
      <div class="run-view run-problems" role="tabpanel" id="run-view-problems" aria-labelledby="run-tab-problems" hidden>
        <ul></ul>
        <p class="run-empty">No problems</p>
      </div>
    </div>`;
  host.appendChild(panel);

  const $ = (s) => panel.querySelector(s);
  const tabs = $('[role=tablist]');
  const handle = $('.run-resize');
  const statusEl = $('.run-status');
  const langEl = $('.run-lang');
  const argsEl = $('.run-args');
  const runBtn = $('.run-go');
  const problemsList = $('.run-problems ul');
  const problemsEmpty = $('.run-empty');
  const problemsBadge = $('#run-tab-problems .badge');
  const outHost = $('.run-out');
  const ptyHost = $('.run-pty');
  const shareSel = $('.run-share');
  const sharePeople = $('.run-share-bar .run-people');
  const sharedEl = $('.run-shared');
  const viewsEl = $('.run-views');

  let out = null; // program output xterm, created on first show
  let pty = null; // terminal-tab xterm, created on first view
  let langs = null; // /api/run/languages, null until loaded
  let view = 'output';
  let running = false, starting = false, killAfterStart = false, userKilled = false;
  let runId = null, heldRun = [];
  let termId = null, opening = false, heldPty = [];
  let shareMode = 'off'; // mode of our own terminal, as the server last confirmed it
  const watches = new Map(); // termId -> { watch, tab, view } for each open Watch tab
  let listedFor = null; // project the shared-terminal list was last fetched for
  let typed = ''; // stdin line being typed in the Output tab; sent on Enter
  let diags = [];

  const setStatus = (text, tone = '') => { statusEl.textContent = text; statusEl.className = `run-status ${tone}`; };

  function setRunning(on) {
    running = on;
    runBtn.innerHTML = `${icon(on ? 'square' : 'play', 14)}<span>${on ? 'Stop' : 'Run'}</span>`;
    runBtn.title = on ? 'Stop' : 'Run (Ctrl+Enter)';
    refresh();
  }

  const langFor = (p) => langs?.find((l) => (l.extensions ?? []).some((e) => e.replace(/^\./, '').toLowerCase() === extOf(p)));

  // Call when the active file changes; the host decides when that happens.
  function refresh() {
    const path = getActivePath();
    const lang = path && langs ? langFor(path) : null;
    langEl.hidden = !langs;
    langEl.textContent = !path ? 'No file' : !langs ? '' : lang ? (lang.available === false ? `${lang.name} (not installed)` : lang.name) : 'No runner';
    langEl.title = lang?.version ?? '';
    runBtn.disabled = !running && (!path || (!!langs && !lang));
    if (getProjectId() !== listedFor) refreshShared(); // the shared list belongs to one project
  }

  get('/api/run/languages')
    .then((l) => { langs = l; refresh(); })
    .catch((e) => setStatus(`Languages unavailable: ${e.message}`, 'warn'));

  // ---------- Output tab: program stdio ----------
  function ensureOut() {
    out ??= createTerminal(outHost, { convertEol: true, onData: onOutInput });
  }

  // Pipes have no tty, so echo and line-edit locally, then send the whole line on Enter.
  function onOutInput(d) {
    if (d === '\x03') return stop();
    if (!runId || d.startsWith('\x1b')) return;
    for (const ch of d) {
      if (ch === '\r') { out.write('\r\n'); send({ t: 'run.stdin', runId, data: `${typed}\n` }); typed = ''; }
      else if (ch === '\x7f') { if (typed) { typed = typed.slice(0, -1); out.write('\b \b'); } }
      else if (ch >= ' ') { typed += ch; out.write(ch); }
    }
  }

  function onRunMsg(m) {
    if (!runId) { if (starting) heldRun.push(m); return; } // output can overtake the run.start reply
    if (m.runId !== runId) return;
    if (m.t === 'run.output') out.write(m.stream === 'stderr' ? RED(m.data) : m.stream === 'system' ? DIM(m.data) : m.data);
    else if (m.t === 'run.exit') finish(m);
  }

  function finish(m) {
    runId = null;
    typed = '';
    const secs = ((m.durationMs ?? 0) / 1000).toFixed(1);
    let text, tone;
    if (m.timedOut) { text = `Timed out after ${secs} s`; tone = 'warn'; }
    else if (userKilled) { text = 'Killed'; tone = 'warn'; }
    else if (m.signal) { text = `Killed by ${m.signal}`; tone = 'warn'; }
    else { text = `Exited ${m.code} in ${secs} s`; tone = m.code === 0 ? 'ok' : 'err'; }
    userKilled = false;
    setRunning(false);
    setStatus(text, tone);
    out.write(`\r\n${DIM(`[${text}]`)}\r\n`);
    diags = m.diagnostics ?? [];
    renderProblems();
    onDiagnostics?.(diags);
  }

  async function run() {
    if (running) return;
    const projectId = getProjectId();
    const entry = getActivePath();
    toggle(true);
    if (!projectId || !entry) return setStatus('Open a file to run', 'warn');
    if (langs && !langFor(entry)) return setStatus('No runner for this file type', 'warn');
    select('output');
    out.clear();
    out.focus();
    typed = '';
    diags = [];
    renderProblems();
    onDiagnostics?.([]);
    const args = argsEl.value.trim() ? argsEl.value.trim().split(/\s+/) : [];
    out.write(`${DIM(`$ ${[entry, ...args].join(' ')}`)}\r\n`);
    setRunning(true);
    starting = true;
    setStatus('Running…', 'busy');
    try {
      const r = await request({ t: 'run.start', projectId, entry, args });
      starting = false;
      runId = r.runId;
      const held = heldRun;
      heldRun = [];
      for (const m of held) onRunMsg(m);
      if (killAfterStart) { killAfterStart = false; stop(); }
    } catch (e) {
      starting = false;
      heldRun = [];
      killAfterStart = false;
      setRunning(false);
      setStatus(e.message, 'err');
      out.write(`${RED(e.message)}\r\n`);
    }
  }

  function stop() {
    if (!running) return;
    if (!runId) { killAfterStart = true; return; }
    userKilled = true;
    request({ t: 'run.kill', runId }).catch((e) => setStatus(e.message, 'err'));
  }

  // ---------- Problems tab ----------
  function renderProblems() {
    problemsList.replaceChildren(...diags.map((d) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.className = `run-prob sev-${d.severity}`;
      b.innerHTML = icon(SEV_ICON[d.severity] ?? 'info', 14);
      const loc = Object.assign(document.createElement('span'), { className: 'run-loc mono', textContent: `${d.file}:${d.line}:${d.column}` });
      const msg = Object.assign(document.createElement('span'), { className: 'run-msg', textContent: d.message });
      b.append(loc, msg);
      b.addEventListener('click', () => onOpenLocation?.(d.file, d.line, d.column));
      li.append(b);
      return li;
    }));
    problemsBadge.hidden = !diags.length;
    problemsBadge.textContent = diags.length;
    problemsEmpty.hidden = diags.length > 0;
  }

  // ---------- Terminal tab: term.* session ----------
  // Enter restarts an ended or dropped session.
  function onPtyInput(d) {
    if (termId) send({ t: 'term.input', termId, data: d });
    else if (d.includes('\r') && !opening) openTerm();
  }

  async function openTerm() {
    const projectId = getProjectId();
    if (!projectId) return pty.write(`${RED('No project open')}\r\n`);
    opening = true;
    pty.write(`${DIM('Connecting…')}\r\n`);
    try {
      const { cols, rows } = pty.term;
      const r = await request({ t: 'term.open', projectId, cols, rows });
      termId = r.termId;
      shareMode = 'off';
      syncShare();
      send({ t: 'term.resize', termId, cols: pty.term.cols, rows: pty.term.rows });
      const held = heldPty;
      heldPty = [];
      for (const m of held) onPtyMsg(m);
    } catch (e) {
      heldPty = [];
      pty.write(`${RED(`Could not open terminal: ${e.message}`)}\r\n`);
    } finally {
      opening = false;
    }
  }

  function onPtyMsg(m) {
    if (!termId) { if (opening) heldPty.push(m); return; }
    if (m.termId !== termId) return;
    if (m.t === 'term.output') pty.write(m.data);
    else if (m.t === 'term.people') { shareMode = m.mode; syncShare(); sharePeople.textContent = peopleLine(m.people, me().id); }
    else if (m.t === 'term.exit') { termId = null; shareMode = 'off'; syncShare(); pty.write(`\r\n${DIM('Session ended, press Enter to restart')}\r\n`); }
  }

  // ---------- Sharing our terminal, and teammates' shared terminals ----------
  function syncShare() {
    shareSel.disabled = !termId;
    shareSel.value = shareMode;
    if (!termId) sharePeople.textContent = '';
  }

  shareSel.addEventListener('change', async () => {
    const id = termId, want = shareSel.value;
    if (!id) return;
    try {
      await request({ t: 'term.share', termId: id, mode: want });
      shareMode = want;
    } catch (e) {
      shareSel.value = shareMode;
      setStatus(e.message, 'err');
    }
  });

  // Lists the teammates' shared terminals of the open project as buttons that open a Watch tab.
  async function refreshShared() {
    const projectId = getProjectId();
    listedFor = projectId;
    if (!projectId) return sharedEl.replaceChildren();
    try {
      const { terminals } = await request({ t: 'term.list', projectId });
      if (getProjectId() !== projectId) return; // the project changed while listing
      sharedEl.replaceChildren(...teammateTerminals(terminals, me().id).map((t) => {
        const b = document.createElement('button');
        b.className = 'btn ghost run-watch-btn';
        const mode = SHARE_MODES.find((m) => m.id === t.mode)?.label ?? '';
        b.textContent = `${t.owner.name}'s terminal`;
        b.title = `${t.owner.name}'s terminal: ${mode}`;
        b.addEventListener('click', () => openWatchTab(t));
        return b;
      }));
    } catch {
      sharedEl.replaceChildren();
    }
  }

  // One Watch tab per teammate terminal; opening it again just selects the tab.
  function openWatchTab(t) {
    if (watches.has(t.termId)) return select(`watch-${t.termId}`);
    const name = `watch-${t.termId}`;
    const tab = document.createElement('button');
    tab.className = 'tab';
    tab.id = `run-tab-${name}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', `run-view-${name}`);
    tab.setAttribute('aria-selected', 'false');
    tab.tabIndex = -1;
    tab.dataset.tab = name;
    tab.textContent = `${t.owner.name}'s terminal`;
    const watchView = document.createElement('div');
    watchView.className = 'run-view';
    watchView.id = `run-view-${name}`;
    watchView.setAttribute('role', 'tabpanel');
    watchView.setAttribute('aria-labelledby', tab.id);
    watchView.hidden = true;
    tabs.appendChild(tab);
    viewsEl.appendChild(watchView);
    select(name); // shown first, so the xterm is sized when it opens
    const watch = openWatch(watchView, { termId: t.termId, owner: t.owner, getRole: () => me().role, getMe: me, onClose: () => closeWatchTab(t.termId) });
    watches.set(t.termId, { watch, tab, view: watchView });
    watch.focus();
  }

  function closeWatchTab(id) {
    const w = watches.get(id);
    if (!w) return;
    watches.delete(id);
    w.watch.close();
    w.tab.remove();
    w.view.remove();
    if (view === `watch-${id}`) select('output');
  }

  // ---------- Tabs ----------
  function select(name) {
    view = name;
    for (const b of tabs.querySelectorAll('[role=tab]')) {
      const on = b.dataset.tab === name;
      b.setAttribute('aria-selected', on);
      b.tabIndex = on ? 0 : -1;
    }
    for (const v of panel.querySelectorAll('.run-view')) v.hidden = v.id !== `run-view-${name}`;
    if (name === 'output') ensureOut();
    if (name === 'terminal') refreshShared();
    if (name === 'terminal' && !pty) {
      pty = createTerminal(ptyHost, {
        onData: onPtyInput,
        onResize: (cols, rows) => termId && send({ t: 'term.resize', termId, cols, rows }),
      });
      openTerm();
    }
  }

  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[role=tab]');
    if (!b) return;
    select(b.dataset.tab);
    if (b.dataset.tab === 'output') out.focus();
    if (b.dataset.tab === 'terminal') pty.focus();
    if (b.dataset.tab.startsWith('watch-')) watches.get(b.dataset.tab.slice(6))?.watch.focus();
  });

  tabs.addEventListener('keydown', (e) => {
    const list = [...tabs.querySelectorAll('[role=tab]')];
    const i = list.indexOf(document.activeElement);
    const j = { ArrowRight: (i + 1) % list.length, ArrowLeft: (i - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[e.key];
    if (i < 0 || j === undefined) return;
    e.preventDefault();
    list[j].focus();
    select(list[j].dataset.tab);
  });

  // ---------- Visibility, height ----------
  function toggle(open = panel.hidden) {
    panel.hidden = !open;
    if (open) { select(view); refresh(); refreshShared(); }
  }

  const clampH = (h) => {
    const H = host.clientHeight;
    return Math.round(Math.min(Math.max(h, MIN_H), H > 0 ? H * 0.7 : Infinity));
  };
  const setH = (h) => {
    const v = clampH(h);
    panel.style.height = `${v}px`;
    handle.setAttribute('aria-valuenow', v);
    return v;
  };
  let height = setH(Number(localStorage.getItem(HEIGHT_KEY)) || 260);

  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = panel.offsetHeight;
    handle.classList.add('drag');
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => { height = setH(startH + startY - ev.clientY); };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      handle.classList.remove('drag');
      localStorage.setItem(HEIGHT_KEY, height);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });

  handle.addEventListener('keydown', (e) => {
    const step = { ArrowUp: 16, ArrowDown: -16 }[e.key];
    if (!step) return;
    e.preventDefault();
    height = setH(panel.offsetHeight + step);
    localStorage.setItem(HEIGHT_KEY, height);
  });

  const hostRo = new ResizeObserver(() => { height = setH(height); });
  hostRo.observe(host);

  // ---------- Controls ----------
  runBtn.addEventListener('click', () => (running ? stop() : run()));
  $('[data-act=preview]').addEventListener('click', () => onPreview?.());
  $('[data-act=close]').addEventListener('click', () => toggle(false));
  argsEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });

  // ---------- Realtime ----------
  const offs = [
    on('run.output', onRunMsg),
    on('run.exit', onRunMsg),
    on('term.output', onPtyMsg),
    on('term.exit', onPtyMsg),
    on('term.people', onPtyMsg),
    on('term.shared', (m) => {
      if (m.termId === termId) { shareMode = m.mode; syncShare(); }
      if (!panel.hidden) refreshShared();
    }),
    on('rt.open', () => { if (!panel.hidden) refreshShared(); }),
    on('rt.close', () => {
      if (running) {
        runId = null;
        starting = false;
        heldRun = [];
        killAfterStart = false;
        setRunning(false);
        setStatus('Disconnected', 'err');
        out?.write(`\r\n${RED('Disconnected')}\r\n`);
      }
      if (termId) {
        termId = null;
        shareMode = 'off';
        syncShare();
        pty.write(`\r\n${RED('Disconnected, press Enter to restart')}\r\n`);
      }
    }),
  ];

  setRunning(false);

  return {
    run,
    stop,
    toggle,
    refresh,
    dispose() {
      offs.forEach((off) => off());
      hostRo.disconnect();
      if (runId) request({ t: 'run.kill', runId }).catch(() => {});
      if (termId) request({ t: 'term.close', termId }).catch(() => {});
      for (const id of [...watches.keys()]) closeWatchTab(id);
      out?.dispose();
      pty?.dispose();
      panel.remove();
    },
  };
}
