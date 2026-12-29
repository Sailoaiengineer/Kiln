// VS Code-style menu bar. Every item names a registered command, so a menu entry is greyed out until its feature registers it.
import { getCommand, runCommand, keyLabel } from './commands.js';
import { IS_MAC } from './keybindings.js';

const SEP = '-';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const MENUS = [
  { label: 'File', items: [
    { cmd: 'workbench.action.files.newFile', label: 'New Text File' },
    { cmd: 'workbench.action.files.openFile', label: 'Open File...' },
    { cmd: 'workbench.action.files.openFolder', label: 'Open Folder...' },
    SEP,
    { cmd: 'workbench.action.files.save', label: 'Save' },
    { cmd: 'workbench.action.files.saveAs', label: 'Save As...' },
    SEP,
    { cmd: 'kiln.projects', label: 'Open Project...' },
    { cmd: 'kiln.github.import', label: 'Import from GitHub...' },
    SEP,
    { cmd: 'kiln.share', label: 'Share...' },
    { label: 'Preferences', sub: [
      { cmd: 'workbench.action.openSettings', label: 'Settings' },
      { cmd: 'workbench.action.selectTheme', label: 'Color Theme' },
    ] },
    SEP,
    { cmd: 'kiln.signOut', label: 'Sign Out' },
  ] },
  { label: 'Edit', items: [
    { cmd: 'editor.action.undo', label: 'Undo', hint: 'Ctrl+Z' },
    { cmd: 'editor.action.redo', label: 'Redo', hint: 'Ctrl+Y' },
    SEP,
    { cmd: 'editor.action.clipboardCutAction', label: 'Cut', hint: 'Ctrl+X' },
    { cmd: 'editor.action.clipboardCopyAction', label: 'Copy', hint: 'Ctrl+C' },
    { cmd: 'editor.action.clipboardPasteAction', label: 'Paste', hint: 'Ctrl+V' },
    SEP,
    { cmd: 'actions.find', label: 'Find', hint: 'Ctrl+F' },
    { cmd: 'editor.action.startFindReplaceAction', label: 'Replace', hint: 'Ctrl+H' },
    SEP,
    { cmd: 'workbench.action.findInFiles', label: 'Find in Files', hint: 'Ctrl+Shift+F' },
    { cmd: 'workbench.action.replaceInFiles', label: 'Replace in Files', hint: 'Ctrl+Shift+H' },
    SEP,
    { cmd: 'editor.action.commentLine', label: 'Toggle Line Comment', hint: 'Ctrl+/' },
    { cmd: 'editor.action.blockComment', label: 'Toggle Block Comment', hint: 'Shift+Alt+A' },
  ] },
  { label: 'Selection', items: [
    { cmd: 'editor.action.selectAll', label: 'Select All', hint: 'Ctrl+A' },
    { cmd: 'editor.action.smartSelect.expand', label: 'Expand Selection', hint: 'Shift+Alt+Right' },
    { cmd: 'editor.action.smartSelect.shrink', label: 'Shrink Selection', hint: 'Shift+Alt+Left' },
    SEP,
    { cmd: 'editor.action.copyLinesUpAction', label: 'Copy Line Up', hint: 'Shift+Alt+Up' },
    { cmd: 'editor.action.copyLinesDownAction', label: 'Copy Line Down', hint: 'Shift+Alt+Down' },
    { cmd: 'editor.action.moveLinesUpAction', label: 'Move Line Up', hint: 'Alt+Up' },
    { cmd: 'editor.action.moveLinesDownAction', label: 'Move Line Down', hint: 'Alt+Down' },
    { cmd: 'editor.action.duplicateSelection', label: 'Duplicate Selection' },
    SEP,
    { cmd: 'editor.action.insertCursorAbove', label: 'Add Cursor Above', hint: 'Ctrl+Alt+Up' },
    { cmd: 'editor.action.insertCursorBelow', label: 'Add Cursor Below', hint: 'Ctrl+Alt+Down' },
    { cmd: 'editor.action.insertCursorAtEndOfEachLineSelected', label: 'Add Cursors to Line Ends', hint: 'Shift+Alt+I' },
    { cmd: 'editor.action.addSelectionToNextFindMatch', label: 'Add Next Occurrence', hint: 'Ctrl+D' },
    { cmd: 'editor.action.addSelectionToPreviousFindMatch', label: 'Add Previous Occurrence' },
    { cmd: 'editor.action.selectHighlights', label: 'Select All Occurrences', hint: 'Ctrl+Shift+L' },
    SEP,
    { cmd: 'editor.action.toggleColumnSelection', label: 'Column Selection Mode' },
  ] },
  { label: 'View', items: [
    { cmd: 'workbench.action.showCommands', label: 'Command Palette...' },
    SEP,
    { cmd: 'workbench.view.explorer', label: 'Explorer' },
    { cmd: 'workbench.view.search', label: 'Search' },
    { cmd: 'workbench.view.scm', label: 'Source Control' },
    { cmd: 'workbench.view.extensions', label: 'Extensions' },
    { cmd: 'kiln.modeler.open', label: '3D Modeler' },
    { cmd: 'workbench.view.chat', label: 'Chat' },
    SEP,
    { label: 'Appearance', sub: [
      { cmd: 'workbench.action.toggleSidebarVisibility', label: 'Primary Side Bar' },
      { cmd: 'workbench.action.togglePanel', label: 'Panel' },
    ] },
    { cmd: 'workbench.action.terminal.toggleTerminal', label: 'Terminal' },
    { cmd: 'workbench.actions.view.problems', label: 'Problems' },
  ] },
  { label: 'Go', items: [
    { cmd: 'workbench.action.quickOpen', label: 'Go to File...' },
    SEP,
    { cmd: 'workbench.action.nextEditor', label: 'Next Editor' },
    { cmd: 'workbench.action.previousEditor', label: 'Previous Editor' },
  ] },
  { label: 'Run', items: [
    { cmd: 'workbench.action.debug.start', label: 'Start Debugging' },
    { cmd: 'kiln.run', label: 'Run Without Debugging' },
    { cmd: 'workbench.action.debug.stop', label: 'Stop Debugging' },
    { cmd: 'workbench.action.debug.restart', label: 'Restart Debugging' },
    SEP,
    { cmd: 'workbench.action.debug.stepOver', label: 'Step Over' },
    { cmd: 'workbench.action.debug.stepInto', label: 'Step Into' },
    { cmd: 'workbench.action.debug.stepOut', label: 'Step Out' },
    { cmd: 'workbench.action.debug.continue', label: 'Continue' },
    SEP,
    { cmd: 'editor.debug.action.toggleBreakpoint', label: 'Toggle Breakpoint' },
    SEP,
    { cmd: 'kiln.run.pick', label: 'Run a File...' },
    { cmd: 'kiln.preview.open', label: 'Open Preview' },
  ] },
  { label: 'Terminal', items: [
    { cmd: 'workbench.action.terminal.new', label: 'New Terminal' },
    { cmd: 'workbench.action.terminal.toggleTerminal', label: 'Toggle Terminal' },
  ] },
  { label: 'Help', items: [
    { cmd: 'kiln.projects', label: 'Welcome' },
    { cmd: 'kiln.help.shortcuts', label: 'Keyboard Shortcuts' },
    SEP,
    { cmd: 'kiln.help.about', label: 'About Kiln' },
  ] },
];

