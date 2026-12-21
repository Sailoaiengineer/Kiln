// Notification state that outlives a page load: Do Not Disturb (hides toast pop-ups; errors still show, as in VS Code)
// and "Do Not Show Again" per toast key. The notification center keeps every notification either way.
const DND_KEY = 'kiln.dnd';
const QUIET_KEY = 'kiln.quietToasts';
const ERROR_ICONS = new Set(['triangle-alert', 'circle-alert']);

// Pure: whether a toast with this icon pops up.
export function toastVisible(ic, { dnd = false, quiet = false } = {}) {
  return ERROR_ICONS.has(ic) || (!dnd && !quiet);
}

const readQuiet = () => {
  try { return JSON.parse(globalThis.localStorage?.getItem(QUIET_KEY) || '[]'); } catch { return []; }
};
export const isDnd = () => globalThis.localStorage?.getItem(DND_KEY) === '1';
export function setDnd(on) { globalThis.localStorage?.setItem(DND_KEY, on ? '1' : '0'); }
export const isQuiet = (key) => !!key && readQuiet().includes(key);
export function setQuiet(key) {
  if (key && !isQuiet(key)) globalThis.localStorage?.setItem(QUIET_KEY, JSON.stringify([...readQuiet(), key]));
}
export const shouldShowToast = (ic, key) => toastVisible(ic, { dnd: isDnd(), quiet: isQuiet(key) });
