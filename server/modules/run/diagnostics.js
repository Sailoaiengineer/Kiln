// Turns toolchain output into diagnostics. Paths come back project-relative: the workdir prefix is removed
// and frames outside the project (stdlib, node internals, system libraries) are dropped.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

const MAX = 100;
const diag = (file, line, column, severity, message) => ({ file, line, column, severity, message });
const severityOf = (word) => (word === 'warning' || word === 'Warning' || word === 'Notice' || word === 'Deprecated' ? 'warning' : 'error');

// Returns rel(raw) -> project-relative path, or null when the path is outside the project.
function projectPaths(workdir) {
  const roots = new Set();
  if (workdir) {
    roots.add(resolve(workdir));
    try { roots.add(realpathSync(workdir)); } catch { /* workdir already removed: keep the plain path */ }
  }
  return (raw) => {
    let f = String(raw).trim().replace(/^file:\/\//, '');
    for (const r of roots) {
      if (f.startsWith(`${r}/`)) { f = f.slice(r.length + 1); break; }
    }
    if (!f || f.startsWith('/') || f.startsWith('-') || f.startsWith('<') || f.startsWith('node:')) return null;
    f = f.replace(/^(\.\/)+/, '');
    return f.split('/').includes('..') ? null : f;
  };
}

// gcc and g++: file:line:col: error|warning: msg (column optional)
function gcc(lines, rel) {
  const re = /^(.+?):(\d+):(?:(\d+):)? (fatal error|error|warning): (.+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[1]);
    return file ? [diag(file, +m[2], m[3] ? +m[3] : 1, severityOf(m[4]), m[5])] : [];
  });
}

// rustc: `error[E0308]: msg` followed by ` --> file:line:col` (before the next header)
function rustc(lines, rel) {
  const head = /^(error|warning)(?:\[\w+\])?: (.+)$/;
  const arrow = /^\s*--> (.+):(\d+):(\d+)$/;
  return lines.flatMap((l, i) => {
    const h = head.exec(l);
    if (!h) return [];
    for (let j = i + 1; j < lines.length && !head.test(lines[j]); j++) {
      const a = arrow.exec(lines[j]);
      if (!a) continue;
      const file = rel(a[1]);
      return file ? [diag(file, +a[2], +a[3], severityOf(h[1]), h[2])] : [];
    }
    return [];
  });
}

// go build: ./main.go:3:2: msg. Runtime panic: the first project frame after `panic: msg`.
function go(lines, rel) {
  const compile = /^(?:\.\/)?(.+?\.go):(\d+):(\d+): (.+)$/;
  const out = lines.flatMap((l) => {
    const m = compile.exec(l);
    const file = m && rel(m[1]);
    return file ? [diag(file, +m[2], +m[3], 'error', m[4])] : [];
  });
  const p = lines.findIndex((l) => l.startsWith('panic: '));
  if (p < 0) return out;
  const frame = /^\s+(\S+\.go):(\d+)/;
  for (let j = p + 1; j < lines.length; j++) {
    const f = frame.exec(lines[j]);
    const file = f && rel(f[1]);
    if (file) { out.push(diag(file, +f[2], 1, 'error', lines[p].slice('panic: '.length))); break; }
  }
  return out;
}

// javac: Main.java:3: error: msg, then the source line and a caret that gives the column
function javac(lines, rel) {
  const head = /^(.+?\.java):(\d+): (error|warning): (.+)$/;
  return lines.flatMap((l, i) => {
    const m = head.exec(l);
    const file = m && rel(m[1]);
    if (!file) return [];
    const caret = lines[i + 2] ?? '';
    const column = /^\s*\^\s*$/.test(caret) ? caret.indexOf('^') + 1 : 1;
    return [diag(file, +m[2], column, severityOf(m[3]), m[4])];
  });
}

