// Pure parse/apply for AI file edits. No DOM, no Yjs: edits-yjs.js stores proposals in the project doc.
// Edit format (see EDIT_INSTRUCTIONS): a fenced block with info string `edit path=<path>` holding
// one or more `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE` blocks.

const F = '```';
const SEARCH_MARK = '<<<<<<< SEARCH';
const SPLIT_MARK = '=======';
const REPLACE_MARK = '>>>>>>> REPLACE';
const MAX_PATH = 256; // matches the sync server's path limit

// System-prompt text that teaches the model the edit format.
export const EDIT_INSTRUCTIONS = [
  'You can change the project files. To change a file, reply with one fenced block per edit, in exactly this format:',
  '',
  `${F}edit path=src/main.py`,
  '<<<<<<< SEARCH',
  'existing lines, copied exactly, including indentation',
  '=======',
  'the new lines',
  '>>>>>>> REPLACE',
  F,
  '',
  'Rules:',
  '- path is relative to the project root, uses / as the separator, and never starts with / or contains ..',
  '- SEARCH must match the current file exactly once. Copy its lines character for character from the file you were shown, including indentation and punctuation. Include enough surrounding lines to make it unique.',
  '- Several blocks may go in one fence, and several fences may name the same file. Blocks are applied in order, each to the result of the one before.',
  '- To create a file, use a path that does not exist yet and leave SEARCH empty: the SEARCH marker line is directly followed by the ======= line.',
  '- To delete lines, leave the REPLACE part empty: the ======= line is directly followed by the REPLACE marker line.',
  `- If the file contains three backticks, open the fence with four or more backticks (or tildes) so it does not end early.`,
  '- Only edit files you have been shown. If you need a file you have not seen, ask for it instead of guessing its contents.',
  '- Put explanations outside the fences. Use the markers only inside an edit fence.',
].join('\n');

