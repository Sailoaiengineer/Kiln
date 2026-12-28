// VS Code-style command registry. Every feature registers its commands here; the menu bar, keybindings
// and the command palette all read from it, so a command only needs to be declared once.
// A command: { id, title, category?, keys?, when?, run }. keys use VS Code notation, e.g. 'Ctrl+Shift+P', 'Ctrl+`',
// or a two-step chord 'Ctrl+K Ctrl+T' (keybindings.js handles the wait for the second part). 'Ctrl' means Cmd on macOS.
const cmds = new Map();
const subs = new Set();

export function registerCommand(c) {
  if (!c?.id || typeof c.run !== 'function') throw new Error('command needs id and run');
  cmds.set(c.id, { category: '', keys: '', when: null, ...c });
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

// 'Ctrl+Shift+P' -> matches a KeyboardEvent (one part of a chord at a time). isMac swaps Ctrl for Meta.
export function matchesKeys(keys, e, isMac = false) {
  if (!keys) return false;
  const parts = keys.split('+'); const key = parts.pop().toLowerCase();
  const want = { ctrl: parts.includes('Ctrl'), shift: parts.includes('Shift'), alt: parts.includes('Alt') };
  const ctrl = isMac ? e.metaKey : e.ctrlKey;
  if (ctrl !== want.ctrl || e.shiftKey !== want.shift || e.altKey !== want.alt) return false;
  const k = String(e.key).toLowerCase();
  const code = String(e.code || '');
  if (key === '`') return k === '`' || code === 'Backquote';
  if (key === ',') return k === ',' || code === 'Comma';
  if (key === '\\') return k === '\\' || code === 'Backslash';
  if (key === 'tab') return k === 'tab';
  if (k === key) return true;
  // The physical key counts only when the layout types no Latin letter there (Cyrillic, Greek) or Option changed it on a Mac.
  // Otherwise AZERTY's Ctrl+Z (on KeyW) would close the editor, and AltGr+N would open a file instead of typing a letter.
  const altGr = !isMac && e.ctrlKey && e.altKey;
  return !/^[\x20-\x7e]$/.test(k) && !altGr && code.toLowerCase() === 'key' + key;
}
// Label for menus/palette: 'Ctrl+Shift+P' -> '⇧⌘P' on Mac, 'Ctrl+K Ctrl+S' -> '⌘K ⌘S'.
export const keyLabel = (keys, isMac = false) => !keys ? '' : isMac
  ? keys.replace(/Ctrl\+/g, '⌘').replace(/Shift\+/g, '⇧').replace(/Alt\+/g, '⌥')
  : keys;
export const _reset = () => cmds.clear(); // tests only