// Pure: what a menu row shows and whether it can run. A row is greyed out until its command is registered and enabled.
export function itemState(item, { isMac = IS_MAC, get = getCommand } = {}) {
  const c = item.cmd ? get(item.cmd) : null;
  const enabled = item.sub ? true : !!c && (!c.when || c.when());
  return { label: item.label ?? c?.title ?? item.cmd, hint: c?.keys ? keyLabel(c.keys, isMac) : (item.hint ?? ''), enabled, sub: item.sub ?? null };
}

// Mounts the bar into `host` and wires the dropdowns. Called again after each shell re-render; the previous wiring is dropped.
let dispose = null;
export function mountMenuBar(host, { isMac = IS_MAC } = {}) {
  dispose?.();
  host.innerHTML = MENUS.map((m, i) => `<button class="tb-menu-btn" data-m="${i}" aria-haspopup="menu" aria-expanded="false">${esc(m.label)}</button>`).join('');
  const ac = new AbortController();
  const opt = { signal: ac.signal };
  const btns = () => [...host.querySelectorAll('.tb-menu-btn')];
  let pops = []; // open dropdowns, top-level first; pops[level] is level-deep
  let top = -1;

  const closeFrom = (level) => { while (pops.length > level) pops.pop().el.remove(); };
  const closeAll = () => { closeFrom(0); top = -1; btns().forEach((b) => { b.classList.remove('on'); b.setAttribute('aria-expanded', 'false'); }); };
  const rowsOf = (level) => [...pops[level].el.querySelectorAll('.menu-item:not([aria-disabled="true"])')];
  const place = (el, x, y) => {
    el.style.left = x + 'px'; el.style.top = y + 'px';
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth) el.style.left = Math.max(4, innerWidth - r.width - 4) + 'px';
    if (r.bottom > innerHeight) el.style.top = Math.max(4, innerHeight - r.height - 4) + 'px';
  };
  function makePop(items, x, y) {
    const level = pops.length;
    const el = document.createElement('div');
    el.className = 'menu-pop'; el.setAttribute('role', 'menu');
    el.innerHTML = items.map((it, k) => it === SEP
      ? '<div class="menu-sep" role="separator"></div>'
      : (({ label, hint, enabled, sub }) => `<button class="menu-item" role="menuitem" tabindex="-1" data-k="${k}"${enabled ? '' : ' aria-disabled="true"'}><span class="mi-label">${esc(label)}</span><span class="mi-key">${esc(hint)}${sub ? '<span class="mi-arrow" aria-hidden="true">›</span>' : ''}</span></button>`)(itemState(it, { isMac }))).join('');
    document.body.append(el);
    place(el, x, y);
    pops.push({ el, items, level });
    return el;
  }
  function openTop(i) {
    closeFrom(0); top = i;
    btns().forEach((b, j) => { b.classList.toggle('on', j === i); b.setAttribute('aria-expanded', String(j === i)); });
    const r = btns()[i].getBoundingClientRect();
    makePop(MENUS[i].items, r.left, r.bottom + 1);
  }
  function openSub(level, k) {
    closeFrom(level + 1);
    const r = pops[level].el.querySelector(`[data-k="${k}"]`).getBoundingClientRect();
    pops[level].openK = k;
    makePop(pops[level].items[k].sub, r.right - 2, r.top - 4);
  }
  // Closes the submenu above `level` and puts focus back on the row that opened it.
  function closeSubTo(level) {
    closeFrom(level + 1);
    pops[level].el.querySelector(`[data-k="${pops[level].openK}"]`)?.focus();
  }
  function activate(level, k) {
    const it = pops[level].items[k];
    if (it.sub) return openSub(level, k);
    if (!itemState(it, { isMac }).enabled) return;
    closeAll();
    runCommand(it.cmd);
  }
  const isOpen = () => pops.length > 0;
  const focusRow = (level, dir) => {
    const rs = rowsOf(level); if (!rs.length) return;
    const cur = rs.indexOf(document.activeElement);
    rs[cur < 0 ? (dir > 0 ? 0 : rs.length - 1) : (cur + dir + rs.length) % rs.length].focus();
  };

  host.addEventListener('click', (e) => {
    const b = e.target.closest('.tb-menu-btn'); if (!b) return;
    const i = +b.dataset.m;
    if (isOpen() && top === i) closeAll(); else openTop(i);
  }, opt);
  host.addEventListener('pointerover', (e) => {
    const b = e.target.closest('.tb-menu-btn');
    if (b && isOpen() && +b.dataset.m !== top) openTop(+b.dataset.m);
  }, opt);
  document.addEventListener('pointerover', (e) => {
    const row = e.target.closest?.('.menu-pop .menu-item'); if (!row) return;
    const level = pops.findIndex((p) => p.el === row.closest('.menu-pop'));
    const k = +row.dataset.k;
    if (level < 0) return;
    if (pops[level].items[k].sub) openSub(level, k); else closeFrom(level + 1);
  }, opt);
  document.addEventListener('click', (e) => {
    const row = e.target.closest?.('.menu-pop .menu-item'); if (row) {
      const level = pops.findIndex((p) => p.el === row.closest('.menu-pop'));
      if (level >= 0) activate(level, +row.dataset.k);
      return;
    }
    const cmd = e.target.closest?.('[data-cmd]');
    if (cmd && !cmd.disabled) runCommand(cmd.dataset.cmd);
  }, opt);
  document.addEventListener('pointerdown', (e) => {
    if (isOpen() && !host.contains(e.target) && !e.target.closest?.('.menu-pop')) closeAll();
  }, { ...opt, capture: true });
  document.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    const last = pops.length - 1;
    const k = e.key;
    const focusedRow = document.activeElement?.closest?.('.menu-pop') === pops[last].el ? document.activeElement : null;
    const keep = () => { e.preventDefault(); e.stopPropagation(); };
    if (k === 'Escape') { keep(); if (last > 0) closeSubTo(last - 1); else { const b = btns()[top]; closeAll(); b?.focus(); } }
    else if (k === 'Tab') closeAll();
    else if (k === 'ArrowDown' || k === 'ArrowUp') { keep(); focusRow(last, k === 'ArrowDown' ? 1 : -1); }
    else if (k === 'ArrowRight') {
      keep();
      const it = focusedRow && pops[last].items[+focusedRow.dataset.k];
      if (it?.sub) { openSub(last, +focusedRow.dataset.k); rowsOf(last + 1)[0]?.focus(); }
      else if (last === 0) { openTop((top + 1) % MENUS.length); rowsOf(0)[0]?.focus(); }
    } else if (k === 'ArrowLeft') {
      keep();
      if (last > 0) closeSubTo(last - 1);
      else { const i = (top - 1 + MENUS.length) % MENUS.length; openTop(i); rowsOf(0)[0]?.focus(); }
    }
  }, { ...opt, capture: true });
  addEventListener('resize', closeAll, opt);
  dispose = () => { closeAll(); ac.abort(); };
  return dispose;
}
