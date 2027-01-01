// Run and Debug: the side bar view (Variables, Call Stack, Breakpoints), the floating debug toolbar over the editor,
// and the session's Debug Console. The program runs on This computer (server/modules/debug); this file only shows it.
import './debug.css';
import { icon } from '../icons.js';
import { createBreakpoints, debugKind, pausedLabel, firstFileFrame, endedLine } from './debug-model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX_LINES = 5000; // console lines kept

// host: { rt, toast, project() -> { id, canRun } | null, activePath(), openLocation(path, line), showSide(), showConsole(),
//   consoleHost() -> element, stageHost() -> element (over the editor), sideHost() -> element, editor() -> editor.js module | null,
//   saveAll() -> Promise }
export function createDebugger(host) {
  const S = { session: null, paused: null, frame: 0, scopes: [], kids: new Map(), open: new Set(), log: [], sec: { vars: true, stack: true, bps: true }, starting: false, last: null };
  let bp = null, projectId = null;

  const hooks = {
    lines: (path) => bp?.lines(path) ?? [],
    toggle: (path, line) => toggleBreakpoint(path, line),
    moved: (path, lines) => { if (bp?.set(path, lines)) syncFile(path); },
    paused: () => { const f = S.paused?.frames[S.frame]; return f?.path ? { path: f.path, line: f.line } : null; },
  };

  function setProject(id) {
    if (S.session) stop();
    projectId = id;
    bp = id ? createBreakpoints(localStorage, `kiln.bp.${id}`) : null;
    Object.assign(S, { session: null, paused: null, log: [], last: null });
    host.editor()?.setDebugHooks(hooks);
    renderAll();
  }
  const paintEditor = () => host.editor()?.paintDebug();

  // ---------- Breakpoints ----------
  function toggleBreakpoint(path = host.activePath(), line = host.editor()?.cursorLine()) {
    if (!bp || !path || !line) return;
    bp.toggle(path, line);
    paintEditor();
    syncFile(path);
    renderSide();
  }
  function syncFile(path) {
    if (!S.session) return;
    host.rt.request({ t: 'debug.breakpoints', sessionId: S.session.id, path, lines: bp.lines(path) }).catch(() => {});
  }

  // ---------- Session ----------
  async function start(path = host.activePath()) {
    const p = host.project();
    if (!p || !path || S.starting) return false;
    if (!debugKind(path)) return false;
    if (S.session) { host.toast('A program is being debugged already. Stop it first (Shift+F5).', 'info'); return true; }
    if (!p.canRun) { host.toast('Run and Debug works in the desktop app on This computer, for a folder you opened there.', 'info'); return true; }
    S.starting = true;
    renderAll();
    host.showConsole();
    S.log = [];
    print('console', `Starting ${path}…\n`);
    try {
      await host.saveAll();
      const r = await host.rt.request({ t: 'debug.start', projectId: p.id, path, breakpoints: bp.all() }, 60000);
      S.session = { id: r.sessionId, kind: r.kind, path };
      S.last = path;
    } catch (e) {
      print('stderr', e.message + '\n');
      host.toast(e.message, 'triangle-alert');
    } finally { S.starting = false; renderAll(); }
    return true;
  }
  function stop() { if (S.session) host.rt.request({ t: 'debug.stop', sessionId: S.session.id }).catch((e) => host.toast(`Could not stop the program: ${e.message}`, 'triangle-alert')); }
  async function restart() {
    const path = S.session?.path ?? S.last;
    if (S.session) {
      const id = S.session.id;
      stop();
      await new Promise((r) => { const t = setInterval(() => { if (S.session?.id !== id) { clearInterval(t); r(); } }, 50); setTimeout(() => { clearInterval(t); r(); }, 3000); });
    }
    if (path) start(path);
  }
  function step(action) {
    if (!S.session) return;
    if (action !== 'pause' && !S.paused) return;
    host.rt.request({ t: 'debug.step', sessionId: S.session.id, action }).catch((e) => host.toast(e.message, 'triangle-alert'));
  }

  const mine = (m) => S.session && m.sessionId === S.session.id;
  host.rt.on('debug.output', (m) => { if (mine(m)) print(m.category, m.text); });
  host.rt.on('debug.stopped', async (m) => {
    if (!mine(m)) return;
    S.paused = { reason: m.reason, text: m.text, frames: m.frames };
    S.kids.clear();
    S.frame = firstFileFrame(m.frames);
    if (m.reason === 'exception' && m.text) print('stderr', `${m.text}\n`);
    await selectFrame(S.frame, true);
  });
  host.rt.on('debug.continued', (m) => { if (!mine(m)) return; S.paused = null; S.scopes = []; S.kids.clear(); paintEditor(); renderAll(); });
  // The server stops a session when its socket closes (server/modules/debug), and its debug.ended went to that socket:
  // without this the toolbar stayed up and F5 said "being debugged already" until a reload.
  host.rt.on('rt.close', () => {
    if (!S.session) return;
    print('stderr', 'Disconnected from Kiln, so the program was stopped.\n');
    S.session = null; S.paused = null; S.scopes = []; S.kids.clear();
    paintEditor(); renderAll();
  });
  host.rt.on('debug.ended', (m) => {
    if (!mine(m)) return;
    print(m.message ? 'stderr' : 'console', endedLine(m) + '\n');
    S.session = null; S.paused = null; S.scopes = []; S.kids.clear();
    paintEditor(); renderAll();
  });

  async function selectFrame(i, reveal) {
    S.frame = i;
    const f = S.paused?.frames[i];
    if (f?.path && reveal !== false) await host.openLocation(f.path, f.line);
    paintEditor();
    S.scopes = [];
    renderAll();
    if (!f || !S.session) return;
    const sessionId = S.session.id;
    try {
      const { scopes } = await host.rt.request({ t: 'debug.scopes', sessionId, frameId: f.id });
      if (S.session?.id !== sessionId || S.paused?.frames[S.frame] !== f) return;
      S.scopes = scopes;
      const firstScope = scopes.find((sc) => !sc.expensive);
      if (firstScope) { S.open.add(`s:${firstScope.name}`); await loadKids(firstScope.ref); }
    } catch (e) { print('stderr', e.message + '\n'); }
    renderSide();
  }
  async function loadKids(ref) {
    if (!ref || S.kids.has(ref) || !S.session) return;
    const { variables } = await host.rt.request({ t: 'debug.variables', sessionId: S.session.id, ref });
    S.kids.set(ref, variables);
  }

  // ---------- Debug Console ----------
  function print(category, text) {
    S.log.push({ category, text });
    if (S.log.length > MAX_LINES) S.log.splice(0, S.log.length - MAX_LINES);
    const out = host.consoleHost()?.querySelector('.dbgc-log');
    if (!out) return renderConsole();
    out.insertAdjacentHTML('beforeend', lineHtml({ category, text }));
    out.scrollTop = out.scrollHeight;
  }
  const lineHtml = (l) => `<div class="dbgc-line dbgc-${esc(l.category)}">${esc(l.text)}</div>`;
  async function evaluate(expression) {
    if (!S.session) return print('stderr', 'Start debugging first (F5).\n');
    print('input', `> ${expression}\n`);
    const f = S.paused?.frames[S.frame];
    try {
      const r = await host.rt.request({ t: 'debug.evaluate', sessionId: S.session.id, expression, frameId: f ? f.id : null });
      print('result', `${r.value}\n`);
    } catch (e) { print('stderr', `${e.message}\n`); }
  }
  function renderConsole() {
    const el = host.consoleHost();
    if (!el) return;
    if (!S.log.length && !S.session) { el.innerHTML = ''; return; }
    if (!el.querySelector('.dbgc')) {
      el.innerHTML = `<section class="dbgc" aria-label="Debug console">
        <div class="dbgc-log" role="log" aria-live="polite"></div>
        <div class="dbgc-in">${icon('chevron-right', 14)}<input class="dbgc-input" aria-label="Evaluate an expression" placeholder="Evaluate an expression in the paused program" spellcheck="false" autocomplete="off"></div>
      </section>`;
      const input = el.querySelector('.dbgc-input');
      const history = []; let at = 0;
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && input.value.trim()) { history.push(input.value); at = history.length; evaluate(input.value.trim()); input.value = ''; }
        else if (e.key === 'ArrowUp' && at > 0) { input.value = history[--at]; e.preventDefault(); }
        else if (e.key === 'ArrowDown' && at < history.length) { input.value = history[++at] ?? ''; e.preventDefault(); }
      });
    }
    const out = el.querySelector('.dbgc-log');
    out.innerHTML = S.log.map(lineHtml).join('');
    out.scrollTop = out.scrollHeight;
  }

  // ---------- Toolbar over the editor ----------
  function renderToolbar() {
    const stage = host.stageHost();
    if (!stage) return;
    let bar = stage.querySelector('.dbg-bar');
    if (!S.session && !S.starting) { bar?.remove(); return; }
    if (!bar) { bar = document.createElement('div'); bar.className = 'dbg-bar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Debug'); stage.append(bar); bar.addEventListener('click', onClick); }
    const paused = !!S.paused;
    const b = (act, ic, title, on = true) => `<button class="icon-btn" data-dbg="${act}" title="${title}" aria-label="${title}" ${on ? '' : 'disabled'}>${icon(ic, 16)}</button>`;
    bar.innerHTML = (paused ? b('continue', 'debug-continue', 'Continue (F5)') : b('pause', 'debug-pause', 'Pause (F6)', !!S.session)) +
      b('next', 'debug-step-over', 'Step Over (F10)', paused) + b('stepIn', 'debug-step-into', 'Step Into (F11)', paused) +
      b('stepOut', 'debug-step-out', 'Step Out (Shift+F11)', paused) + b('restart', 'debug-restart', 'Restart (Ctrl+Shift+F5)', !!S.session) +
      b('stop', 'debug-stop', 'Stop (Shift+F5)', !!S.session);
  }

  // ---------- Side bar: Run and Debug ----------
  const secHead = (key, title, acts = '') => `<div class="sec-head" role="button" tabindex="0" data-dbg="sec" data-v="${key}" aria-expanded="${S.sec[key]}"><span class="chev-s">${icon(S.sec[key] ? 'chevron-down' : 'chevron-right', 16)}</span><span class="sec-title">${title}</span><span class="sec-acts">${acts}</span></div>`;
  function varRows(list, depth, key) {
    return (list ?? []).map((v, i) => {
      const id = `${key}/${i}:${v.name}`;
      const open = v.ref && S.open.has(id);
      const row = `<div class="dbg-var" role="treeitem" ${v.ref ? `aria-expanded="${!!open}" tabindex="0" data-dbg="var" data-ref="${v.ref}" data-key="${esc(id)}"` : ''} style="padding-left:${8 + depth * 12}px" title="${esc(v.type)}">
        <span class="chev-s">${v.ref ? icon(open ? 'chevron-down' : 'chevron-right', 14) : ''}</span><span class="dbg-name">${esc(v.name)}</span><span class="dbg-colon">:</span> <span class="dbg-val dbg-t-${esc(v.type || 'x')}">${esc(v.value)}</span></div>`;
      return row + (open ? varRows(S.kids.get(v.ref), depth + 1, id) : '');
    }).join('');
  }
  function renderSide() {
    const el = host.sideHost();
    if (!el) return;
    const p = host.project();
    const head = `<div class="panel-head"><span>Run and Debug</span></div>`;
    const bps = bp?.list() ?? [];
    const bpList = `${secHead('bps', 'Breakpoints', bps.length ? `<button class="icon-btn" data-dbg="bp-clear" title="Remove All Breakpoints" aria-label="Remove all breakpoints">${icon('close', 14)}</button>` : '')}
      ${S.sec.bps ? (bps.length ? bps.map((b) => `<div class="dbg-bp"><button class="dbg-bp-go" data-dbg="bp-go" data-path="${esc(b.path)}" data-line="${b.line}"><i class="kiln-bp-dot" aria-hidden="true"></i><span>${esc(b.path.split('/').pop())}</span><span class="dbg-dim">${esc(b.path.includes('/') ? b.path.slice(0, b.path.lastIndexOf('/')) : '')}</span><span class="dbg-line">${b.line}</span></button><button class="icon-btn" data-dbg="bp-del" data-path="${esc(b.path)}" data-line="${b.line}" title="Remove Breakpoint" aria-label="Remove breakpoint at ${esc(b.path)} line ${b.line}">${icon('close', 12)}</button></div>`).join('') : '<p class="dbg-note">Click left of a line number, or press F9, to add a breakpoint.</p>') : ''}`;
    if (!S.session && !S.starting) {
      const path = host.activePath();
      const kind = debugKind(path);
      el.innerHTML = `${head}<div class="dbg-start">
        <button class="btn primary block" data-dbg="start" ${kind && p?.canRun ? '' : 'disabled'}>${icon('debug-alt', 14)} Run and Debug</button>
        <p class="dbg-note">${!p?.canRun ? 'Run and Debug works in the desktop app on This computer, for a folder you opened there.'
          : kind ? `Debugs ${esc(path)} with ${kind === 'python' ? 'debugpy' : 'Node.js'}. Press F5.` : 'Open a Python (.py) or JavaScript (.js) file to debug it.'}</p>
        <p class="dbg-note">A program that asks for typed input runs better with Run Without Debugging (Ctrl+F5).</p>
      </div>${bpList}`;
      return;
    }
    const f = S.paused?.frames ?? [];
    el.innerHTML = `${head}
      <div class="dbg-state" role="status">${S.starting ? 'Starting…' : S.paused ? esc(pausedLabel(S.paused.reason)) : 'Running'}</div>
      ${secHead('vars', 'Variables')}
      ${S.sec.vars ? `<div class="dbg-vars" role="tree" aria-label="Variables">${S.paused ? S.scopes.map((sc) => {
        const key = `s:${sc.name}`, open = S.open.has(key);
        return `<div class="dbg-scope" role="treeitem" aria-expanded="${open}" tabindex="0" data-dbg="scope" data-ref="${sc.ref}" data-key="${esc(key)}"><span class="chev-s">${icon(open ? 'chevron-down' : 'chevron-right', 14)}</span>${esc(sc.name)}</div>${open ? varRows(S.kids.get(sc.ref), 1, key) : ''}`;
      }).join('') : '<p class="dbg-note">Variables show when the program is paused.</p>'}</div>` : ''}
      ${secHead('stack', 'Call Stack')}
      ${S.sec.stack ? `<div class="dbg-stack" role="list">${f.length ? f.map((fr, i) => `<button class="dbg-frame ${i === S.frame ? 'on' : ''}" role="listitem" data-dbg="frame" data-i="${i}" ${fr.path ? '' : 'title="Not a file of this folder"'}><span class="dbg-fn">${esc(fr.name)}</span><span class="dbg-dim">${fr.path ? `${esc(fr.path.split('/').pop())}:${fr.line}` : ''}</span></button>`).join('') : `<p class="dbg-note">${S.paused ? '' : 'Running'}</p>`}</div>` : ''}
      ${bpList}`;
  }
  function renderAll() { renderSide(); renderToolbar(); renderConsole(); }

  async function onClick(e) {
    const b = e.target.closest('[data-dbg]');
    if (!b) return;
    const a = b.dataset.dbg;
    if (['continue', 'pause', 'next', 'stepIn', 'stepOut'].includes(a)) step(a);
    else if (a === 'stop') stop();
    else if (a === 'restart') restart();
    else if (a === 'start') start();
    else if (a === 'sec') { S.sec[b.dataset.v] = !S.sec[b.dataset.v]; renderSide(); }
    else if (a === 'frame') selectFrame(Number(b.dataset.i));
    else if (a === 'scope' || a === 'var') {
      const key = b.dataset.key, ref = Number(b.dataset.ref);
      if (S.open.has(key)) S.open.delete(key);
      else { S.open.add(key); try { await loadKids(ref); } catch (err) { host.toast(err.message, 'triangle-alert'); } }
      renderSide();
      host.sideHost()?.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
    } else if (a === 'bp-go') host.openLocation(b.dataset.path, Number(b.dataset.line));
    else if (a === 'bp-del') { const path = b.dataset.path; bp.set(path, bp.lines(path).filter((n) => n !== Number(b.dataset.line))); paintEditor(); syncFile(path); renderSide(); }
    else if (a === 'bp-clear') { const paths = Object.keys(bp.all()); bp.clear(); paintEditor(); paths.forEach(syncFile); renderSide(); }
  }
  function bindSide() {
    const el = host.sideHost();
    if (!el || el.dataset.dbgBound) return;
    el.dataset.dbgBound = '1';
    el.addEventListener('click', onClick);
    // Section heads are role=button: the shell clicks them on Enter, so only Space is handled here. Tree rows take both.
    el.addEventListener('keydown', (e) => {
      const head = e.key === ' ' && e.target.matches('[data-dbg="sec"]');
      const row = (e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-dbg="scope"], [data-dbg="var"]');
      if (head || row) { e.preventDefault(); onClick(e); }
    });
  }

  return {
    setProject, start, stop, restart, step, toggleBreakpoint,
    active: () => !!S.session || S.starting,
    paused: () => !!S.paused,
    canDebug: (path) => !!debugKind(path),
    // A renamed or deleted file takes its breakpoints along (to null: removed).
    moveFile: (from, to) => { bp?.move(from, to); paintEditor(); renderSide(); },
    renderSide() { bindSide(); renderSide(); },
    editorReady() { host.editor()?.setDebugHooks(hooks); },
    renderConsole,
  };
}
