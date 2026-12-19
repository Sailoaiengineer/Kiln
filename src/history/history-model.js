// Pure helpers for the file history panel: no DOM, no network. Timestamps may arrive as epoch ms or ISO strings.

const RANK = { Viewer: 0, Editor: 1, Admin: 2, Owner: 3 };

export const toMs = (v) => (typeof v === 'number' ? v : Date.parse(v));

// "just now", "4 min ago", "2 h ago", "3 days ago", then a short date.
export function relativeTime(ts, now = Date.now()) {
  const t = toMs(ts);
  if (!Number.isFinite(t)) return '';
  const s = Math.floor((now - t) / 1000);
  if (s < 60) return 'just now'; // also covers clocks slightly ahead of this one
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return d === 1 ? '1 day ago' : `${d} days ago`;
  return new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function absoluteTime(ts) {
  const t = toMs(ts);
  return Number.isFinite(t) ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

// Size change against the previous (older) version. The oldest version has nothing to compare with.
export function sizeChange(size, prevSize) {
  if (!Number.isFinite(size)) return { text: '', tone: 'same' };
  if (!Number.isFinite(prevSize)) return { text: `${size} ${size === 1 ? 'char' : 'chars'}`, tone: 'new' };
  const d = size - prevSize;
  if (d === 0) return { text: 'No size change', tone: 'same' };
  const n = Math.abs(d);
  return { text: `${d > 0 ? '+' : '-'}${n} ${n === 1 ? 'char' : 'chars'}`, tone: d > 0 ? 'up' : 'down' };
}

// Edits carry no tag: only the versions that record a restore, delete or import are worth naming.
const REASON = { restore: 'Restore', delete: 'Deleted', import: 'Imported' }; // restore marks both the saved state before a restore and the restored content
export const reasonLabel = (reason) => REASON[reason] ?? null;

// Viewers read history and diffs; restoring needs Editor or above.
export const canRestore = (role) => (RANK[role] ?? -1) >= RANK.Editor;

// Newest deletion first; equal times fall back to path so the order is stable.
export function sortDeleted(files) {
  return [...(files ?? [])].sort((a, b) => (toMs(b.deletedAt) - toMs(a.deletedAt)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function initials(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  return (words.map((w) => [...w][0]).join('').slice(0, 2) || '?').toUpperCase();
}

export const fileName = (path) => String(path ?? '').split('/').pop();
export const dirName = (path) => { const i = String(path ?? '').lastIndexOf('/'); return i < 0 ? '' : path.slice(0, i); };
