// Keyboard shortcuts for the 3D modeler: key -> action name. Pure, no DOM and no THREE.
// The modeler attaches actionFor() to its own host element only.

// keys: lower-case event.key values. mod: Ctrl on Windows/Linux, Cmd on macOS. key/label feed the help popover.
const BINDINGS = [
  { keys: ['w'], mod: false, action: 'mode:translate', key: 'W', label: 'Move' },
  { keys: ['e'], mod: false, action: 'mode:rotate', key: 'E', label: 'Rotate' },
  { keys: ['r'], mod: false, action: 'mode:scale', key: 'R', label: 'Scale' },
  { keys: ['f'], mod: false, action: 'frame', key: 'F', label: 'Frame selection' },
  { keys: ['delete', 'backspace'], mod: false, action: 'delete', key: 'Delete / Backspace', label: 'Delete selection' },
  { keys: ['d'], mod: true, action: 'duplicate', key: 'Ctrl/Cmd+D', label: 'Duplicate selection' },
  { keys: ['a'], mod: true, action: 'select-all', key: 'Ctrl/Cmd+A', label: 'Select all' },
  { keys: ['escape'], mod: false, action: 'deselect', key: 'Esc', label: 'Deselect' },
  { keys: ['g'], mod: false, action: 'snap', key: 'G', label: 'Toggle grid snap' },
  { keys: ['1'], mod: false, action: 'view:front', key: '1', label: 'Front view' },
  { keys: ['3'], mod: false, action: 'view:right', key: '3', label: 'Right view' },
  { keys: ['7'], mod: false, action: 'view:top', key: '7', label: 'Top view' },
  { keys: ['5'], mod: false, action: 'ortho', key: '5', label: 'Perspective / orthographic' },
  { keys: ['0'], mod: false, action: 'reset-camera', key: '0', label: 'Reset camera' },
];

// For a shortcuts help popover: [{ key, label, action }].
export const KEYMAP = BINDINGS.map(({ key, label, action }) => ({ key, label, action }));

// navigator-like input: userAgentData.platform (preferred) or platform.
export const isMacPlatform = (nav) => /mac|iphone|ipad/i.test(nav?.userAgentData?.platform ?? nav?.platform ?? '');

// Inputs, textareas, selects, contenteditable and Monaco editors keep their own keys.
export function isEditableTarget(t) {
  if (!t) return false;
  const tag = String(t.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!t.isContentEditable || !!t.closest?.('.monaco-editor');
}

// Action name for a keydown event, or null. Plain keys take no modifier; mod keys take the platform's
// modifier only (Cmd on macOS, Ctrl elsewhere) and no Shift or Alt. Held keys do nothing extra.
export function actionFor(e, { mac = false } = {}) {
  if (!e || e.repeat || isEditableTarget(e.target)) return null;
  const k = String(e.key ?? '').toLowerCase();
  const b = BINDINGS.find((x) => x.keys.includes(k));
  if (!b) return null;
  const primary = mac ? e.metaKey : e.ctrlKey;
  const other = mac ? e.ctrlKey : e.metaKey;
  if (other || e.altKey || e.shiftKey) return null;
  return !!primary === b.mod ? b.action : null;
}
