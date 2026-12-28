// Pure line-level diff and diff3 merge. No I/O.

// Edit-distance cap (inserted + deleted lines). Above it a diff gives up, so worst-case time stays bounded.
export const MAX_D = 1000;

// Myers O(ND) diff, linear-space variant (middle snake). Memory is O(N+M) per
// recursion level instead of O(D^2) for stored traces, so large files with few edits stay cheap.
// Returns [{ op, text }], or null when the minimal edit distance exceeds maxD.
export function lineDiff(a, b, { maxD = MAX_D } = {}) {
  return diffOps(a.split('\n'), b.split('\n'), maxD);
}

function diffOps(A, B, maxD) {
  const out = [];
  return diffRange(A, 0, A.length, B, 0, B.length, out, maxD) ? out : null;
}

function diffRange(A, aLo, aHi, B, bLo, bHi, out, maxD) {
  while (aLo < aHi && bLo < bHi && A[aLo] === B[bLo]) { out.push({ op: ' ', text: A[aLo] }); aLo++; bLo++; }
  let suf = 0;
  while (aHi > aLo && bHi > bLo && A[aHi - 1] === B[bHi - 1]) { aHi--; bHi--; suf++; }
  if (aLo === aHi) {
    for (let j = bLo; j < bHi; j++) out.push({ op: '+', text: B[j] });
  } else if (bLo === bHi) {
    for (let i = aLo; i < aHi; i++) out.push({ op: '-', text: A[i] });
  } else {
    const s = middleSnake(A, aLo, aHi, B, bLo, bHi, maxD);
    if (!s) return false;
    if (!diffRange(A, aLo, s.x, B, bLo, s.y, out, maxD)) return false;
    for (let i = s.x; i < s.u; i++) out.push({ op: ' ', text: A[i] });
    if (!diffRange(A, s.u, aHi, B, s.v, bHi, out, maxD)) return false;
  }
  for (let i = aHi; i < aHi + suf; i++) out.push({ op: ' ', text: A[i] });
  return true;
}

// Returns the middle snake (x,y)->(u,v) in absolute indices, or null when the edit distance exceeds maxD.
// Requires both sides non-empty and differing at the ends.
function middleSnake(A, aLo, aHi, B, bLo, bHi, maxD) {
  const N = aHi - aLo, M = bHi - bLo;
  const delta = N - M, odd = (delta & 1) !== 0;
  const max = Math.ceil((N + M) / 2);
  const off = max + 1;
  const vf = new Int32Array(2 * max + 3), vb = new Int32Array(2 * max + 3);
  for (let d = 0; d <= max; d++) {
    if (2 * d - 1 > maxD) return null; // any path found from here on has distance >= 2d-1
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && vf[off + k - 1] < vf[off + k + 1])) ? vf[off + k + 1] : vf[off + k - 1] + 1;
      const x0 = x, y0 = x - k;
      let y = y0;
      while (x < N && y < M && A[aLo + x] === B[bLo + y]) { x++; y++; }
      vf[off + k] = x;
      if (odd && k >= delta - d + 1 && k <= delta + d - 1 && x + vb[off + delta - k] >= N) {
        return { x: aLo + x0, y: bLo + y0, u: aLo + x, v: bLo + y };
      }
    }
    for (let k = -d; k <= d; k += 2) {
      // Backward search runs on reversed sequences; reversed diagonal k is forward diagonal delta - k.
      let x = (k === -d || (k !== d && vb[off + k - 1] < vb[off + k + 1])) ? vb[off + k + 1] : vb[off + k - 1] + 1;
      const x0 = x, y0 = x - k;
      let y = y0;
      while (x < N && y < M && A[aHi - 1 - x] === B[bHi - 1 - y]) { x++; y++; }
      vb[off + k] = x;
      const fk = delta - k;
      if (!odd && fk >= -d && fk <= d && x + vf[off + fk] >= N) {
        if (2 * d > maxD) return null;
        return { x: aHi - x, y: bHi - y, u: aHi - x0, v: bHi - y0 };
      }
    }
  }
  throw new Error('middleSnake: no overlap found');
}

