// Pure matching for the Search view: no DOM, no Yjs. main.js renderSearch() uses these.

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// RegExp for a query. { re, error }: re is null when the query is empty or does not compile (error says why).
export function buildMatcher(query, { matchCase = false, wholeWord = false, regex = false } = {}) {
  if (!query) return { re: null, error: '' };
  let src = regex ? query : escapeRe(query);
  if (wholeWord) src = `(?<!\\w)(?:${src})(?!\\w)`;
  try {
    return { re: new RegExp(src, matchCase ? 'g' : 'gi'), error: '' };
  } catch (e) {
    return { re: null, error: e.message };
  }
}

// Matches in one text, in reading order: [{ line (1-based), col (1-based), len, lineText }]. Empty matches are skipped.
export function findInText(text, re) {
  const out = [];
  if (!re) return out;
  text.split(/\r?\n/).forEach((lineText, i) => {
    for (const m of lineText.matchAll(re)) {
      if (m[0].length) out.push({ line: i + 1, col: m.index + 1, len: m[0].length, lineText });
    }
  });
  return out;
}

// A short preview of a matching line: { pre, hit, post }. Keeps about 24 characters before the hit.
export function previewOf(lineText, col, len) {
  const s = col - 1;
  const start = Math.max(0, s - 24);
  return {
    pre: start ? `…${lineText.slice(start, s)}` : lineText.slice(0, s).trimStart(),
    hit: lineText.slice(s, s + len),
    post: lineText.slice(s + len, s + len + 120).trimEnd(),
  };
}

// Glob for one pattern: ** spans folders, * stays inside one segment, everything else is literal.
const globRe = (g) => new RegExp(`^${g.split(/(\*\*|\*)/).map((t) => (t === '**' ? '.*' : t === '*' ? '[^/]*' : escapeRe(t))).join('')}$`);

// True when `path` matches a comma-separated list of globs. A pattern with no "/" matches any path segment
// (so "*.js" or "src" both work); a pattern with a "/" matches from the root (so "src/*.js" or "src" match folder src).
export function pathMatches(path, spec) {
  const pats = String(spec ?? '').split(',').map((s) => s.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean);
  const segs = path.split('/');
  return pats.some((p) => {
    const re = globRe(p);
    return p.includes('/') ? segs.some((_, i) => re.test(segs.slice(0, i + 1).join('/'))) : segs.some((s) => re.test(s));
  });
}

// "Files to include / exclude" filter. Empty include means every file.
export function filterPath(path, { include = '', exclude = '' } = {}) {
  return (!include || pathMatches(path, include)) && !(exclude && pathMatches(path, exclude));
}

// Hits per file for [[path, text], ...]: { files: [{ path, matches }], error }. Files without hits are left out.
export function searchFiles(entries, query, opts = {}) {
  const { re, error } = buildMatcher(query, opts);
  if (!re) return { files: [], error };
  const files = [];
  for (const [path, text] of entries) {
    if (!filterPath(path, opts)) continue;
    const matches = findInText(text, re);
    if (matches.length) files.push({ path, matches });
  }
  return { files, error: '' };
}

// The text with every match replaced. Regex mode expands $1 style references; plain mode inserts the text as typed.
// shortcut: a regex that can match empty text also inserts at those spots, upgrade: skip zero-length matches here too.
export function replaceInText(text, query, opts = {}, replacement = '') {
  const { re } = buildMatcher(query, opts);
  if (!re) return text;
  // Line by line, as findInText matches, so ^ and $ work on every line and the count shown is the count replaced.
  const to = opts.regex ? replacement : () => replacement;
  return text.split(/(\r?\n)/).map((s, i) => (i % 2 ? s : s.replace(re, to))).join('');
}

// The single span that turns `a` into `b`: { start, del, ins }. Applying it keeps text outside the span (and collaborators' cursors) intact.
export function changeSpan(a, b) {
  const max = Math.min(a.length, b.length);
  let start = 0;
  while (start < max && a[start] === b[start]) start++;
  let end = 0;
  while (end < max - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { start, del: a.length - start - end, ins: b.slice(start, b.length - end) };
}
