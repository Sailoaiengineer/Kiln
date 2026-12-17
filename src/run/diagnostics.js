// Pure helpers for run diagnostics (no DOM, no Monaco import). MarkerSeverity is passed in by the caller.
const SEVERITY = { error: 'Error', warning: 'Warning', info: 'Info', hint: 'Hint' };

// Monaco markers for one file. A diagnostic has no end position, so the marker covers one character at column.
export function toMonacoMarkers(diags, path, MarkerSeverity) {
  return diags
    .filter((d) => d.file === path)
    .map((d) => {
      const line = Math.max(1, d.line | 0);
      const column = Math.max(1, d.column | 0);
      return {
        severity: MarkerSeverity[SEVERITY[d.severity] ?? 'Error'],
        message: d.message,
        source: 'run',
        startLineNumber: line,
        startColumn: column,
        endLineNumber: line,
        endColumn: column + 1,
      };
    });
}

// Map<file, diagnostic[]> in first-seen order.
export function groupByFile(diags) {
  const groups = new Map();
  for (const d of diags) {
    if (!groups.has(d.file)) groups.set(d.file, []);
    groups.get(d.file).push(d);
  }
  return groups;
}
