// One global key dispatcher: finds the enabled command whose keys match and runs it.
import { listCommands, matchesKeys, runCommand } from './commands.js';

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');

// Typing in a field must keep working: a plain key only fires outside fields. Ctrl/Alt chords, F1 and the debug keys
// (F5, F6, F9, F10, F11, also with Shift) always fire, since they type nothing; the editor itself is a field.
export function bindingAllowed(keys, editing) {
  if (!editing) return true;
  return keys.includes('Ctrl') || keys.includes('Alt') || /^(Shift\+)?F(1|5|6|9|10|11)$/.test(keys);
}

// The first enabled command bound to this event, or null.
export function findBinding(e, { isMac = IS_MAC, editing = false, commands = listCommands() } = {}) {
  return commands.find((c) => c.keys && bindingAllowed(c.keys, editing) && matchesKeys(c.keys, e, isMac)) ?? null;
}

// Capture phase, so bindings win over Monaco and the page; returns a disposer.
export function initKeybindings(target = document) {
  const onKey = (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    const editing = !!e.target?.closest?.('input, textarea, select, [contenteditable]');
    const c = findBinding(e, { isMac: IS_MAC, editing });
    if (!c || !runCommand(c.id)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  target.addEventListener('keydown', onKey, true);
  return () => target.removeEventListener('keydown', onKey, true);
}