// Python: the innermost project frame of the last traceback, and the exception line after it.
// A SyntaxError has no Traceback header, so the scan starts at the top of the output.
function python(lines, rel) {
  const from = lines.findLastIndex((l) => l.startsWith('Traceback (most recent call last)'));
  const frame = /^ {2}File "(.+)", line (\d+)/;
  const exc = /^([A-Za-z_][\w.]*(?:: .*)?)$/;
  let where = null;
  for (let i = from + 1; i < lines.length; i++) {
    const f = frame.exec(lines[i]);
    if (f) {
      const file = rel(f[1]);
      if (file) where = { file, line: +f[2] };
      continue;
    }
    if (exc.test(lines[i])) return where ? [diag(where.file, where.line, 1, 'error', lines[i])] : [];
  }
  return [];
}

// Node (JavaScript, TypeScript): `/abs/file.js:3` header with a caret (throw site or SyntaxError),
// or the first project frame `at f (/abs/file.js:3:11)`. The message is the error line.
function node(lines, rel) {
  const header = /^((?:file:\/\/)?\/\S*):(\d+)$/;
  const frame = /^\s+at (?:.*? \()?(.+?):(\d+):(\d+)\)?$/;
  for (let i = 0; i < lines.length; i++) {
    const h = header.exec(lines[i]);
    const f = h ? null : frame.exec(lines[i]);
    const file = h ? rel(h[1]) : f && rel(f[1]);
    if (!file) continue;
    const caret = lines.slice(i + 1, i + 4).find((x) => /^\s*\^+\s*$/.test(x));
    const column = f ? +f[3] : caret ? caret.indexOf('^') + 1 : 1;
    const message = lines.find((x) => /^\w*(?:Error|Exception)(?: \[[^\]]+\])?: /.test(x))
      ?? lines.find((x) => /^[A-Za-z_$][\w$]*: .+$/.test(x)) ?? 'Error';
    return [diag(file, +(h ?? f)[2], column, 'error', message)];
  }
  return [];
}

// Ruby: /abs/file.rb:2:in `f': msg (RuntimeError), or file.rb:3: syntax error. Backtrace lines are skipped.
function ruby(lines, rel) {
  const re = /^(?![\t ]|from )(.+?):(\d+)(?::in [^:]+)?: (.+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[1]);
    if (!file) return [];
    const warning = m[3].startsWith('warning: ');
    return [diag(file, +m[2], 1, warning ? 'warning' : 'error', warning ? m[3].slice(9) : m[3])];
  });
}

// PHP (log and display copies are both matched; parseDiagnostics dedupes): `... in /abs/file.php on line 3`
function php(lines, rel) {
  const re = /^(?:PHP )?(Parse error|Fatal error|Warning|Notice|Deprecated): (.+?) in (.+?)(?::| on line )(\d+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[3]);
    return file ? [diag(file, +m[4], 1, severityOf(m[1].split(' ')[0]), m[2].trim())] : [];
  });
}

// Bash: file.sh: line 2: msg. Context lines that start with a backtick are not diagnostics.
function bash(lines, rel) {
  const re = /^(\S+?): line (\d+): (.+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    if (!m || m[3].startsWith('`') || !/\.(sh|bash)$/.test(m[1])) return [];
    const file = rel(m[1]);
    return file ? [diag(file, +m[2], 1, 'error', m[3])] : [];
  });
}

const PARSERS = new Map([
  ['python', python], ['javascript', node], ['typescript', node], ['rust', rustc], ['c', gcc], ['cpp', gcc],
  ['go', go], ['java', javac], ['ruby', ruby], ['php', php], ['bash', bash],
]);

// Diagnostics for one language's output, deduplicated and capped at MAX. Unknown languages give [].
export function parseDiagnostics(languageId, output, workdir) {
  const parse = PARSERS.get(languageId);
  if (!parse || !output) return [];
  const found = parse(String(output).split(/\r?\n/), projectPaths(workdir));
  const seen = new Set();
  return found
    .filter((d) => {
      const key = `${d.file}:${d.line}:${d.column}:${d.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX);
}
