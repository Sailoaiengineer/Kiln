// Accept and Reject for one block of a review diff, as plain text work (tested without Monaco).
// A block is { original: [start, end), modified: [start, end) }: 1-based line numbers, end not included, as Monaco's
// diff editor gives them (getDiffComputationResult().changes2, lineRangeMapping). An empty range [n, n) means "before line n".

const lines = (text) => (text ?? '').split('\n');

// The lines from[a, b) of `from` put in place of the lines [c, d) of `to`. Returns the new text of `to`.
function take(from, to, [a, b], [c, d]) {
  const src = lines(from), dst = lines(to);
  dst.splice(c - 1, d - c, ...src.slice(a - 1, b - 1));
  return dst.join('\n');
}

// Accept: the block's new lines become part of "before". Returns the new "before".
export const acceptBlock = (base, current, block) => take(current, base, block.modified, block.original);
// Reject: the block's old lines come back in the file. Returns the new text of the file.
export const rejectBlock = (base, current, block) => take(base, current, block.original, block.modified);

// Monaco's line range mappings as blocks.
export const blocksOf = (mappings) => (mappings ?? []).map((m) => ({
  original: [m.original.startLineNumber, m.original.endLineNumberExclusive],
  modified: [m.modified.startLineNumber, m.modified.endLineNumberExclusive],
}));

// "Lines 4 to 6" / "Line 4" / "After line 3" for the bar above the diff, from the file's side.
export function blockLabel(block) {
  const [s, e] = block.modified;
  if (e > s) return e - s === 1 ? `Line ${s}` : `Lines ${s} to ${e - 1}`;
  return s > 1 ? `Removed after line ${s - 1}` : 'Removed at the top';
}

export const STATUS = {
  added: { letter: 'A', title: 'New file' },
  changed: { letter: 'M', title: 'Changed' },
  deleted: { letter: 'D', title: 'Deleted' },
};

// One line under the section title: what the list compares with.
export function modeNote({ mode, at }, git) {
  if (mode === 'head') return 'Changes since the last Git commit.';
  if (mode === 'checkpoint') return `Changes since the checkpoint${at ? ` at ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}${git ? ' (kept with Git)' : ''}.`;
  return 'Files changed outside Kiln, for example by Claude Code in a terminal.';
}

// Reject All, for one listed file: base is "before" from the server (null: there was no file), asked is the file's text
// when the person was asked, now is its text at this moment (null: no file). Untitled files (never saved) are not
// touched, and neither is a file whose text changed after the question, so typing done meanwhile is never undone.
// -> 'skip' | 'none' | 'delete' | 'create' | 'set'
export function rejectAllStep(path, base, asked, now, untitled) {
  if (untitled(path) || now !== asked) return 'skip';
  if (base === null) return now === null ? 'none' : 'delete';
  if (now === null) return 'create';
  return now === base ? 'none' : 'set';
}

// Reject All: one question, then each file is put back as Reject does it, with no question per new file. The texts are
// read before the question, and each one is checked again just before it is put back. h: { live(path), getBase(path),
// confirm(text), untitled(path), del(path), create(path, text), set(path, text) }. -> files left as they are, or null when
// nothing was done (nothing to reject, or the person said no).
export async function rejectEvery(files, h) {
  const list = files.filter((f) => !h.untitled(f.path));
  if (!list.length) return null;
  const asked = new Map(list.map((f) => [f.path, h.live(f.path)]));
  if (!(await h.confirm(rejectAllQuestion(list)))) return null;
  let left = 0;
  for (const f of list) {
    const base = await h.getBase(f.path);
    const step = rejectAllStep(f.path, base, asked.get(f.path), h.live(f.path), h.untitled);
    if (step === 'skip') left++;
    else if (step === 'delete') h.del(f.path);
    else if (step === 'create') h.create(f.path, base);
    else if (step === 'set') h.set(f.path, base);
  }
  return left;
}

// The one question Reject All asks.
export function rejectAllQuestion(files) {
  const n = files.length, added = files.filter((f) => f.status === 'added').length;
  const what = n === 1 ? '1 file' : `${n} files`;
  return `Reject every change in ${what}? The old files come back.${added ? ` ${added === 1 ? '1 new file is' : `${added} new files are`} deleted from the folder.` : ''} A file that changes before you answer is left as it is.`;
}
