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
    roots.add(workdir.replace(/\\/g, '/'));
    roots.add(resolve(workdir).replace(/\\/g, '/'));
    try { roots.add(realpathSync(workdir)); } catch { /* workdir already removed: keep the plain path */ }
  }
  return (raw) => {
    let f = String(raw).trim().replace(/^file:\/\//, '').replace(/\\/g, '/').replace(/^\/(?=[A-Za-z]:\/)/, '');
    if (String(raw).trim().startsWith('file://')) {
      try { f = decodeURIComponent(f); } catch { return null; }
    }
    if (f.startsWith('async node:')) return null;
    for (const r of roots) {
      if (f.startsWith(`${r}/`)) { f = f.slice(r.length + 1); break; }
    }
    if (!f || /^[A-Za-z]:\//.test(f) || f.startsWith('/') || f.startsWith('-') || f.startsWith('<') || f.startsWith('node:')) return null;
    f = f.replace(/^(\.\/)+/, '');
    return f.split('/').includes('..') ? null : f;
  };
}

// The first line after i that matches re, before the next line that matches stop (the next diagnostic's header).
function nextMatch(lines, i, stop, re) {
  for (let j = i + 1; j < lines.length && !stop.test(lines[j]); j++) {
    const m = re.exec(lines[j]);
    if (m) return { j, m };
  }
  return null;
}

// gcc and g++: file:line:col: error|warning: msg (column optional). Swift, Kotlin, Zig and Dart print this shape too;
// Dart uses a capital severity, which the pattern accepts.
function gcc(lines, rel) {
  const re = /^(.+?):(\d+):(?:(\d+):)? (fatal error|[Ee]rror|[Ww]arning): (.+)$/;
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
    if (where && exc.test(lines[i])) return [diag(where.file, where.line, 1, 'error', lines[i])];
  }
  return [];
}

// Node (JavaScript, TypeScript): `/abs/file.js:3` header with a caret (throw site or SyntaxError),
// or the first project frame `at f (/abs/file.js:3:11)`. The message is the error line.
function node(lines, rel) {
  const header = /^((?:file:\/\/\/|\/|[A-Za-z]:[\\/]).*):(\d+)$/;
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
  const re = /^(?:PHP )?(Parse error|Fatal error|Warning|Notice|Deprecated): (.+) in (.+?)(?::| on line )(\d+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[3]);
    return file ? [diag(file, +m[4], 1, severityOf(m[1].split(' ')[0]), m[2].trim())] : [];
  });
}

// Bash: file.sh: line 2: msg. Context lines that start with a backtick are not diagnostics.
function bash(lines, rel) {
  const re = /^(.+?): line (\d+): (.+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    if (!m || m[3].startsWith('`') || !/\.(sh|bash)$/.test(m[1])) return [];
    const file = rel(m[1]);
    return file ? [diag(file, +m[2], 1, 'error', m[3])] : [];
  });
}

// C# and F# through dotnet build: file.cs(3,5): error CS1002: msg [project]. F# puts a hint after U+001D; keep the message.
function msbuild(lines, rel) {
  const re = /^(.+?)\((\d+),(\d+)\): (error|warning) \w+: (.+?)(?: \[[^\]]*\])?$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[1]);
    return file ? [diag(file, +m[2], +m[3], severityOf(m[4]), m[5].split('\u001d')[0])] : [];
  });
}

// Lua (syntax and runtime): `lua: file.lua:2: msg`. The traceback lines are skipped.
function lua(lines, rel) {
  const re = /^lua: (.+?):(\d+): (.+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[1]);
    return file ? [diag(file, +m[2], 1, 'error', m[3])] : [];
  });
}

// Perl: `msg at file.pl line N.` or `..., near "x"`. shortcut: perl does not mark warnings, so they show as errors; upgrade by
// reading the warning category text.
function perl(lines, rel) {
  const re = /^(.+?) at (.+?) line (\d+)(?:[,.]|$)/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[2]);
    return file ? [diag(file, +m[3], 1, 'error', m[1])] : [];
  });
}

// R: only source() gives a position (`Error in source("f.R") : f.R:2:3: msg`). `Rscript f.R` prints none, so it gives nothing.
function r(lines, rel) {
  const re = /^Error in source\(".*"\) : (.+?):(\d+):(\d+): (.+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[1]);
    return file ? [diag(file, +m[2], +m[3], 'error', m[4])] : [];
  });
}

// GHC: `Main.hs:3:9: error: [GHC-88464]`, then the message on the next indented line (or on the same line). Bracketed codes
// and flags such as [-Wunused-matches] are dropped.
function ghc(lines, rel) {
  const head = /^(.+?\.l?hs):(\d+):(\d+): (error|warning):?(.*)$/;
  return lines.flatMap((l, i) => {
    const m = head.exec(l);
    const file = m && rel(m[1]);
    if (!file) return [];
    const text = m[5].replace(/\[[^\]]*\]/g, '').trim() || (lines[i + 1] ?? '').trim();
    return [diag(file, +m[2], +m[3], severityOf(m[4]), text)];
  });
}

