// One global key dispatcher: finds the enabled command whose keys match and runs it.
// Multi-chord sequences (Ctrl+K Ctrl+S) wait for the second chord, like VS Code.
import { commandKeyList, listCommands, matchesKeys, runCommand, splitChords } from './commands.js';

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
export const CHORD_TIMEOUT_MS = 5000;
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS']);

export const isModifierOnly = (e) => MODIFIER_KEYS.has(e?.key);

// Typing in a field must keep working: a plain key only fires outside fields. Ctrl/Alt chords and F1/F5 always fire.
export function bindingAllowed(keys, editing) {
  if (!editing) return true;
  const first = splitChords(keys)[0] || '';
  return first.includes('Ctrl') || first.includes('Alt') || /^F(1|5)$/.test(first);
}

function allowedSequences(c, editing) {
  return commandKeyList(c).filter((keys) => keys && bindingAllowed(keys, editing));
}

// The first enabled command bound to this event as a single chord, or null.
// Multi-chord commands are ignored here; they are resolved after the prefix is pending.
export function findBinding(e, { isMac = IS_MAC, editing = false, commands = listCommands() } = {}) {
  return commands.find((c) => allowedSequences(c, editing).some((keys) => splitChords(keys).length === 1 && matchesKeys(keys, e, isMac))) ?? null;
}

// True when this event starts a registered multi-chord sequence.
export function findPrefix(e, { isMac = IS_MAC, editing = false, commands = listCommands() } = {}) {
  for (const c of commands) {
    for (const keys of allowedSequences(c, editing)) {
      const parts = splitChords(keys);
      if (parts.length > 1 && matchesKeys(parts[0], e, isMac)) return parts[0];
    }
  }
  return null;
}

// After `prefix` (a single chord string), the command whose next chord matches this event.
export function findChordBinding(e, prefix, { isMac = IS_MAC, editing = false, commands = listCommands() } = {}) {
  if (!prefix) return null;
  return commands.find((c) => allowedSequences(c, editing).some((keys) => {
    const parts = splitChords(keys);
    return parts.length > 1 && parts[0] === prefix && matchesKeys(parts[1], e, isMac);
  })) ?? null;
}

// Pure step of the dispatcher. state is { prefix }. Returns { action, command?, prefix?, consume }.
// consume=false on a prefix so Monaco can still see Ctrl+K and finish its own chords when Kiln does not handle the second key.
export function resolveKey(e, state, opts = {}) {
  const pending = state?.prefix || '';
  if (isModifierOnly(e)) return { action: pending ? 'wait' : 'none', prefix: pending, consume: false };
  if (pending) {
    if (e.key === 'Escape') return { action: 'cancel', prefix: '', consume: true };
    const chord = findChordBinding(e, pending, opts);
    if (chord) return { action: 'run', command: chord, prefix: '', consume: true };
    // Unmatched second key: drop the prefix and treat this event as a fresh keystroke.
    const next = resolveKey(e, { prefix: '' }, opts);
    return { ...next, cancelled: true };
  }
  const prefix = findPrefix(e, opts);
  if (prefix) return { action: 'wait', prefix, consume: false };
  const command = findBinding(e, opts);
  if (command) return { action: 'run', command, prefix: '', consume: true };
  return { action: 'none', prefix: '', consume: false };
}

// Capture phase, so bindings win over Monaco and the page; returns a disposer.
export function initKeybindings(target = document) {
  const state = { prefix: '' };
  let timer = null;
  const clearWait = () => { state.prefix = ''; if (timer) { clearTimeout(timer); timer = null; } };
  const armWait = (prefix) => {
    state.prefix = prefix;
    if (timer) clearTimeout(timer);
    timer = setTimeout(clearWait, CHORD_TIMEOUT_MS);
  };
  const onKey = (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    const editing = !!e.target?.closest?.('input, textarea, select, [contenteditable]');
    const step = resolveKey(e, state, { isMac: IS_MAC, editing });
    if (step.action === 'wait' && step.prefix) {
      armWait(step.prefix);
      if (step.consume) { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    if (step.action === 'cancel') {
      clearWait();
      if (step.consume) { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    if (step.cancelled) clearWait();
    if (step.action !== 'run' || !step.command || !runCommand(step.command.id)) {
      if (state.prefix && step.action !== 'wait') clearWait();
      return;
    }
    clearWait();
    if (step.consume) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  target.addEventListener('keydown', onKey, true);
  return () => { clearWait(); target.removeEventListener('keydown', onKey, true); };
}
