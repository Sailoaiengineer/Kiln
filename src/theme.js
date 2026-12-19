// Colour themes. Minimal stand-in for the API agent 1 owns: THEMES, getTheme(), setTheme(id).
// Themes are { id, label }. setTheme stores 'kiln.theme' and sets document.documentElement.dataset.theme.
export const THEMES = [{ id: 'dark-modern', label: 'Dark Modern' }];
const KEY = 'kiln.theme';
export function getTheme() {
  const id = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
  return THEMES.some((t) => t.id === id) ? id : THEMES[0].id;
}
export function setTheme(id) {
  if (!THEMES.some((t) => t.id === id)) return false;
  try { localStorage.setItem(KEY, id); } catch { /* private mode: keep it for this page only */ }
  document.documentElement.dataset.theme = id;
  return true;
}
