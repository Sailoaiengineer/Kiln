// Edits that give `text` one line ending, last first so earlier offsets stay valid: [{ at, del, ins }].
// Uniform LF or CRLF text needs none. Mixed text goes to LF by deleting each \r, so two clients doing it at once agree.
export function mixedEolFixes(text) {
  const eols = [...text.matchAll(/\r\n|\r|\n/g)];
  if (eols.every((m) => m[0] === '\n') || eols.every((m) => m[0] === '\r\n')) return [];
  return eols.filter((m) => m[0] !== '\n').map((m) => ({ at: m.index, del: 1, ins: m[0] === '\r' ? '\n' : '' })).reverse();
}