// Returns null when `path` is a usable project-relative path, otherwise a short reason.
export function editPathError(path) {
  if (typeof path !== 'string' || path.trim() === '') return 'empty path';
  if (path.length > MAX_PATH) return `path is longer than ${MAX_PATH} characters`;
  if (path.includes('\0')) return 'path contains NUL';
  if (path.includes('\\')) return 'path contains a backslash';
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return 'path must be relative';
  const parts = path.split('/');
  if (parts.some((p) => p === '')) return 'path has an empty segment';
  if (parts.some((p) => p === '.' || p === '..')) return 'path has a . or .. segment';
  if (parts.some((p) => p.toLowerCase() === '.git')) return 'path is inside .git';
  return null;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const EDIT_INFO = /^edit\b(.*)$/;

function closesFence(line, ch, len) {
  const m = FENCE_CLOSE.exec(line);
  return !!m && m[1][0] === ch && m[1].length >= len;
}

// Reads path=... from the info string rest. Strips one pair of matching quotes.
function pathOf(rest) {
  const m = /(?:^|\s)path\s*=\s*(.*)$/.exec(rest);
  if (!m) return null;
  const v = m[1].trim();
  const q = /^(["'])(.*)\1$/.exec(v);
  return (q ? q[2] : v).trim();
}

// Splits text into segments: { type:'text', line, fenced } and { type:'edit', path, lines, closed }.
// Any fence is tracked so an edit marker inside a normal code block is not parsed. An unclosed fence runs to the end.
function scan(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const segs = [];
  let i = 0;
  while (i < lines.length) {
    const open = FENCE_OPEN.exec(lines[i]);
    if (!open) { segs.push({ type: 'text', line: lines[i], fenced: false }); i++; continue; }
    const ch = open[1][0];
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) if (closesFence(lines[j], ch, open[1].length)) { end = j; break; }
    const stop = end < 0 ? lines.length : end + 1; // first line after the fence
    const edit = EDIT_INFO.exec(open[2].trim());
    if (edit) {
      segs.push({ type: 'edit', path: pathOf(edit[1]), lines: lines.slice(i + 1, end < 0 ? lines.length : end), closed: end >= 0 });
    } else {
      for (let j = i; j < stop; j++) segs.push({ type: 'text', line: lines[j], fenced: true });
    }
    i = stop;
  }
  return segs;
}

// Blocks inside one edit fence. A malformed block is dropped and described in `errors`; its neighbours are kept.
function parseBlocks(lines) {
  const blocks = [];
  const errors = [];
  let cur = null; // { no, search: [], replace: [], phase: 'search' | 'replace' }
  let no = 0;
  const drop = (why) => { errors.push(`block ${cur.no}: ${why}`); cur = null; };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (cur && cur.phase === 'search') {
      if (line === SPLIT_MARK) { cur.phase = 'replace'; continue; }
      if (line === SEARCH_MARK || line === REPLACE_MARK) drop(`missing ${SPLIT_MARK} before ${line}`);
      else { cur.search.push(raw); continue; }
    } else if (cur) {
      if (line === REPLACE_MARK) {
        blocks.push({ search: cur.search.join('\n'), replace: cur.replace.join('\n') });
        cur = null;
        continue;
      }
      if (line === SEARCH_MARK || line === SPLIT_MARK) drop(`missing ${REPLACE_MARK}`);
      else { cur.replace.push(raw); continue; }
    }
    if (line === SEARCH_MARK) cur = { no: ++no, search: [], replace: [], phase: 'search' };
    else if (line === SPLIT_MARK || line === REPLACE_MARK) errors.push(`stray ${line} outside a block`);
  }
  if (cur) drop(`missing ${REPLACE_MARK} before the end of the fence`);
  return { blocks, errors };
}

// Parses a model reply. Returns { edits, errors }:
//   edits:  [{ path, blocks: [{ search, replace }] }], one entry per path, in order of first appearance.
//           search/replace use \n line endings; an empty search is a create, an empty replace a deletion.
//   errors: [{ path, message }]; path is null when no path could be read. Each error means something was ignored.
// Fences with 3+ backticks or tildes are accepted; a fence with no closing line is ignored as a whole.
export function parseEdits(text) {
  const edits = [];
  const errors = [];
  if (typeof text !== 'string') return { edits, errors };
  const byPath = new Map();
  for (const seg of scan(text)) {
    if (seg.type === 'text') {
      if (!seg.fenced && seg.line.trimEnd() === SEARCH_MARK) errors.push({ path: null, message: 'edit block outside an edit fence was ignored' });
      continue;
    }
    if (seg.path == null) { errors.push({ path: null, message: 'edit fence has no path=' }); continue; }
    const bad = editPathError(seg.path);
    if (bad) { errors.push({ path: seg.path, message: `invalid path: ${bad}` }); continue; }
    if (!seg.closed) { errors.push({ path: seg.path, message: 'edit fence is not closed; all its blocks were ignored' }); continue; }
    const parsed = parseBlocks(seg.lines);
    for (const message of parsed.errors) errors.push({ path: seg.path, message });
    if (!parsed.blocks.length) {
      if (!parsed.errors.length) errors.push({ path: seg.path, message: 'edit fence has no blocks' });
      continue;
    }
    let edit = byPath.get(seg.path);
    if (!edit) { edit = { path: seg.path, blocks: [] }; byPath.set(seg.path, edit); edits.push(edit); }
    edit.blocks.push(...parsed.blocks);
  }
  return { edits, errors };
}

// Line ending used for matching: CRLF when at least half the line breaks are CRLF, else LF.
function eolOf(text) {
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/\n/g) || []).length;
  return crlf > 0 && crlf * 2 >= lf ? '\r\n' : '\n';
}
const toEol = (s, eol) => {
  const lf = s.replace(/\r\n/g, '\n');
  return eol === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf;
};

// Counts occurrences, overlapping ones included, so "aa" in "aaa" is 2.
function countOf(hay, needle) {
  let n = 0;
  for (let k = hay.indexOf(needle); k >= 0; k = hay.indexOf(needle, k + 1)) n++;
  return n;
}

