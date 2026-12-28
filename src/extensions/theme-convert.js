// VS Code colour theme (already merged with its `include` parents) -> Monaco theme data + Kiln's CSS variables.

const hex = (v) => {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (/^#[0-9a-f]{3,4}$/i.test(s)) return '#' + [...s.slice(1)].map((c) => c + c).join('');
  return /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) ? s : null;
};

// Monaco's built-in (Monarch) languages use short token names. These scopes are what themes colour them by.
const MONARCH = [
  ['comment', 'comment'], ['string', 'string'], ['string.regexp', 'regexp'], ['constant.numeric', 'number'],
  ['keyword', 'keyword'], ['storage.type', 'keyword'], ['keyword.operator', 'operator'], ['entity.name.type', 'type'],
  ['support.type', 'type'], ['entity.name.function', 'function'], ['variable', 'variable'], ['variable', 'identifier'],
  ['entity.name.tag', 'tag'], ['entity.other.attribute-name', 'attribute.name'], ['string', 'attribute.value'],
  ['punctuation', 'delimiter'], ['constant.language', 'constant'],
];

export const baseOf = (uiTheme) => ({ vs: 'vs', 'hc-black': 'hc-black', 'hc-light': 'hc-light' })[uiTheme] ?? 'vs-dark';
export const isLight = (uiTheme) => uiTheme === 'vs' || uiTheme === 'hc-light';

export function toMonacoTheme(theme, uiTheme) {
  const rules = [];
  const byScope = new Map();
  for (const tc of Array.isArray(theme.tokenColors) ? theme.tokenColors : []) {
    const st = tc?.settings ?? {};
    const rule = {};
    if (hex(st.foreground)) rule.foreground = hex(st.foreground).slice(1, 7);
    if (hex(st.background)) rule.background = hex(st.background).slice(1, 7);
    if (typeof st.fontStyle === 'string') rule.fontStyle = st.fontStyle;
    if (!Object.keys(rule).length) continue;
    const scopes = tc.scope == null ? [''] : (Array.isArray(tc.scope) ? tc.scope : String(tc.scope).split(','));
    for (const sc of scopes.map((x) => String(x).trim())) {
      // A scope like "source.js string" is a descendant selector; Monaco matches one name, so use the last part.
      const name = sc.split(/\s+/).pop() ?? '';
      if (!byScope.has(name)) byScope.set(name, rule);
      rules.push({ token: name, ...rule });
    }
  }
  // Aliases first, so a theme rule written for the short name wins.
  const alias = [];
  for (const [scope, token] of MONARCH) {
    if (byScope.has(token)) continue;
    let r = null;
    for (let s = scope; s && !r; s = s.includes('.') ? s.slice(0, s.lastIndexOf('.')) : '') r = byScope.get(s) ?? null;
    if (r) alias.push({ token, ...r });
  }
  const colors = {};
  for (const [k, v] of Object.entries(theme.colors ?? {})) if (hex(v)) colors[k] = hex(v);
  const global = byScope.get('');
  if (!colors['editor.foreground'] && global?.foreground) colors['editor.foreground'] = '#' + global.foreground;
  if (!colors['editor.background'] && global?.background) colors['editor.background'] = '#' + global.background;
  return { base: baseOf(uiTheme), inherit: true, rules: [...alias, ...rules], colors };
}

// Kiln CSS variable <- first VS Code colour key that the theme sets.
const VARS = {
  '--bg-app': ['editor.background'],
  '--bg-panel': ['sideBar.background', 'activityBar.background', 'editor.background'],
  '--bg-elev': ['editorWidget.background', 'dropdown.background', 'sideBar.background'],
  '--bg-widget': ['quickInput.background', 'editorWidget.background', 'menu.background'],
  '--bg-sel': ['list.inactiveSelectionBackground', 'list.activeSelectionBackground'],
  '--bg-input': ['input.background', 'dropdown.background'],
  '--border': ['sideBar.border', 'panel.border', 'editorGroup.border', 'contrastBorder'],
  '--border-strong': ['input.border', 'dropdown.border', 'widget.border', 'contrastBorder'],
  '--text': ['foreground', 'editor.foreground', 'sideBar.foreground'],
  '--text-2': ['descriptionForeground', 'sideBarSectionHeader.foreground', 'tab.inactiveForeground'],
  '--text-3': ['editorLineNumber.foreground', 'disabledForeground'],
  '--accent': ['button.background', 'focusBorder'],
  '--accent-h': ['button.hoverBackground', 'button.background'],
  '--accent-ink': ['button.foreground'],
  '--accent-border': ['button.border', 'focusBorder', 'button.background'],
  '--focus': ['focusBorder'],
  '--link': ['textLink.foreground'],
  '--list-active': ['list.activeSelectionBackground'],
  '--list-hover': ['list.hoverBackground'],
  '--badge-bg': ['badge.background', 'activityBarBadge.background'],
  '--badge-fg': ['badge.foreground', 'activityBarBadge.foreground'],
  '--statusbar-bg': ['statusBar.background'],
  '--statusbar-fg': ['statusBar.foreground'],
  '--statusbar-remote': ['statusBarItem.remoteBackground', 'statusBar.background'],
};

export function cssVars(colors, uiTheme) {
  const out = {};
  for (const [v, keys] of Object.entries(VARS)) {
    const k = keys.find((x) => hex(colors[x]));
    if (k) out[v] = hex(colors[k]);
  }
  out['color-scheme'] = isLight(uiTheme) ? 'light' : 'dark';
  return out;
}

// A theme's `include` chain, parents first: colours and token rules of the child win.
export function mergeThemes(chain) {
  const out = { colors: {}, tokenColors: [] };
  for (const t of chain) {
    Object.assign(out.colors, t?.colors ?? {});
    if (Array.isArray(t?.tokenColors)) out.tokenColors.push(...t.tokenColors);
  }
  return out;
}
