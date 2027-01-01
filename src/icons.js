// Icons: Codicons (Microsoft, CC BY 4.0) like VS Code's own UI. Callers keep using lucide-style names;
// MAP turns each into a codicon. Names with no sensible codicon (3D primitives, a few tools) stay as Lucide SVG.
import { Cylinder, Cone, Torus, TreePine, Rotate3d, Scaling, Keyboard, UserMinus } from 'lucide';

// Styles load in the browser only: node tests import this module without a DOM and cannot parse CSS.
// Vite still bundles them (and the codicon font); the icons show once the stylesheet arrives.
if (typeof document !== 'undefined') {
  import('@vscode/codicons/dist/codicon.css');
  import('./icons.css');
}

// Lucide name -> codicon name (see node_modules/@vscode/codicons/dist/codicon.css for the glyph list).
const MAP = {
  files: 'files', search: 'search', 'git-branch': 'source-control', blocks: 'extensions', puzzle: 'extensions',
  box: 'package', package: 'package', sparkles: 'sparkle', 'message-square': 'comment-discussion', 'layout-grid': 'home',
  settings: 'settings-gear', 'square-terminal': 'terminal', terminal: 'terminal', monitor: 'browser',
  'panel-right': 'layout-sidebar-right', 'columns-2': 'split-horizontal', 'maximize-2': 'screen-full',
  'user-plus': 'person-add', user: 'account', users: 'organization', 'key-round': 'key', shield: 'shield',
  'log-out': 'log-out', bell: 'bell', 'bell-off': 'bell-slash', x: 'close', 'chevron-right': 'chevron-right',
  'chevron-down': 'chevron-down', 'chevron-left': 'chevron-left', 'chevron-up': 'chevron-up', 'arrow-right': 'arrow-right',
  'arrow-down-to-line': 'cloud-download', folder: 'folder', 'folder-open': 'folder-opened', 'folder-plus': 'new-folder',
  'file-plus': 'new-file', file: 'file', 'file-code': 'file-code', 'file-text': 'file-text', braces: 'json',
  database: 'database', 'copy-minus': 'collapse-all', copy: 'copy', 'copy-plus': 'copy', 'bookmark-plus': 'bookmark',
  history: 'history', 'rotate-ccw': 'refresh', 'refresh-cw': 'refresh', 'undo-2': 'discard', 'redo-2': 'redo',
  'git-commit-horizontal': 'git-commit', 'git-compare': 'git-compare', github: 'logo-github', 'mouse-pointer-2': 'cursor',
  move: 'move', magnet: 'magnet', eye: 'eye', 'eye-off': 'eye-closed', lock: 'lock-small', 'lock-open': 'unlock',
  'trash-2': 'trash', pencil: 'edit', 'square-pen': 'edit', check: 'check', 'circle-check': 'pass',
  'triangle-alert': 'alert', 'circle-alert': 'error', info: 'info', plus: 'add', ellipsis: 'more',
  download: 'cloud-download', upload: 'cloud-upload', play: 'play', square: 'primitive-square', circle: 'circle-outline',
  send: 'send', 'send-horizontal': 'send', 'search-x': 'search-stop', link: 'link', 'external-link': 'link-external',
  mail: 'mail', inbox: 'inbox', plug: 'plug', 'cloud-off': 'debug-disconnect', 'code-xml': 'code', 'code-2': 'code',
  'list-checks': 'checklist', 'bar-chart-2': 'graph', 'wand-sparkles': 'wand', palette: 'paintcan', flame: 'flame',
  video: 'device-camera-video',
};

// Names with no codicon match, kept as Lucide SVG so nothing renders blank.
const L = { Cylinder, Cone, Torus, TreePine, Rotate3d, Scaling, Keyboard, UserMinus };
// Codicon names used directly (identity).
MAP.house = 'home'; MAP.lamp = 'lightbulb';
for (const n of ['add', 'sparkle', 'loading', 'pass', 'pass-filled', 'error', 'circle-slash', 'circle-outline', 'warning', 'info', 'history', 'ellipsis', 'close', 'refresh', 'clear-all', 'collapse-all', 'case-sensitive', 'whole-word', 'regex', 'replace-all', 'source-control', 'git-commit', 'discard', 'go-to-file', 'open-preview', 'layout-sidebar-left', 'layout-sidebar-right', 'layout-panel', 'split-horizontal', 'chevron-up', 'record', 'debug-start', 'debug-alt', 'debug-continue', 'debug-step-over', 'debug-step-into', 'debug-step-out', 'debug-stop', 'debug-pause', 'debug-restart', 'debug', 'run-all', 'notebook', 'arrow-up', 'arrow-down', 'check-all', 'trash', 'symbol-number', 'mail', 'home', 'account', 'organization', 'sync', 'bell', 'search', 'package', 'play', 'more']) if (!Object.hasOwn(MAP, n)) MAP[n] = n;
const LUCIDE = {
  cylinder: 'Cylinder', cone: 'Cone', torus: 'Torus', 'tree-pine': 'TreePine', 'rotate-3d': 'Rotate3d',
  scaling: 'Scaling', keyboard: 'Keyboard', 'user-minus': 'UserMinus',
};

const FALLBACK = 'circle-outline';
const attr = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const px = (size) => (Number.isFinite(+size) && +size > 0 ? +size : 16);

// Lucide node -> SVG string, for the few names kept from Lucide.
function lucideSvg(node, size, cls) {
  const kids = node.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${attr(v)}"`).join(' ')}/>`).join('');
  return `<svg class="ic ${attr(cls)}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kids}</svg>`;
}

export function icon(name, size = 16, cls = '') {
  const s = px(size);
  const cdn = Object.hasOwn(MAP, name) && MAP[name];
  if (cdn) return `<i class="ic codicon codicon-${cdn} ${attr(cls)}" style="font-size:${s}px" aria-hidden="true"></i>`;
  const lucide = Object.hasOwn(LUCIDE, name) && LUCIDE[name];
  if (lucide) return lucideSvg(L[lucide], s, cls);
  console.warn('missing icon', name);
  return `<i class="ic codicon codicon-${FALLBACK} ${attr(cls)}" style="font-size:${s}px" aria-hidden="true"></i>`;
}

// Exported for tests: the codicon each name uses, and whether a name has any icon at all.
export const CODICON_MAP = MAP;
export const hasIcon = (name) => Object.hasOwn(MAP, name) || Object.hasOwn(LUCIDE, name);