// Applies blocks in order to one file's text. Returns { ok: true, text } or { ok: false, reason, blockIndex }.
// Each SEARCH must occur exactly once in the text as left by the previous block. Empty SEARCH only works on empty text
// (a new file). Block text is converted to the file's line endings before matching, so CRLF files stay CRLF.
// A deletion (empty REPLACE) that covers whole lines also removes its line break.
export function applyBlocks(text, blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) return { ok: false, reason: 'no blocks', blockIndex: -1 };
  let out = text ?? ''; // null or undefined is a missing file, i.e. empty text
  const eol = eolOf(out);
  for (let i = 0; i < blocks.length; i++) {
    const fail = (reason) => ({ ok: false, reason, blockIndex: i });
    const b = blocks[i];
    if (!b || typeof b.search !== 'string' || typeof b.replace !== 'string') return fail('malformed block');
    const search = toEol(b.search, eol);
    const replace = toEol(b.replace, eol);
    if (search === '') {
      if (out !== '') return fail('empty SEARCH is only allowed for a new file');
      out = replace;
      continue;
    }
    const n = countOf(out, search);
    if (n === 0) return fail('SEARCH not found');
    if (n > 1) return fail(`SEARCH matches ${n} places`);
    const at = out.indexOf(search);
    let end = at + search.length;
    if (replace === '' && (at === 0 || out[at - 1] === '\n') && out.startsWith(eol, end)) end += eol.length;
    out = out.slice(0, at) + replace + out.slice(end);
  }
  return { ok: true, text: out };
}

// Message text for chat history: each edit fence becomes `[edit: path]`. Unclosed fences are replaced too.
export function stripEdits(text) {
  if (typeof text !== 'string') return '';
  return scan(text).map((seg) => {
    if (seg.type === 'text') return seg.line;
    return seg.path == null ? '[edit]' : `[edit: ${seg.path}]`;
  }).join('\n');
}

// Line counts for display: lines in all SEARCH and REPLACE parts. Not a real diff.
const lineCount = (s) => (s === '' ? 0 : s.endsWith('\n') ? s.split('\n').length - 1 : s.split('\n').length);
export function summarize(proposal) {
  let added = 0;
  let removed = 0;
  for (const b of proposal?.blocks ?? []) {
    removed += lineCount(b.search ?? '');
    added += lineCount(b.replace ?? '');
  }
  return { path: proposal?.path ?? null, added, removed };
}

// Parses an in-progress (unclosed) edit fence during live AI streaming so the editor can
// render the AI writing code line-by-line in real time. Returns null when not inside an edit fence.
export function parseStreamingEdit(text) {
  if (typeof text !== "string" || !text) return null;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let open = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!open) {
      const m = FENCE_OPEN.exec(line);
      if (!m) continue;
      const info = EDIT_INFO.exec(m[2].trim());
      if (info) {
        const path = pathOf(info[1]);
        if (path && !editPathError(path)) {
          open = { ch: m[1][0], len: m[1].length, path, start: i + 1 };
        }
      }
    } else if (closesFence(line, open.ch, open.len)) {
      open = null;
    }
  }
  if (!open) return null;
  const body = lines.slice(open.start);
  const completedBlocks = [];
  let phase = "idle";
  let search = [];
  let replace = [];
  for (const l of body) {
    if (phase === "idle") {
      if (l === SEARCH_MARK) { phase = "searching"; search = []; replace = []; }
    } else if (phase === "searching") {
      if (l === SPLIT_MARK) phase = "writing";
      else search.push(l);
    } else if (phase === "writing") {
      if (l === REPLACE_MARK) {
        completedBlocks.push({ search: search.join("\n"), replace: replace.join("\n") });
        phase = "idle";
        search = [];
        replace = [];
      } else {
        replace.push(l);
      }
    }
  }
  if (phase === "idle" && !completedBlocks.length) return null;
  return {
    path: open.path,
    phase: phase === "writing" ? "writing" : "searching",
    search: search.join("\n"),
    replace: replace.join("\n"),
    completedBlocks,
  };
}
