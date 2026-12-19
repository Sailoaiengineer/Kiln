// Pure helpers for the live preview console and frame sizing (no DOM), so they can be unit tested.

export const FILTERS = [['all', 'All'], ['error', 'Errors'], ['warn', 'Warnings'], ['log', 'Logs']];
export const groupOf = (level) => (level === 'error' || level === 'warn' ? level : 'log');

// Collapses consecutive identical entries (same level and text) into one row with a repeat count.
export function groupRepeats(entries) {
  const rows = [];
  for (const e of entries) {
    const last = rows.at(-1);
    if (last && last.level === e.level && last.text === e.text) last.count++;
    else rows.push({ ...e, count: 1 });
  }
  return rows;
}

// Counts per filter, where a repeated row counts once for each repeat.
export function countLevels(rows) {
  const counts = { all: 0, error: 0, warn: 0, log: 0 };
  for (const r of rows) { counts.all += r.count; counts[groupOf(r.level)] += r.count; }
  return counts;
}

export const filterRows = (rows, filter) => (filter === 'all' ? rows : rows.filter((r) => groupOf(r.level) === filter));

// Long or multi-line values (pretty JSON, tables) start collapsed to one line.
export function oneLine(text, max = 160) {
  const s = text.replace(/\s*\n\s*/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
export const isLongEntry = (text, max = 160) => text.includes('\n') || text.length > max;

// A stack-trace reference to a project file is <origin>/preview/<capId>/<path>:<line>:<column>. The origin is optional.
// The capability id is 22 base64url characters (16 random bytes, server/modules/run/preview.js).
const REF = /(?:[a-z][\w+.-]*:\/\/[^\s/]+)?\/preview\/[\w-]{22}\/(\S+?):(\d+):(\d+)/gi;
const decodeSafe = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// The project path of a reference. The frame adds ?r=<time> to every URL, and a literal ? or # in a file name
// arrives percent-encoded, so cutting at the first raw ? or # is safe. A directory means its index.html.
export function refFile(raw) {
  const path = raw.split(/[?#]/)[0].split('/').map(decodeSafe).join('/');
  return path === '' || path.endsWith('/') ? `${path}index.html` : path;
}

// Splits a log line into plain text parts and file-location parts (rendered as links).
export function splitRefs(text) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(REF)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    const file = refFile(m[1]);
    parts.push({ text: `${file}:${m[2]}:${m[3]}`, file, line: Number(m[2]), column: Number(m[3]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

// Repeat-collapsed console history for Up/Down. index === history.length means a new, empty line.
export function recall(history, index, dir) {
  const next = Math.min(history.length, Math.max(0, index + dir));
  return { index: next, value: next === history.length ? '' : history[next] };
}
export function pushHistory(history, line, max = 100) {
  if (!line.trim() || history.at(-1) === line) return history;
  return [...history, line].slice(-max);
}

// Viewport presets for the preview frame. Responsive has no size: the frame fills the stage.
export const VIEWPORTS = [
  { id: 'responsive', label: 'Responsive' },
  { id: 'mobile', label: 'Mobile 390×844', width: 390, height: 844 },
  { id: 'tablet', label: 'Tablet 820×1180', width: 820, height: 1180 },
  { id: 'desktop', label: 'Desktop 1440×900', width: 1440, height: 900 },
];

// Scale that fits a width x height frame into a box. Never enlarges; a box with no size (hidden panel) gives 1.
export function fitScale(width, height, boxW, boxH) {
  if (!(boxW > 0 && boxH > 0)) return 1;
  return Math.min(1, boxW / width, boxH / height);
}

export function dimsLabel(vp, scale) {
  return `${vp.width} × ${vp.height}${scale < 1 ? ` · ${Math.round(scale * 100)}%` : ''}`;
}