// Elixir 1.17: `    error: msg` (or warning:), then `    └─ file.ex:3:5: Mod.f/0` with the location.
function elixir(lines, rel) {
  const head = /^\s+(error|warning): (.+)$/;
  const where = /^\s*└─ (.+?):(\d+)(?::(\d+))?(?:: .*)?$/;
  return lines.flatMap((l, i) => {
    const h = head.exec(l);
    const at = h && nextMatch(lines, i, head, where);
    const file = at && rel(at.m[1]);
    return file ? [diag(file, +at.m[2], at.m[3] ? +at.m[3] : 1, severityOf(h[1]), h[2])] : [];
  });
}

// Julia. A runtime error is `ERROR: LoadError: msg`, located at the first project frame (`  @ Main /abs/f.jl:2`).
// A parse error is `# Error @ /abs/f.jl:2:12` with the message on a box-drawing line below it.
function julia(lines, rel) {
  const parse = lines.findIndex((l) => l.startsWith('# Error @ '));
  if (parse >= 0) {
    const at = /^# Error @ (\/\S+\.jl):(\d+):(\d+)$/.exec(lines[parse]);
    const text = lines.slice(parse + 1).find((l) => /^[\u2500-\u257f]/.test(l));
    const file = at && rel(at[1]);
    return file && text ? [diag(file, +at[2], +at[3], 'error', text.replace(/^[\s\u2500-\u257f]+/, ''))] : [];
  }
  const err = lines.find((l) => l.startsWith('ERROR: '));
  const frame = lines.map((l) => /^\s+@ .*?(\/\S+\.jl):(\d+)$/.exec(l)).find(Boolean);
  const file = frame && rel(frame[1]);
  return err && file ? [diag(file, +frame[2], 1, 'error', err.slice('ERROR: '.length).replace(/^LoadError: /, ''))] : [];
}

// Groovy compile errors: `f.groovy: 3: msg @ line 3, column 1.`. The `@ line` part is on the next line when the message is long.
function groovy(lines, rel) {
  const head = /^(.+?\.groovy): (\d+): (.+?)(?: @ line (\d+), column (\d+)\.)?$/;
  const tail = /^\s*@ line (\d+), column (\d+)\.$/;
  return lines.flatMap((l, i) => {
    const m = head.exec(l);
    const file = m && rel(m[1]);
    if (!file) return [];
    const at = m[4] ? m.slice(4) : tail.exec(lines[i + 1] ?? '')?.slice(1);
    return [diag(file, +m[2], +(at?.[1] ?? 1), 'error', m[3])];
  });
}

// OCaml: `File "f.ml", line 3, characters 4-9:`, the source lines, then `Error: msg` or `Warning 26 [flag]: msg`.
// The message can wrap onto indented lines, which are joined. The column is the first character, 1-based.
function ocaml(lines, rel) {
  const head = /^File "(.+?)", line (\d+)(?:, characters (\d+)-\d+)?:$/;
  const msg = /^(Error|Warning[^:]*): (.+)$/;
  return lines.flatMap((l, i) => {
    const h = head.exec(l);
    const file = h && rel(h[1]);
    const got = file && nextMatch(lines, i, head, msg);
    if (!got) return [];
    const text = [got.m[2]];
    for (let k = got.j + 1; k < lines.length && /^\s+\S/.test(lines[k]) && !head.test(lines[k]); k++) text.push(lines[k].trim());
    return [diag(file, +h[2], h[3] ? +h[3] + 1 : 1, severityOf(got.m[1].split(' ')[0]), text.join(' '))];
  });
}

// Erlang: `file.erl:4:12: msg` (errors have no severity word) or `file.erl:4:5: Warning: msg`.
function erlang(lines, rel) {
  const re = /^(.+?\.erl):(\d+):(\d+): (Warning: )?(.+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[1]);
    return file ? [diag(file, +m[2], +m[3], m[4] ? 'warning' : 'error', m[5])] : [];
  });
}

// Nim: `file.nim(2, 6) Error: msg`, 1-based column. Hints are not diagnostics here.
function nim(lines, rel) {
  const re = /^(.+?)\((\d+), (\d+)\) (Error|Warning): (.+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[1]);
    return file ? [diag(file, +m[2], +m[3], severityOf(m[4]), m[5])] : [];
  });
}

// Crystal: `In file.cr:1:6`, the snippet, then `Error: msg`. Runtime errors are not parsed.
function crystal(lines, rel) {
  const head = /^In (.+?\.cr):(\d+):(\d+)$/;
  return lines.flatMap((l, i) => {
    const h = head.exec(l);
    const file = h && rel(h[1]);
    const got = file && nextMatch(lines, i, head, /^(Error|Warning): (.+)$/);
    return got ? [diag(file, +h[2], +h[3], severityOf(got.m[1]), got.m[2])] : [];
  });
}

