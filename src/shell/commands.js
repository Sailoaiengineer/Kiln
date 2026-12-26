// VS Code-style command registry. Every feature registers its commands here; the menu bar, keybindings
// and the command palette all read from it, so a command only needs to be declared once.
// A command: { id, title, category?, keys?, altKeys?, when?, run }. keys use VS Code notation, e.g. 'Ctrl+Shift+P',
// 'Ctrl+`', or a two-step chord 'Ctrl+K Ctrl+S'. altKeys are extra sequences for the same command.
// 'Ctrl' means Cmd on macOS.
const cmds = new Map();
const subs = new Set();

export function registerCommand(c) {
  if (!c?.id || typeof c.run !== 'function') throw new Error('command needs id and run');
  cmds.set(c.id, { category: '', keys: '', altKeys: [], when: null, ...c });
  subs.forEach((f) => f());
  return () => { if (cmds.get(c.id)?.run === c.run) { cmds.delete(c.id); subs.forEach((f) => f()); } };
}
export const registerCommands = (list) => { const offs = list.map(registerCommand); return () => offs.forEach((o) => o()); };
export const getCommand = (id) => cmds.get(id) ?? null;
// Enabled commands only (when() false hides them from the palette and blocks keys).
export const listCommands = () => [...cmds.values()].filter((c) => !c.when || c.when());
export function runCommand(id, ...args) {
  const c = cmds.get(id);
  if (!c || (c.when && !c.when())) return false;
  c.run(...args);
  return true;
}
export const onCommandsChanged = (f) => { subs.add(f); return () => subs.delete(f); };

// 'Ctrl+K Ctrl+S' -> ['Ctrl+K', 'Ctrl+S']
export const splitChords = (keys) => String(keys || '').trim().split(/\s+/).filter(Boolean);

// Primary keys plus any altKeys, as a flat list of sequences.
export function commandKeyList(c) {
  const list = [];
  const add = (k) => { if (Array.isArray(k)) k.forEach(add); else if (k) list.push(k); };
  add(c?.keys);
  add(c?.altKeys);
  return list;
}
export const primaryKeys = (c) => commandKeyList(c)[0] || '';

// One chord ('Ctrl+Shift+P') -> matches a KeyboardEvent. isMac swaps Ctrl for Meta.
// A multi-chord string matches its first chord, so callers can detect a prefix; full sequences
// are resolved by the key dispatcher.
export function matchesKeys(keys, e, isMac = false) {
  if (!keys) return false;
  const chord = splitChords(keys)[0];
  if (!chord) return false;
  const parts = chord.split('+'); const key = parts.pop().toLowerCase();
  const want = { ctrl: parts.includes('Ctrl'), shift: parts.includes('Shift'), alt: parts.includes('Alt') };
  const ctrl = isMac ? e.metaKey : e.ctrlKey;
  if (ctrl !== want.ctrl || e.shiftKey !== want.shift || e.altKey !== want.alt) return false;
  const k = String(e.key).toLowerCase();
  const code = String(e.code || '');
  if (key === '`') return k === '`' || code === 'Backquote';
  if (key === ',') return k === ',' || code === 'Comma';
  if (key === '\\') return k === '\\' || code === 'Backslash';
  if (key === '-') return k === '-' || code === 'Minus';
  if (key === 'tab') return k === 'tab';
  return k === key || code.toLowerCase() === 'key' + key;
}
// Label for menus/palette: 'Ctrl+Shift+P' -> '⇧⌘P' on Mac; 'Ctrl+K Ctrl+S' -> '⌘K ⌘S'.
export const keyLabel = (keys, isMac = false) => !keys ? '' : isMac
  ? keys.replace(/Ctrl\+/g, '⌘').replace(/Shift\+/g, '⇧').replace(/Alt\+/g, '⌥')
  : keys;
export const _reset = () => cmds.clear(); // tests only
