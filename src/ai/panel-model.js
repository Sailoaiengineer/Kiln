// Pure helpers for the shared AI panel: chat history, context budget, line diffs, busy state, labels. No DOM, no Yjs.

export const CONTEXT_MAX_FILES = 5;
export const CONTEXT_MAX_CHARS = 60000;
export const HISTORY_LIMIT = 20;
// A busy marker older than this is treated as abandoned (the asker closed the tab mid-answer).
export const BUSY_STALE_MS = 150000;
export const STATUS_LABEL = { pending: 'Pending', applied: 'Applied', rejected: 'Rejected', failed: 'Failed' };

const PREVIEW_CONTEXT = 2; // unchanged lines kept around each change in the preview
const LCS_CELLS = 2_000_000; // above this, the diff falls back to delete-all, insert-all (shortcut: no LCS for huge edits, upgrade with a linear diff)

export function newId(prefix = 'm') {
  const rand = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${Date.now().toString(36)}${rand}`;
}

export function initials(name) {
  return String(name ?? '?').split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';
}

export function fileName(path) {
  return String(path ?? '').split('/').pop();
}

// Chat history for the model: the last HISTORY_LIMIT messages. Teammates' lines are prefixed with their name,
// AI lines go through strip (stripEdits). Empty turns are dropped and consecutive turns of one role are merged,
// because providers reject empty text and some reject a conversation that opens with the assistant.
export function toHistory(messages, { limit = HISTORY_LIMIT, nameOf = () => 'Someone', strip = (t) => t } = {}) {
  const out = [];
  for (const m of (messages ?? []).slice(-limit)) {
    if (!m || typeof m.text !== 'string') continue;
    const role = m.kind === 'ai' ? 'assistant' : 'user';
    const content = role === 'user' ? `${nameOf(m.who)}: ${m.text}` : strip(m.text);
    if (!content.trim()) continue;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += `\n\n${content}`;
    else out.push({ role, content });
  }
  while (out[0]?.role === 'assistant') out.shift();
  return out;
}

// Fits files into the character budget in order. The last file that does not fit is cut; later ones are dropped.
export function fitToBudget(files, maxChars = CONTEXT_MAX_CHARS) {
  let left = maxChars;
  const out = [];
  for (const f of files ?? []) {
    if (left <= 0) break;
    const text = String(f.text ?? '');
    const keep = text.length <= left ? text : text.slice(0, left);
    out.push({ path: f.path, text: keep, truncated: keep.length < text.length });
    left -= keep.length;
  }
  return { files: out, chars: maxChars - left };
}

// May one more file of `size` characters join the context? state = { count, chars } of what is already in it.
export function canAttach({ count, chars }, size, { maxFiles = CONTEXT_MAX_FILES, maxChars = CONTEXT_MAX_CHARS } = {}) {
  if (count >= maxFiles) return { ok: false, reason: 'max-files' };
  if (chars + size > maxChars) return { ok: false, reason: 'over-budget' };
  return { ok: true, reason: null };
}

// A code fence longer than any backtick run in the text, so file contents cannot close it early.
function fenceFor(text) {
  const longest = (String(text).match(/`+/g) ?? []).reduce((n, run) => Math.max(n, run.length), 2);
  return '`'.repeat(longest + 1);
}

export function systemPrompt({ projectName, editInstructions = '', files = [] } = {}) {
  const name = String(projectName ?? '').replace(/[\r\n"]+/g, ' ').trim() || 'this project';
  let s = `You are Kiln AI, a coding assistant shared by a small team working on the project "${name}". `
    + 'Everyone in the project can read this thread, so answer concisely.';
  if (editInstructions) s += `\n\n${editInstructions}`;
  if (files.length) {
    s += '\n\nFiles the asker shared (paths are relative to the project root):';
    for (const f of files) {
      const fence = fenceFor(f.text);
      s += `\n\n${f.path}${f.truncated ? ' (truncated to fit the context budget)' : ''}\n${fence}\n${f.text}\n${fence}`;
    }
  }
  return s;
}

const lines = (s) => {
  const t = String(s ?? '');
  return t === '' ? [] : t.replace(/\n$/, '').split('\n');
};

// Line diff by longest common subsequence. Ops: { op: ' ' | '+' | '-', text }. Ties prefer removals first.
export function lineDiff(before, after) {
  const a = lines(before);
  const b = lines(after);
  const n = a.length;
  const m = b.length;
  if (n * m > LCS_CELLS) return [...a.map((text) => ({ op: '-', text })), ...b.map((text) => ({ op: '+', text }))];
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ op: ' ', text: a[i] }); i++; j++; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) out.push({ op: '-', text: a[i++] });
    else out.push({ op: '+', text: b[j++] });
  }
  while (i < n) out.push({ op: '-', text: a[i++] });
  while (j < m) out.push({ op: '+', text: b[j++] });
  return out;
}

