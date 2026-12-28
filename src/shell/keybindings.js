// One global key dispatcher: finds the enabled command whose keys match and runs it.
// Two-step chords ('Ctrl+K Ctrl+S'): the first part waits for the second; any other key, Escape or CHORD_MS cancels.
import { listCommands, matchesKeys, runCommand } from './commands.js';

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
export const CHORD_MS = 5000; // Monaco's own chord timeout, so both give up together
const MODIFIER = /^(Control|Shift|Alt|Meta|AltGraph|OS)$/;

// Typing in a field must keep working: a plain key only fires outside fields. Ctrl/Alt chords and F1/F5 always fire.
export function bindingAllowed(keys, editing) {
  if (!editing) return true;
  return keys.includes('Ctrl') || keys.includes('Alt') || /^F(1|5)$/.test(keys);
}

// The first enabled command bound to this event, or null. After a chord's first part, pass that part as `pending`.
export function findBinding(e, { isMac = IS_MAC, editing = false, commands = listCommands(), pending = '' } = {}) {
  return commands.find((c) => {
    if (!c.keys || !bindingAllowed(c.keys, editing)) return false;
    const [first, second] = c.keys.split(' ');
    return pending ? first === pending && !!second && matchesKeys(second, e, isMac) : !second && matchesKeys(first, e, isMac);
  }) ?? null;
}

// The first part of an enabled chord this event starts ('Ctrl+K'), or ''.
export function findChordStart(e, { isMac = IS_MAC, editing = false, commands = listCommands() } = {}) {
  const c = commands.find((c) => c.keys?.includes(' ') && bindingAllowed(c.keys, editing) && matchesKeys(c.keys.split(' ')[0], e, isMac));
  return c ? c.keys.split(' ')[0] : '';
}

// Capture phase, so bindings win over Monaco and the page; returns a disposer.
export function initKeybindings(target = document) {
  let pending = '', timer = 0;
  const cancel = () => { pending = ''; clearTimeout(timer); };
  const onKey = (e) => {
    if (e.defaultPrevented || e.isComposing || MODIFIER.test(e.key)) return; // Ctrl pressed again between the two parts
    const editing = !!e.target?.closest?.('input, textarea, select, [contenteditable]');
    // Monaco keeps its own chord state (Ctrl+K Ctrl+C comments a line), so chord keys still reach it: it starts with us,
    // runs its own chords on a second key we don't bind, and on one we do finds nothing and leaves chord mode.
    const monaco = !!e.target?.closest?.('.monaco-editor');
    const opts = { isMac: IS_MAC, editing };
    if (pending) {
      const c = findBinding(e, { ...opts, pending });
      cancel();
      if (c) runCommand(c.id);
      // Like VS Code, the second key is used up even when it matches nothing; Escape just cancels.
      e.preventDefault();
      if (!monaco) e.stopPropagation();
      return;
    }
    const c = findBinding(e, opts);
    if (c) {
      if (!runCommand(c.id)) return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    pending = findChordStart(e, opts);
    if (!pending) return;
    timer = setTimeout(cancel, CHORD_MS);
    // shortcut: assumes Monaco treats a chord's first key only as its own chord start (true for Ctrl+K); revisit for others.
    if (monaco) return;
    e.preventDefault();
    e.stopPropagation();
  };
  target.addEventListener('keydown', onKey, true);
  return () => { cancel(); target.removeEventListener('keydown', onKey, true); };
}
