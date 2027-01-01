// Bottom panel (VS Code style) in the #panel slot of the workspace: Problems, Output (program stdio), Debug Console
// (the live preview's console, see preview.js), Terminal (term.* session), plus a Watch tab for each teammate terminal
// the user opens (shared terminals, see watch.js).
import { on, request, send } from '../realtime.js';
import { get } from '../api.js';
import { icon } from '../icons.js';
import { createTerminal } from './terminal.js';
import { SHARE_MODES, teammateTerminals, peopleLine } from './sharing.js';
import { openWatch } from './watch.js';
import { isUntitled, namesPage } from './unsaved.js';
import { wantsOutputFocus, isTyping, QUIET_MS } from './output-focus.js';
import './run.css';

const HEIGHT_KEY = 'kiln.panelH';
const DEFAULT_H = 240;
const MIN_H = 100;
const MAX_FRAC = 0.8; // of the editor area (#main)
const DIM = (s) => `\x1b[90m${s}\x1b[39m`;
const RED = (s) => `\x1b[31m${s}\x1b[39m`;
const SEV_ICON = { error: 'circle-alert', warning: 'triangle-alert', info: 'info', hint: 'info' };
const extOf = (p) => (/\.([^./]+)$/.exec(p)?.[1] ?? '').toLowerCase();

