// Kiln colour themes. The theme is a data-theme attribute on <html>; the CSS tokens live in style.css.
export const THEMES = [
  { id: 'dark-modern', label: 'Kiln Dark' },
  { id: 'dark-plus', label: 'Kiln Dark+' },
];
const KEY = 'kiln.theme';
const DEFAULT = THEMES[0].id;
const known = (id) => THEMES.some((t) => t.id === id);

export function getTheme() {
  let id = null;
  try { id = globalThis.localStorage?.getItem(KEY); } catch { /* storage blocked: use default */ }
  return known(id) ? id : DEFAULT;
}

export function setTheme(id) {
  const next = known(id) ? id : DEFAULT;
  try { globalThis.localStorage?.setItem(KEY, next); } catch { /* storage blocked: applies for this page only */ }
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = next;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('kiln-theme'));
  return next;
}

// Apply the saved theme as soon as the module loads (no-op outside a browser).
if (typeof document !== 'undefined') document.documentElement.dataset.theme = getTheme();