// Keeps changed lines plus `context` unchanged lines around them; gaps become a '…' separator.
export function collapseDiff(ops, context = PREVIEW_CONTEXT) {
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, i) => {
    if (o.op === ' ') return;
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = true;
  });
  const out = [];
  let gap = false;
  ops.forEach((o, i) => {
    if (!keep[i]) { gap = true; return; }
    if (gap) out.push({ op: '…', text: '' });
    gap = false;
    out.push(o);
  });
  if (gap && out.length) out.push({ op: '…', text: '' });
  return out;
}

// Preview and counts for a proposal's blocks: { added, removed, lines } where lines is the collapsed diff of all blocks.
export function summarizeBlocks(blocks = [], context = PREVIEW_CONTEXT) {
  let added = 0;
  let removed = 0;
  const out = [];
  blocks.forEach((b, i) => {
    const ops = lineDiff(b?.search, b?.replace);
    for (const o of ops) {
      if (o.op === '+') added++;
      else if (o.op === '-') removed++;
    }
    if (i) out.push({ op: '…', text: '' });
    out.push(...collapseDiff(ops, context));
  });
  return { added, removed, lines: out };
}

export function relTime(ts, now = Date.now()) {
  const t = Number(ts);
  if (!Number.isFinite(t) || t <= 0) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return d < 7 ? `${d}d ago` : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

// The shared busy marker from the project doc ({ busyBy, since }). Stale markers do not count as busy.
export function busyOf({ busyBy = null, since } = {}, { meId, now = Date.now(), staleMs = BUSY_STALE_MS } = {}) {
  if (!busyBy) return { by: null, mine: false, other: false, expiresIn: 0 };
  const fresh = Number.isFinite(since) && now - since < staleMs;
  return {
    by: busyBy,
    mine: busyBy === meId,
    other: busyBy !== meId && fresh,
    expiresIn: fresh ? staleMs - (now - since) : 0,
  };
}

// The spend meter for a source. Null when there is no source.
export function meterView(s) {
  if (!s) return null;
  const used = Number(s.usedUsd) || 0;
  const cap = Number(s.capUsd) || 0;
  const pct = cap ? Math.min(100, Math.round((used / cap) * 100)) : 0;
  return {
    label: cap ? 'Your share this month' : 'Spend on your key this month',
    value: `$${used.toFixed(2)}${cap ? ` / $${cap}` : ''}`,
    showBar: cap > 0,
    pct,
    warn: pct >= 80,
    capped: cap > 0 && used >= cap,
  };
}

// Why the composer cannot send (not the busy state, which is shown separately). '' when it can.
export function blockedReason({ canEdit, source, capped }) {
  if (!canEdit) return 'Viewers can read the thread but cannot prompt.';
  if (!source) return 'Connect a key or accept a grant to prompt.';
  if (capped) return 'This grant hit its monthly cap.';
  return '';
}

// Proposals grouped as msgId -> (path -> [proposal]). Order inside each list is the order given.
export function proposalsByMsg(list = []) {
  const byMsg = new Map();
  for (const p of list) {
    if (!p || typeof p.msgId !== 'string') continue;
    if (!byMsg.has(p.msgId)) byMsg.set(p.msgId, new Map());
    const byPath = byMsg.get(p.msgId);
    if (!byPath.has(p.path)) byPath.set(p.path, []);
    byPath.get(p.path).push(p);
  }
  return byMsg;
}

// True when a scroll container is at (or within `slack` px of) its bottom.
export function nearBottom({ scrollTop, scrollHeight, clientHeight }, slack = 64) {
  return scrollHeight - scrollTop - clientHeight <= slack;
}