// gfortran: `f.f90:5:24:`, the source and marker lines, then `Error: msg` or `Warning: msg`.
function fortran(lines, rel) {
  const head = /^(.+?):(\d+):(\d+):$/;
  return lines.flatMap((l, i) => {
    const h = head.exec(l);
    const file = h && rel(h[1]);
    const got = file && nextMatch(lines, i, head, /^(Error|Warning): (.+)$/);
    return got ? [diag(file, +h[2], +h[3], severityOf(got.m[1]), got.m[2])] : [];
  });
}

// PowerShell (NormalView): `At /abs/f.ps1:2 char:5`, the source with + and ~ lines, then the message. A runtime error has its
// message above the `At` line, so that line is the fallback.
function powershell(lines, rel) {
  const head = /^At (.+?):(\d+) char:(\d+)$/;
  return lines.flatMap((l, i) => {
    const h = head.exec(l);
    const file = h && rel(h[1]);
    if (!file) return [];
    let text = '';
    for (let j = i + 1; j < lines.length && !head.test(lines[j]) && !text; j++) {
      if (lines[j].trim() && !lines[j].startsWith('+')) text = lines[j].trim();
    }
    return [diag(file, +h[2], +h[3], 'error', text || lines[i - 1]?.trim() || 'Error')];
  });
}

// Racket: `file.rkt:2:0: msg`. The column is 0-based here. Runtime errors have no position.
function racket(lines, rel) {
  const re = /^(.+?\.rkt):(\d+):(\d+): (.+)$/;
  return lines.flatMap((l) => {
    const m = re.exec(l);
    const file = m && rel(m[1]);
    return file ? [diag(file, +m[2], +m[3] + 1, 'error', m[4])] : [];
  });
}

// SWI-Prolog: `ERROR: [Thread main] f.pl:1:19: Syntax error: msg`. A `Warning: f.pl:1:` header has its message on the next line.
function prolog(lines, rel) {
  const re = /^(ERROR|Warning): (?:\[Thread \w+\] )?(.+?\.pl):(\d+)(?::(\d+))?:(?: (.*))?$/;
  return lines.flatMap((l, i) => {
    const m = re.exec(l);
    const file = m && rel(m[2]);
    if (!file) return [];
    const text = m[5] || (lines[i + 1] ?? '').replace(/^Warning:\s+/, '').trim();
    return [diag(file, +m[3], m[4] ? +m[4] : 1, m[1] === 'ERROR' ? 'error' : 'warning', text)];
  });
}

// Clojure: `Syntax error compiling at (f.clj:1:1).` with the message on the next line.
function clojure(lines, rel) {
  const head = /^Syntax error (?:reading source|compiling) at \((.+?):(\d+):(\d+)\)\.$/;
  return lines.flatMap((l, i) => {
    const h = head.exec(l);
    const file = h && rel(h[1]);
    return file ? [diag(file, +h[2], +h[3], 'error', (lines[i + 1] ?? '').trim() || 'Syntax error')] : [];
  });
}

// scala-cli: `[error] ./f.scala:3:18`, then the message on the next `[error]` line.
function scala(lines, rel) {
  const head = /^\[error\] (.+?\.scala):(\d+):(\d+)$/;
  return lines.flatMap((l, i) => {
    const h = head.exec(l);
    const file = h && rel(h[1]);
    const text = /^\[error\] (.*)$/.exec(lines[i + 1] ?? '')?.[1];
    return file ? [diag(file, +h[2], +h[3], 'error', text || 'Error')] : [];
  });
}

// Some tools colour their output even when piped (scala-cli, crystal, PowerShell): drop the SGR codes before parsing.
const plain = (parse) => (lines, rel) => parse(lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, '')), rel);

const PARSERS = new Map([
  ['python', python], ['javascript', node], ['typescript', node], ['rust', rustc], ['c', gcc], ['cpp', gcc],
  ['go', go], ['java', javac], ['ruby', ruby], ['php', php], ['bash', bash],
  ['csharp', msbuild], ['fsharp', msbuild], ['kotlin', gcc], ['swift', gcc], ['dart', gcc], ['zig', gcc], ['erlang', erlang],
  ['lua', lua], ['perl', perl], ['r', r], ['haskell', ghc], ['elixir', elixir], ['julia', julia], ['groovy', groovy],
  ['ocaml', ocaml], ['nim', nim], ['crystal', plain(crystal)], ['fortran', fortran], ['powershell', plain(powershell)],
  ['racket', racket], ['prolog', prolog], ['clojure', clojure], ['scala', plain(scala)],
]);

// The parsers' regexes backtrack: time grows with the square of the line length, and they run on the server's event loop.
const MAX_LINE = 2000;

// Diagnostics for one language's output, deduplicated and capped at MAX. Unknown languages give [].
export function parseDiagnostics(languageId, output, workdir) {
  const parse = PARSERS.get(languageId);
  if (!parse || !output) return [];
  const found = parse(String(output).split(/\r?\n/).map((l) => l.slice(0, MAX_LINE)), projectPaths(workdir));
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
