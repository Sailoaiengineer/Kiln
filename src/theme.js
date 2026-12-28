// Kiln colour themes. The theme is a data-theme attribute on <html>; the CSS tokens live in style.css.
// Extension themes (src/extensions/host.js) join the list with ids 'ext:<extension>/<theme>' once extensions load.
export const THEMES = [
  { id: 'dark-modern', label: 'Kiln Dark Modern' },
  { id: 'dark-plus', label: 'Kiln Dark+ (classic)' },
];
const BUILTIN = THEMES.length;
const KEY = 'kiln.theme';
const DEFAULT = THEMES[0].id;
const known = (id) => THEMES.some((t) => t.id === id);
let extLoaded = false; // until extensions load, a saved extension theme is kept, not dropped
let onExtension = () => {}; // (theme | null) => void: applies or removes an extension theme's colours

export function getTheme() {
  let id = null;
  try { id = globalThis.localStorage?.getItem(KEY); } catch { /* storage blocked: use default */ }
  return known(id) || (!extLoaded && id?.startsWith('ext:')) ? id : DEFAULT;
}

export function setTheme(id) {
  const next = known(id) ? id : DEFAULT;
  try { globalThis.localStorage?.setItem(KEY, next); } catch { /* storage blocked: applies for this page only */ }
  const ext = THEMES.find((t) => t.id === next && t.ext) ?? null;
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = ext ? DEFAULT : next;
  onExtension(ext);
  return next;
}

// Replaces the extension themes with `list` ({ id, label, ext: true, ... }) and re-applies the saved theme.
export function setExtensionThemes(list, handler) {
  THEMES.splice(BUILTIN, THEMES.length, ...list.map((t) => ({ ...t, ext: true })));
  if (handler) onExtension = handler;
  extLoaded = true;
  let saved = null;
  try { saved = globalThis.localStorage?.getItem(KEY); } catch { /* none */ }
  if (saved?.startsWith('ext:') || THEMES.find((t) => t.id === getTheme())?.ext) setTheme(saved);
}

// Apply the saved theme as soon as the module loads (no-op outside a browser).
if (typeof document !== 'undefined') document.documentElement.dataset.theme = known(getTheme()) ? getTheme() : DEFAULT;
