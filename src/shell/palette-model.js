// Quick Input logic with no DOM: fuzzy matching, mode switching and ranking for the palette.
// Scores are higher for better matches. positions are the indexes in text that matched, for highlighting.

const SEP = ' /\\_-.:(),';

// Best greedy subsequence match of query in text. Tries every start so a word-start match wins over a later one.
export function fuzzyMatch(query, text) {
  const q = String(query).toLowerCase(), t = String(text), tl = t.toLowerCase();
  if (!q) return { score: 0, positions: [] };
  let best = null;
  for (let start = tl.indexOf(q[0]); start !== -1; start = tl.indexOf(q[0], start + 1)) {
    const pos = [];
    let score = 0, last = -2, ti = start;
    for (let qi = 0; qi < q.length; qi++) {
      ti = tl.indexOf(q[qi], ti);
      if (ti === -1) { pos.length = 0; break; }
      pos.push(ti);
      const boundary = ti === 0 || SEP.includes(t[ti - 1]) || (t[ti] !== tl[ti] && t[ti - 1] === tl[ti - 1]);
      score += 1 + (ti === last + 1 ? 2 : 0) + (boundary ? 3 : 0);
      if (pos.length > 1 && ti > last + 1) score -= Math.min(ti - last - 1, 5) * 0.2;
      last = ti; ti++;
    }
    if (pos.length !== q.length) continue;
    score -= start * 0.05 + t.length * 0.005;
    if (!best || score > best.score) best = { score, positions: pos };
  }
  return best;
}

// Split the input into a mode: '>' means commands, anything else means files.
export function parseInput(value) {
  const v = String(value ?? '');
  return v.startsWith('>') ? { mode: 'commands', query: v.slice(1).trimStart() } : { mode: 'files', query: v };
}

// Keeps the matching items, best score first, ties keep their given order. Items: { label, ... } or any object with a text() getter via key.
// recentIds (optional) lifts recently used items to the top when there is no query.
export function rankItems(items, query, { key = (i) => i.label, recent = [], idOf = (i) => i.id, limit = 200 } = {}) {
  const q = String(query ?? '').trim();
  if (!q) {
    const rank = (i) => { const r = recent.indexOf(idOf(i)); return r === -1 ? Infinity : r; };
    return items.map((item, n) => ({ item, positions: [], n }))
      .sort((a, b) => rank(a.item) - rank(b.item) || a.n - b.n)
      .slice(0, limit).map(({ item }) => ({ item, positions: [] }));
  }
  const out = [];
  items.forEach((item, n) => {
    const m = fuzzyMatch(q, key(item));
    if (!m) return;
    const r = recent.indexOf(idOf(item));
    const bonus = r === -1 ? 0 : Math.max(0, 2 - r * 0.1);
    out.push({ item, positions: m.positions, score: m.score + bonus, n });
  });
  out.sort((a, b) => b.score - a.score || a.n - b.n);
  return out.slice(0, limit).map(({ item, positions }) => ({ item, positions }));
}

// 'Formatter: Format JSON' stays as given; a command with a category gets 'Category: Title'.
export const commandLabel = (c) => (c.category && !String(c.title).includes(': ') ? `${c.category}: ${c.title}` : c.title);

// Splits a file path into the base name (shown big) and the folder (shown dim). positions refer to the path.
export function splitPath(path) {
  const i = path.lastIndexOf('/');
  return { base: path.slice(i + 1), dir: i >= 0 ? path.slice(0, i) : '', baseStart: i + 1 };
}

// Adds an id to the front of a most-recently-used list, no duplicates, at most max entries.
export function pushRecent(list, id, max = 20) {
  return [id, ...list.filter((x) => x !== id)].slice(0, max);
}