// Hunks as base ranges [s, e) replaced by lines.
function hunksOf(ops) {
  const hs = [];
  let i = 0, cur = null;
  for (const { op, text } of ops) {
    if (op === ' ') {
      if (cur) { hs.push(cur); cur = null; }
      i++;
      continue;
    }
    if (!cur) cur = { s: i, e: i, lines: [] };
    if (op === '-') { cur.e++; i++; } else cur.lines.push(text);
  }
  if (cur) hs.push(cur);
  return hs;
}

// Hunks clash if their base ranges overlap or touch (no unchanged base line between them).
// Two insertions at the same point touch, so they clash too.
function overlaps(g, h) {
  return g.s <= h.e && h.s <= g.e;
}

function applyHunks(B, start, end, hs) {
  const out = [];
  let pos = start;
  for (const h of hs) {
    for (; pos < h.s; pos++) out.push(B[pos]);
    for (const l of h.lines) out.push(l);
    pos = h.e;
  }
  for (; pos < end; pos++) out.push(B[pos]);
  return out;
}

function sameLines(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// diff3: changes from one side are taken, identical changes once, clashing changes become a conflict hunk.
// If either side's diff exceeds MAX_D, the whole file becomes one conflict (ours vs theirs).
export function merge3(base, ours, theirs) {
  if (ours === theirs) return { text: ours, conflicts: 0 };
  if (base === ours) return { text: theirs, conflicts: 0 };
  if (base === theirs) return { text: ours, conflicts: 0 };
  const B = base.split('\n');
  const oOps = diffOps(B, ours.split('\n'), MAX_D);
  const tOps = oOps && diffOps(B, theirs.split('\n'), MAX_D);
  if (!tOps) return { text: `<<<<<<< Kiln\n${ours}\n=======\n${theirs}\n>>>>>>> GitHub`, conflicts: 1 };
  const all = [
    ...hunksOf(oOps).map((h) => ({ ...h, side: 'o' })),
    ...hunksOf(tOps).map((h) => ({ ...h, side: 't' })),
  ].sort((p, q) => p.s - q.s || p.e - q.e);

  const clusters = [];
  for (const h of all) {
    const c = clusters[clusters.length - 1];
    if (c && c.hunks.some((g) => overlaps(g, h))) {
      c.hunks.push(h);
      c.end = Math.max(c.end, h.e);
    } else {
      clusters.push({ start: h.s, end: h.e, hunks: [h] });
    }
  }

  const out = [];
  let pos = 0, conflicts = 0;
  for (const c of clusters) {
    if (c.start < pos) throw new Error('merge3: overlapping clusters');
    for (; pos < c.start; pos++) out.push(B[pos]);
    const oh = c.hunks.filter((h) => h.side === 'o');
    const th = c.hunks.filter((h) => h.side === 't');
    if (th.length === 0) {
      for (const l of applyHunks(B, c.start, c.end, oh)) out.push(l);
    } else if (oh.length === 0) {
      for (const l of applyHunks(B, c.start, c.end, th)) out.push(l);
    } else {
      const ourLines = applyHunks(B, c.start, c.end, oh);
      const theirLines = applyHunks(B, c.start, c.end, th);
      if (sameLines(ourLines, theirLines)) {
        for (const l of ourLines) out.push(l);
      } else {
        conflicts++;
        // loops, not spread: a spread of 100k+ lines overflows the call stack
        out.push('<<<<<<< Kiln');
        for (const l of ourLines) out.push(l);
        out.push('=======');
        for (const l of theirLines) out.push(l);
        out.push('>>>>>>> GitHub');
      }
    }
    pos = c.end;
  }
  for (; pos < B.length; pos++) out.push(B[pos]);
  return { text: out.join('\n'), conflicts };
}

// Files that changed against the base blob shas. shaOf(text) gives the git blob sha of a text.
export function changes(baseShas, files, shaOf) {
  const out = [];
  for (const [path, text] of files) {
    if (!baseShas.has(path)) out.push({ path, status: 'added' });
    else if (shaOf(text) !== baseShas.get(path)) out.push({ path, status: 'modified' });
  }
  for (const path of baseShas.keys()) if (!files.has(path)) out.push({ path, status: 'deleted' });
  return out.sort((p, q) => (p.path < q.path ? -1 : p.path > q.path ? 1 : 0));
}
