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