// me() -> { id, role } of the signed-in user in the open project. host is the #panel slot; this module fills it.
// resolveRun(path) -> { language?, sha? (of the text to run) } to run, or null to stop. The host decides the language of an Untitled file.
// pageFor(path) -> the page a website file shows in the preview, or null. Run on such a file opens that page.
// canRun() says if this user may run code. onNoFile() runs when no tab is open; onNotRunnable(path) when the open file
// cannot run. The host shows a list of files to pick from in both cases.
// onApi() runs each time the API tab is shown (src/apitester draws into apiHost).
export function mountRunPanel(host, { getProjectId, getActivePath, onOpenLocation, onDiagnostics, onPreview, me, resolveRun, pageFor, canRun, onNoFile, onNotRunnable, onApi }) {
  const panel = host;
  const main = host.parentElement; // #main: the height of the panel is a share of it
  panel.classList.add('run-panel');
  panel.setAttribute('aria-label', 'Panel');
  panel.hidden = true;
  panel.innerHTML = `
    <div class="run-resize" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="Resize panel" aria-valuemin="${MIN_H}" title="Drag to resize"></div>
    <div class="run-head">
      <div class="run-tabs" role="tablist" aria-label="Panel views">
        <button class="tab" role="tab" id="run-tab-problems" aria-controls="run-view-problems" data-tab="problems" aria-selected="false" tabindex="-1">Problems <span class="badge accent" hidden>0</span></button>
        <button class="tab" role="tab" id="run-tab-output" aria-controls="run-view-output" data-tab="output" aria-selected="true" tabindex="0">Output</button>
        <button class="tab" role="tab" id="run-tab-debug" aria-controls="run-view-debug" data-tab="debug" aria-selected="false" tabindex="-1">Debug Console</button>
        <button class="tab" role="tab" id="run-tab-terminal" aria-controls="run-view-terminal" data-tab="terminal" aria-selected="false" tabindex="-1">Terminal</button>
        <button class="tab" role="tab" id="run-tab-api" aria-controls="run-view-api" data-tab="api" aria-selected="false" tabindex="-1">API</button>
      </div>
      <div class="run-acts">
        <span class="run-status" role="status" aria-live="polite"></span>
        <button class="icon-btn run-stop" data-act="run-stop" aria-label="Stop the program" title="Stop (Ctrl+C in the output)" hidden>${icon('square', 14)}</button>
        <span class="run-act-output">
          <select class="run-channel" aria-label="Output channel"><option>Kiln Run</option></select>
        </span>
        <span class="run-act-terminal" hidden>
          <select class="run-picker" aria-label="Choose terminal"><option value="">Your terminal</option></select>
          <button class="icon-btn" data-act="run-term-new" aria-label="New terminal" title="New Terminal">${icon('plus', 14)}</button>
          <label class="run-share-label"><span class="sr">Share this terminal</span><select class="run-share" aria-label="Share this terminal" disabled>${SHARE_MODES.map((m) => `<option value="${m.id}">${m.label}</option>`).join('')}</select></label>
          <button class="icon-btn" data-act="run-term-kill" aria-label="Kill terminal" title="Kill the Terminal" disabled>${icon('trash-2', 14)}</button>
        </span>
        <button class="icon-btn" data-act="run-max" aria-label="Maximize panel" title="Maximize Panel Size">${icon('chevron-up', 14)}</button>
        <button class="icon-btn" data-act="close" aria-label="Close panel" title="Close Panel">${icon('x', 14)}</button>
      </div>
    </div>
    <div class="run-views">
      <div class="run-view run-problems" role="tabpanel" id="run-view-problems" aria-labelledby="run-tab-problems" hidden>
        <ul></ul>
        <p class="run-empty">No problems</p>
      </div>
      <div class="run-view" role="tabpanel" id="run-view-output" aria-labelledby="run-tab-output">
        <div class="run-bar" hidden>
          <span class="badge run-lang" hidden></span>
          <input class="input run-args" type="text" aria-label="Program arguments" placeholder="Arguments" spellcheck="false" autocomplete="off">
          <button class="btn ghost" data-act="preview" title="Open live preview">${icon('monitor', 14)} Preview</button>
          <button class="btn primary run-go" data-act="run" aria-keyshortcuts="Control+F5 Control+Enter" title="Run (Ctrl+F5)"></button>
        </div>
        <div class="run-xterm run-out"></div>
      </div>
      <div class="run-view run-dbg" role="tabpanel" id="run-view-debug" aria-labelledby="run-tab-debug" hidden></div>
      <div class="run-view run-api" role="tabpanel" id="run-view-api" aria-labelledby="run-tab-api" hidden></div>
      <div class="run-view" role="tabpanel" id="run-view-terminal" aria-labelledby="run-tab-terminal" hidden>
        <div class="run-share-bar"><span class="run-people" aria-live="polite"></span></div>
        <div class="run-xterm run-pty"></div>
      </div>
    </div>`;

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
  const dbgHost = $('.run-dbg');
  const picker = $('.run-picker');
  const shareSel = $('.run-share');
  const killBtn = $('[data-act=run-term-kill]');
  const maxBtn = $('[data-act=run-max]');
  const sharePeople = $('.run-share-bar .run-people');
  const viewsEl = $('.run-views');
  const actsOutput = $('.run-act-output');
  const actsTerm = $('.run-act-terminal');

  let out = null; // program output xterm, created on first show
  let pty = null; // terminal-tab xterm, created on first view
  let langs = null; // /api/run/languages, null until loaded
  let view = 'output';
  let running = false, starting = false, killAfterStart = false, userKilled = false;
  let runId = null, heldRun = [];
  let termId = null, opening = false, heldPty = [];
  let shareMode = 'off'; // mode of our own terminal, as the server last confirmed it
  const watches = new Map(); // termId -> { watch, tab, view } for each open Watch tab
  let teamTerms = new Map(); // termId -> teammate terminal, for the picker
  let listedFor = null; // project the shared-terminal list was last fetched for
  let typed = ''; // stdin line being typed in the Output tab; sent on Enter
  let inputClosed = false; // Ctrl+D ended the input of this run
  let diags = [];
  const collapsedFiles = new Set(); // problem files the user folded
  let maximized = false;
  let unsavedRun = false; // the run in progress is of an Untitled file: offer saving when it ends well
  // Focus moves to the output only for a program that waits for input (see output-focus.js).
  let lastEndedLine = true, lastOutputAt = 0, typedInEditor = false, promptTimer = 0;
  const onDocKey = (e) => { if (isTyping(e) && e.target.closest?.('.monaco-editor')) typedInEditor = true; };
  document.addEventListener('keydown', onDocKey, true); // removed in dispose: the panel is made again after each sign-in
  let unsavedJs = false; // ...and it is JavaScript: a page-only name (document, window) hints at a website
  let pageHint = false; // the output named document or window as missing
  let busy = false; // a run is being set up: the host may be asking which language or file to use

  const setStatus = (text, tone = '') => { statusEl.textContent = text; statusEl.className = `run-status ${tone}`; };

  function setRunning(on) {
    running = on;
    $('.run-stop').hidden = !on;
    paintRunBtn();
    refresh();
  }

  // Disabled while the start request is out, so a second press cannot start a run or stop it by accident.
  function paintRunBtn() {
    const label = !running ? 'Run' : starting ? 'Starting…' : 'Stop';
    runBtn.innerHTML = `${icon(running ? 'square' : 'play', 14)}<span>${label}</span>`;
    runBtn.title = running ? 'Stop' : 'Run (Ctrl+F5)';
    runBtn.disabled = starting;
  }

  const langFor = (p) => langs?.find((l) => (l.extensions ?? []).some((e) => e.replace(/^\./, '').toLowerCase() === extOf(p)));

  // Call when the active file changes; the host decides when that happens.
  function refresh() {
    const path = getActivePath();
    const lang = path && langs ? langFor(path) : null;
    langEl.hidden = !langs;
    const page = pageFor?.(path); // a website file: Run shows its preview
    langEl.textContent = !path ? 'No file' : !langs ? '' : lang ? (lang.available === false ? `${lang.name} (not installed)` : lang.name) : page ? 'Website' : 'No runner';
    langEl.title = lang?.version ?? '';
    const untitled = isUntitled(path); // the host picks its language when it runs
    // Run stays on: where a file cannot run, it offers the files that can. Only the tooltip says why.
    if (!running) runBtn.title = canRun && !canRun() ? 'Viewers can’t run code' : page ? 'Show the website preview' : !path || lang || untitled || !langs ? 'Run (Ctrl+F5)' : `No runner for ${extOf(path) ? '.' + extOf(path) : 'this file'} files. Run lists the files Kiln can run`;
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
      if (inputClosed) return;
      if (ch === '\r') { out.write('\r\n'); send({ t: 'run.stdin', runId, data: `${typed}\n` }); typed = ''; }
      else if (ch === '\x7f') { if (typed) { typed = typed.slice(0, -1); out.write('\b \b'); } }
      else if (ch === '\x04') { // Ctrl+D: send the typed text as it is, else end the input (the program sees end of file)
        if (typed) { send({ t: 'run.stdin', runId, data: typed }); typed = ''; }
        else { inputClosed = true; send({ t: 'run.stdin.end', runId }); out.write(`${DIM('[end of input]')}\r\n`); }
      }
      else if (ch >= ' ') { typed += ch; out.write(ch); }
    }
  }

  function onRunMsg(m) {
    if (!runId) { if (starting) heldRun.push(m); return; } // output can overtake the run.start reply
    if (m.runId !== runId) return;
    if (m.t === 'run.output') {
      if (namesPage(m.data)) pageHint = true;
      out.write(m.stream === 'stderr' ? RED(m.data) : m.stream === 'system' ? DIM(m.data) : m.data);
      if (m.stream !== 'system') {
        // shortcut: a prompt is any output that ends without a newline and then goes quiet; that is how input() shows it. Upgrade: ask the server when stdin is read.
        lastEndedLine = /[\r\n]$/.test(m.data);
        lastOutputAt = Date.now();
        clearTimeout(promptTimer);
        if (!lastEndedLine) promptTimer = setTimeout(() => {
          if (wantsOutputFocus({ endedLine: lastEndedLine, quietMs: Date.now() - lastOutputAt, running: !!runId, typedInEditor })) out.focus();
        }, QUIET_MS);
      }
    }
    else if (m.t === 'run.waiting') { if (!typedInEditor) out.focus(); } // the server saw it wait for input; the timer above is for when it cannot
    else if (m.t === 'run.exit') finish(m);
  }

  function finish(m) {
    runId = null;
    typed = '';
    inputClosed = false;
    const secs = ((m.durationMs ?? 0) / 1000).toFixed(1);
    let text, tone;
    if (m.timedOut) { text = `Timed out after ${secs} s`; tone = 'warn'; }
    else if (userKilled) { text = 'Stopped'; tone = 'warn'; }
    else if (m.signal) { text = `Killed by ${m.signal}`; tone = 'warn'; }
    else if (m.error || m.code == null) { text = m.error ?? 'Ended without an exit code'; tone = 'err'; } // the sandbox failed, or the program never started
    else { text = m.code === 0 ? `Done in ${secs} s` : `Exited with code ${m.code} in ${secs} s`; tone = m.code === 0 ? 'ok' : 'err'; }
    userKilled = false;
    setRunning(false);
    setStatus(text, tone);
    out.write(`\r\n${DIM(`[${text}]`)}\r\n`);
    if (unsavedRun && m.code === 0 && !m.timedOut && !m.signal) out.write(`${DIM('This file has no name yet. Press Ctrl+S to name it.')}\r\n`);
    if (unsavedJs && pageHint) out.write(`${DIM('document and window exist only in a web page. Save this as index.html and press Run to see it.')}\r\n`);
    unsavedRun = unsavedJs = pageHint = false;
    diags = m.diagnostics ?? [];
    renderProblems();
    onDiagnostics?.(diags);
  }

  async function run() {
    if (running) return setStatus('Already running. Press Stop to end it.', 'warn');
    toggle(true);
    const projectId = getProjectId();
    if (!projectId) return setStatus('Open a project to run files', 'warn');
    if (canRun && !canRun()) return setStatus('Viewers can’t run code. Ask an Editor to run it.', 'warn');
    if (busy) return setStatus('Already starting…', 'busy');
    const entry = getActivePath();
    if (!entry) return onNoFile?.();
    busy = true;
    let plan;
    try { plan = resolveRun ? await resolveRun(entry) : {}; } finally { busy = false; }
    if (!plan) return;
    if (langs && !langFor(entry) && !plan.language) return onNotRunnable?.(entry);
    unsavedRun = isUntitled(entry);
    unsavedJs = unsavedRun && plan.language === 'javascript';
    pageHint = false;
    select('output');
    out.clear(); // focus stays where it is; the output takes it only when the program waits for input
    typedInEditor = false; lastEndedLine = true; clearTimeout(promptTimer);
    typed = '';
    inputClosed = false;
    diags = [];
    renderProblems();
    onDiagnostics?.([]);
    const args = argsEl.value.trim() ? argsEl.value.trim().split(/\s+/) : [];
    out.write(`${DIM(`$ ${[entry, ...args].join(' ')}`)}\r\n`);
    starting = true;
    setRunning(true);
    setStatus('Running…', 'busy');
    try {
      const r = await request({ t: 'run.start', projectId, entry, args, ...(plan.language ? { language: plan.language } : {}), ...(plan.sha ? { sha: plan.sha } : {}) });
      starting = false;
      runId = r.runId;
      paintRunBtn();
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

  // ---------- Problems tab: a tree of files, each with its problems ----------
  function renderProblems() {
    const groups = new Map();
    for (const d of diags) {
      if (!groups.has(d.file)) groups.set(d.file, []);
      groups.get(d.file).push(d);
    }
    problemsList.replaceChildren(...[...groups].map(([file, list]) => {
      const li = document.createElement('li');
      const folded = collapsedFiles.has(file);
      const head = document.createElement('button');
      head.className = 'run-file';
      head.setAttribute('aria-expanded', String(!folded));
      head.innerHTML = icon('chevron-down', 14, 'run-chev');
      head.append(
        Object.assign(document.createElement('span'), { className: 'run-file-name', textContent: file }),
        Object.assign(document.createElement('span'), { className: 'badge run-file-count', textContent: list.length }),
      );
      head.addEventListener('click', () => { if (!collapsedFiles.delete(file)) collapsedFiles.add(file); renderProblems(); });
      const ul = document.createElement('ul');
      ul.hidden = folded;
      ul.replaceChildren(...list.map((d) => {
        const row = document.createElement('li');
        const b = document.createElement('button');
        b.className = `run-prob sev-${d.severity}`;
        b.title = `${d.file}:${d.line}:${d.column}`;
        b.innerHTML = icon(SEV_ICON[d.severity] ?? 'info', 14);
        const msg = Object.assign(document.createElement('span'), { className: 'run-msg', textContent: d.message });
        const loc = Object.assign(document.createElement('span'), { className: 'run-loc mono', textContent: `[Ln ${d.line}, Col ${d.column}]` });
        b.append(msg, loc);
        b.addEventListener('click', () => onOpenLocation?.(d.file, d.line, d.column));
        row.className = 'run-row';
        row.append(b);
        return row;
      }));
      li.append(head, ul);
      return li;
    }));
    problemsBadge.hidden = !diags.length;
    problemsBadge.textContent = diags.length;
    problemsEmpty.hidden = diags.length > 0;
    window.dispatchEvent(new CustomEvent('kiln:problems', {
      detail: {
        errors: diags.filter((d) => d.severity === 'error').length,
        warnings: diags.filter((d) => d.severity === 'warning').length,
      },
    }));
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

  // Drops our session on the client and asks the server to close it.
  function endTerm() {
    const id = termId;
    if (!id) return;
    termId = null;
    shareMode = 'off';
    syncShare();
    request({ t: 'term.close', termId: id }).catch((e) => setStatus(e.message, 'err'));
  }

  function newTerminal() {
    const hadPty = !!pty;
    endTerm();
    if (panel.hidden) toggle(true);
    select('terminal'); // the first visit creates the xterm and opens a session
    if (hadPty && !opening) { pty.clear(); openTerm(); }
  }

  // ---------- Sharing our terminal, and teammates' shared terminals ----------
  function syncShare() {
    shareSel.disabled = !termId;
    shareSel.value = shareMode;
    killBtn.disabled = !termId;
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

  killBtn.addEventListener('click', () => {
    if (!termId) return;
    endTerm();
    pty.write(`\r\n${DIM('Terminal killed, press Enter to start a new one')}\r\n`);
  });
  $('[data-act=run-term-new]').addEventListener('click', () => newTerminal());

  // The picker lists our terminal and the teammates' shared terminals; a teammate's opens a Watch tab.
  picker.addEventListener('change', () => {
    const t = teamTerms.get(picker.value);
    if (t) openWatchTab(t);
    else select('terminal');
  });

  function syncPicker() {
    const name = view.startsWith('watch-') ? view.slice(6) : '';
    if ([...picker.options].some((o) => o.value === name)) picker.value = name;
  }

  // Lists the teammates' shared terminals of the open project in the picker.
  async function refreshShared() {
    const projectId = getProjectId();
    listedFor = projectId;
    let list = [];
    if (projectId) {
      try {
        const { terminals } = await request({ t: 'term.list', projectId });
        if (getProjectId() === projectId) list = teammateTerminals(terminals, me().id); // else the project changed while listing
        else return;
      } catch {
        list = [];
      }
    }
    teamTerms = new Map(list.map((t) => [t.termId, t]));
    picker.replaceChildren(
      new Option('Your terminal', ''),
      ...list.map((t) => new Option(`${t.owner.name}'s terminal`, t.termId)),
    );
    syncPicker();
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
    for (const v of viewsEl.querySelectorAll(':scope > .run-view')) v.hidden = v.id !== `run-view-${name}`;
    actsOutput.hidden = name !== 'output';
    actsTerm.hidden = name !== 'terminal';
    syncPicker();
    if (name === 'output') ensureOut();
    if (name === 'api') onApi?.();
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

  // ---------- Visibility, height, maximize ----------
  function toggle(open = panel.hidden) {
    panel.hidden = !open;
    if (open) { select(view); refresh(); refreshShared(); }
  }
  const show = (name) => { if (panel.hidden) toggle(true); select(name); };

  const clampH = (h) => {
    const H = main.clientHeight;
    return Math.round(Math.min(Math.max(h, MIN_H), H > 0 ? H * MAX_FRAC : Infinity));
  };
  const setH = (h) => {
    const v = clampH(h);
    main.style.setProperty('--panel-h', `${v}px`); // .bottom-panel reads it
    handle.setAttribute('aria-valuenow', v);
    return v;
  };
  let height = setH(Number(localStorage.getItem(HEIGHT_KEY)) || DEFAULT_H);

  function setMax(on) {
    maximized = on;
    panel.classList.toggle('maximized', on);
    maxBtn.innerHTML = icon(on ? 'chevron-down' : 'chevron-up', 14);
    const label = on ? 'Restore Panel Size' : 'Maximize Panel Size';
    maxBtn.title = label;
    maxBtn.setAttribute('aria-label', label);
  }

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

  const mainRo = new ResizeObserver(() => { height = setH(height); });
  mainRo.observe(main);

  // ---------- Controls ----------
  runBtn.addEventListener('click', () => (running ? stop() : run()));
  $('[data-act=run-stop]').addEventListener('click', stop);
  $('[data-act=preview]').addEventListener('click', () => onPreview?.());
  $('[data-act=close]').addEventListener('click', () => toggle(false));
  maxBtn.addEventListener('click', () => setMax(!maximized));
  argsEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });

  // ---------- Realtime ----------
  const offs = [
    on('run.output', onRunMsg),
    on('run.exit', onRunMsg),
    on('run.waiting', onRunMsg),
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
  renderProblems();

  return {
    run,
    stop,
    toggle,
    show,
    newTerminal,
    refresh,
    debugHost: dbgHost, // the Debug Console tab; the preview mounts its console here
    apiHost: $('.run-api'), // the API tab (src/apitester)
    toggleTerminal() { if (!panel.hidden && view === 'terminal') toggle(false); else show('terminal'); },
    dispose() {
      offs.forEach((off) => off());
      document.removeEventListener('keydown', onDocKey, true);
      mainRo.disconnect();
      if (runId) request({ t: 'run.kill', runId }).catch(() => {});
      if (termId) request({ t: 'term.close', termId }).catch(() => {});
      for (const id of [...watches.keys()]) closeWatchTab(id);
      out?.dispose();
      pty?.dispose();
      panel.classList.remove('run-panel', 'maximized');
      panel.innerHTML = '';
      panel.hidden = true;
    },
  };
}
