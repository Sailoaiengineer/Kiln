// Pure helpers for the live AI write: how fast text is revealed, and where a streamed block sits in a file.
// No DOM or Monaco imports, so node:test can check them.

export const BASE_CPS = 60; // steady typing pace, characters per second
export const MAX_LAG_S = 1; // when far behind the stream, the rest is shown within this many seconds (keeps lag under ~1.5 s)

const isHigh = (c) => c >= 0xd800 && c <= 0xdbff;

export function commonPrefix(a, b) {
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  // Never cut a surrogate pair in half.
  if (p > 0 && p < max && isHigh(a.charCodeAt(p - 1))) p--;
  return p;
}

// Next shown text for one frame. `shown` is kept if it still agrees with `target`; otherwise it falls back to the
// common prefix (the stream changed earlier text). `carry` keeps fractional characters between frames.
export function typeStep(target, shown, dtMs, carry = 0, cps = BASE_CPS) {
  const p = commonPrefix(shown, target);
  if (p >= target.length) return { text: target, carry: 0 };
  const rate = Math.max(cps, (target.length - p) / MAX_LAG_S);
  const want = (rate * Math.max(0, dtMs)) / 1000 + carry;
  let end = p + Math.floor(want);
  if (end > p && end < target.length && isHigh(target.charCodeAt(end - 1))) end++;
  end = Math.min(end, target.length);
  return { text: target.slice(0, end), carry: end === target.length ? 0 : want - Math.floor(want) };
}

// The one range that changes between two strings: replace src[start, end) with `text`.
export function minimalEdit(from, to) {
  const max = Math.min(from.length, to.length);
  const start = commonPrefix(from, to);
  let s = 0;
  while (s < max - start && from.charCodeAt(from.length - 1 - s) === to.charCodeAt(to.length - 1 - s)) s++;
  return { start, end: from.length - s, text: to.slice(start, to.length - s) };
}

// Where a SEARCH/REPLACE block lands in `src`: head and tail stay put, `target` is what gets typed between them.
// An empty search means the whole file is replaced. A search that is not in the file changes nothing.
export function liveRegion(src, search, replace) {
  if (!search) return { found: true, head: '', tail: '', target: replace };
  const idx = src.indexOf(search);
  if (idx === -1) return { found: false, head: src, tail: '', target: '' };
  return { found: true, head: src.slice(0, idx), tail: src.slice(idx + search.length), target: replace };
}
