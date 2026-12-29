// Debugger data the page keeps: breakpoints per file (kept for the project in the browser's storage), what F5 does
// for a file, and the words the Run and Debug view shows. Pure, so it is tested without a page.

// storage: { getItem, setItem } (localStorage). key: one per project.
export function createBreakpoints(storage, key) {
  let map = {};
  try { map = JSON.parse(storage.getItem(key) ?? '{}') ?? {}; } catch { map = {}; }
  const subs = new Set();
  const save = () => { try { storage.setItem(key, JSON.stringify(map)); } catch {} subs.forEach((f) => f()); };
  const clean = (lines) => [...new Set(lines.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  const api = {
    lines: (path) => map[path] ?? [],
    all: () => structuredClone(map),
    has: (path, line) => api.lines(path).includes(line),
    set(path, lines) {
      const next = clean(lines);
      if (JSON.stringify(next) === JSON.stringify(api.lines(path))) return false;
      if (next.length) map[path] = next; else delete map[path];
      save();
      return true;
    },
    toggle(path, line) { const now = api.lines(path); api.set(path, now.includes(line) ? now.filter((n) => n !== line) : [...now, line]); return api.has(path, line); },
    // A file renamed or deleted takes its breakpoints along, or drops them.
    move(from, to) { if (!map[from]) return; if (to) map[to] = map[from]; delete map[from]; save(); },
    clear() { map = {}; save(); },
    list: () => Object.entries(map).flatMap(([path, lines]) => lines.map((line) => ({ path, line }))).sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
    onChange(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
  return api;
}

// The debugger Kiln uses for a file, or null (F5 then runs the file as before).
export const debugKind = (path) => (/\.py$/i.test(path ?? '') ? 'python' : /\.(js|mjs|cjs)$/i.test(path ?? '') ? 'node' : null);

const REASONS = { breakpoint: 'Paused on breakpoint', step: 'Paused', exception: 'Paused on exception', pause: 'Paused', entry: 'Paused on entry', 'function breakpoint': 'Paused on breakpoint' };
export const pausedLabel = (reason) => REASONS[reason] ?? 'Paused';

// The frame to show first when the program stops: the top one that is a file of the folder.
export const firstFileFrame = (frames) => Math.max(0, (frames ?? []).findIndex((f) => f.path));

export function endedLine({ code, message }) {
  if (message) return message;
  return code == null ? 'The program ended.' : `The program ended (exit code ${code}).`;
}
