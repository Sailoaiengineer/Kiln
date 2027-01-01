// Quick Input, like VS Code: Go to File (Ctrl+P), Show All Commands (Ctrl+Shift+P, F1) and pick lists.
// It mounts in #layer, so Esc and the layer's focus return work the same as the other overlays.
import { icon } from '../icons.js';
import { listCommands, runCommand, keyLabel, registerCommands } from './commands.js';
import { parseInput, rankItems, commandLabel, splitPath, pushRecent } from './palette-model.js';
import { THEMES, getTheme, setTheme } from '../theme.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');

// Set once by main.js: files() lists project paths, openFile(path), ext.list()/ext.run(id) for extension commands.
let deps = { files: () => [], openFile() {}, ext: { list: () => [], run: () => false } };
export function initPalette(d) { deps = { ...deps, ...d }; }

const RECENT_KEY = 'kiln.commandsRecent';
let recent = [];
try { recent = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { recent = []; }
function noteRecent(id) {
  recent = pushRecent(recent, id);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch { /* not persisted */ }
}

// Highlights the matched characters of text (positions are indexes into text, offset shifts them).
const hl = (text, positions = [], offset = 0) => {
  const hit = new Set(positions.map((p) => p - offset));
  return [...String(text)].map((ch, i) => (hit.has(i) ? `<b class="qi-hl">${esc(ch)}</b>` : esc(ch))).join('');
};
// Key caps: 'Ctrl+Shift+P' becomes three caps.
const keyCaps = (keys) => {
  const label = keyLabel(keys, isMac);
  if (!label) return '';
  const caps = isMac ? [label] : label.split('+');
  return `<span class="qi-keys" aria-hidden="true">${caps.map((k) => `<kbd class="kbd">${esc(k)}</kbd>`).join('')}</span>`;
};

// Rows are { label, positions, desc, descPositions, keys, iconHtml, id, run }.
function commandRows(query) {
  const all = [
    ...listCommands().filter((c) => !/\.f1$/.test(c.id)).map((c) => ({ kind: 'command', id: c.id, label: commandLabel(c), keys: c.keys, run: () => runCommand(c.id) })),
    ...deps.ext.list().map((c) => ({ kind: 'command', id: 'ext:' + c.id, label: c.label, keys: '', run: () => deps.ext.run(c.id) })),
  ];
  return rankItems(all, query, { key: (c) => c.label, idOf: (c) => c.id, recent }).map(({ item, positions }) => ({ ...item, positions }));
}
function fileRows(query) {
  const files = deps.files().map((path) => ({ id: 'file:' + path, path, run: () => deps.openFile(path) }));
  return rankItems(files, query, { key: (f) => f.path, idOf: (f) => f.id }).map(({ item, positions }) => {
    const { base, dir, baseStart } = splitPath(item.path);
    return {
      id: item.id, run: item.run, iconHtml: deps.fileIcon ? deps.fileIcon(item.path) : icon('file', 15),
      label: base, positions: positions.filter((p) => p >= baseStart).map((p) => p - baseStart),
      desc: dir, descPositions: positions.filter((p) => p < baseStart - 1),
    };
  });
}

// Go to File by default; a leading '>' switches to commands. The input decides the mode.
function mixedRows(value) {
  const { mode, query } = parseInput(value);
  return mode === 'commands'
    ? { placeholder: 'Type the name of a command to run', rows: commandRows(query) }
    : { placeholder: 'Search files by name (type > to run a command)', rows: fileRows(query) };
}

// ---------- Widget ----------
let open = null; // { input, list, rows, active, host, restore, run, rowsFor, onClose, picked }

// onClose runs when the list is dismissed (Escape, a click outside) without a pick.
export function closeQuick() {
  const layer = document.querySelector('#layer');
  if (layer && open) layer.innerHTML = '';
  const { restore, onClose, picked } = open ?? {}; open = null;
  if (!picked) onClose?.();
  restore?.focus?.();
}

function paint() {
  const { rowsFor, list, input } = open;
  const { placeholder, rows } = rowsFor(input.value);
  open.rows = rows;
  input.placeholder = placeholder;
  if (open.active >= rows.length) open.active = 0;
  list.innerHTML = rows.length
    ? rows.map((r, i) => `<div class="qi-row${i === open.active ? ' on' : ''}" role="option" id="qi-o${i}" aria-selected="${i === open.active}" data-i="${i}">
        <span class="qi-ic">${r.iconHtml ?? ''}</span>
        <span class="qi-label">${hl(r.label, r.positions)}</span>${r.desc ? `<span class="qi-desc">${hl(r.desc, r.descPositions)}</span>` : ''}${keyCaps(r.keys)}${r.badge ? `<span class="qi-desc">${esc(r.badge)}</span>` : ''}
      </div>`).join('')
    : '<div class="qi-empty">No matching results</div>';
  input.setAttribute('aria-activedescendant', rows.length ? `qi-o${open.active}` : '');
}

function setActive(i) {
  if (!open?.rows.length) return;
  const n = open.rows.length;
  open.active = (i + n) % n;
  open.list.querySelectorAll('.qi-row').forEach((el, k) => { el.classList.toggle('on', k === open.active); el.setAttribute('aria-selected', String(k === open.active)); });
  open.list.querySelector('.qi-row.on')?.scrollIntoView({ block: 'nearest' });
  open.input.setAttribute('aria-activedescendant', `qi-o${open.active}`);
}

function runActive() {
  const row = open?.rows[open.active];
  if (!row) return;
  if (row.kind === 'command') noteRecent(row.id);
  open.picked = true; // a pick is not a dismissal, so onClose does not run
  closeQuick();
  row.run?.();
}

// rowsFor(value) returns { placeholder, rows }. value is the text already in the input.
export function openQuickInput({ value = '', rowsFor, onClose }) {
  const layer = document.querySelector('#layer');
  if (!layer) return;
  const restore = document.activeElement;
  layer.innerHTML = `<div class="qi-scrim" id="qi-scrim"></div><div class="quick-input" role="dialog" aria-label="Quick Input">
    <input class="qi-input" id="qi-input" role="combobox" aria-autocomplete="list" aria-controls="qi-list" aria-expanded="true" autocomplete="off" spellcheck="false" value="${esc(value)}">
    <div class="qi-list" id="qi-list" role="listbox"></div></div>`;
  const input = document.querySelector('#qi-input'), list = document.querySelector('#qi-list');
  open = { input, list, rows: [], active: 0, restore, rowsFor, onClose };
  paint();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  input.addEventListener('input', () => { open.active = 0; paint(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(open.active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(open.active - 1); }
    else if (e.key === 'PageDown') { e.preventDefault(); setActive(open.active + 10); }
    else if (e.key === 'PageUp') { e.preventDefault(); setActive(open.active - 10); }
    else if (e.key === 'Enter') { e.preventDefault(); runActive(); }
    // Esc goes through here, not the layer's own Esc, so focus goes back to where the user was (the editor).
    else if (e.key === 'Escape') { e.preventDefault(); closeQuick(); }
  });
  list.addEventListener('mousemove', (e) => { const r = e.target.closest('.qi-row'); if (r && +r.dataset.i !== open.active) setActive(+r.dataset.i); });
  list.addEventListener('click', (e) => { const r = e.target.closest('.qi-row'); if (r) { setActive(+r.dataset.i); runActive(); } });
  // preventDefault keeps the browser from moving focus to the body after closeQuick restores it.
  document.querySelector('#qi-scrim').addEventListener('mousedown', (e) => { e.preventDefault(); closeQuick(); });
}

// Go to File, or commands when value starts with '>'.
export function openPalette(value = '') {
  openQuickInput({ value, rowsFor: mixedRows });
}

// A pick list: items { label, desc?, run }. Used by Color Theme and the run language list. onClose: dismissed without a pick.
export function quickPick({ placeholder = '', items, onClose }) {
  openQuickInput({ value: '', onClose, rowsFor: (q) => ({ placeholder, rows: rankItems(items, q, { key: (i) => i.label }).map(({ item, positions }) => ({ ...item, positions })) }) });
}

// Commands owned by the palette. main.js calls this once.
export function registerPaletteCommands() {
  return registerCommands([
    { id: 'workbench.action.quickOpen', title: 'Go to File...', keys: 'Ctrl+P', run: () => openPalette('') },
    { id: 'workbench.action.showCommands', title: 'Show All Commands', keys: 'Ctrl+Shift+P', run: () => openPalette('>') },
    { id: 'workbench.action.showCommands.f1', title: 'Show All Commands (F1)', keys: 'F1', run: () => openPalette('>') },
    {
      id: 'workbench.action.selectTheme', title: 'Color Theme', category: 'Preferences', run: () => {
        const cur = getTheme();
        quickPick({ placeholder: 'Select Color Theme', items: THEMES.map((t) => ({ label: t.label, desc: t.id === cur ? 'Current' : '', run: () => setTheme(t.id) })) });
      },
    },
  ]);
}
