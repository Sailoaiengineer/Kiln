// Run plans per language: the argv steps the sandbox runs in order for a project entry file.
// Commands are argv arrays, never a shell. Paths are project-relative. The sandbox runs them with
// cwd = HOME = the run workdir and TMPDIR = workdir/.tmp, and merges each plan's `env` over its base env.
import { execFile } from 'node:child_process';
import { dirname, extname } from 'node:path';

const RUN_MS = 10_000;
const COMPILE_MS = 30_000;
const SLOW_COMPILE_MS = 60_000; // cold go/rust builds: the workdir cache is empty on every run
const RUN_MB = 512;

const ext = (p) => extname(p).toLowerCase();
const step = (label, cmd, timeoutMs, memMb = null) => ({ label, cmd, timeoutMs, memMb });
const pathsOf = (files) => (!files ? [] : files instanceof Map ? [...files.keys()] : [...files]);
const isProjectPath = (p) =>
  typeof p === 'string' && p !== '' && !p.startsWith('/') && !p.startsWith('-') && !p.includes('\0') &&
  !p.split('/').some((s) => s === '' || s === '..');
// The entry first, then every project file with one of the given extensions (no duplicates). With contents and an entry that
// defines a program, other files that define one too are left out: their mains would clash at link time. A `#define main`
// (or undef) anywhere in the project, a header included, changes which mains exist, so then every file is kept as before.
const RENAMES_MAIN = /(?:#|%:|\?\?=)\s*(?:define|undef)\s+main\b/;
const sourcesFor = (entry, files, exts, contents = null, definesProgram = () => false) => {
  const exclude = contents !== null && ![...contents.values()].some((c) => RENAMES_MAIN.test(c)) && definesProgram(contents.get(entry) ?? '');
  const keep = (f) => exts.includes(ext(f)) && !(exclude && definesProgram(contents.get(f) ?? ''));
  return [...new Set([entry, ...files.filter(keep)])];
};
// Ruby: $stdout unbuffered so prompts show; $0 is set so `if __FILE__ == $0` guards still hold.
const RUBY_BOOT = '$stdout.sync = true; $0 = f = File.expand_path(ARGV.shift); load f';

// Toolchain helpers. Every image runs as uid 65534 with HOME = the workdir, so caches and build output go there.
const DOTNET_IMAGE = 'mcr.microsoft.com/dotnet/sdk:10.0';
const DOTNET_ENV = { DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1', MSBUILDDISABLENODEREUSE: '1' };
// Offline: no apphost or AOT packs, and a restore source with no packages, so NuGet never reaches the network.
const DOTNET_OFFLINE = ['-p:UseAppHost=false', '-p:PublishAot=false', '-p:NuGetAudit=false', '-p:RestoreSources=/usr/share/dotnet/packs', '-p:UseSharedCompilation=false'];
const KOTLIN_ENV = { JAVA_OPTS: '-Djansi.tmpdir=/work/.tmp' }; // kotlinc loads a native lib from java.io.tmpdir, a noexec tmpfs in docker
// SQLite via python3: statements are split at each ';' that completes one, and every statement that returns columns prints a
// header line and then one tab-separated line per row. Runs from argv, so the entry path is never shell-parsed.
const SQL_RUN = [
  'import sqlite3, sys',
  'db = sqlite3.connect(":memory:")',
  'buf = ""',
  'for ch in open(sys.argv[1]).read():',
  '    buf += ch',
  '    if ch == ";" and sqlite3.complete_statement(buf):',
  '        cur = db.execute(buf)',
  '        buf = ""',
  '        if cur.description:',
  '            print("\\t".join(d[0] for d in cur.description))',
  '            for row in cur: print("\\t".join("NULL" if v is None else str(v) for v in row))',
  'if buf.strip(): db.execute(buf)',
].join('\n');

// Program entries, for telling apart files that cannot be linked or built together. Matching is on code only: comments,
// literals (quotes kept), preprocessor lines and `#if 0` groups are blanked first. Each scan is linear on hostile input.
const blank = (s) => s.replace(/[^\n]/g, ' ');

// Same length as the source, newlines kept. Covers C/C++ comments, strings, char literals (1'000 is a digit separator),
// raw strings R"d(...)d" and Go's `raw` strings.
function stripCode(src) {
  const parts = [];
  const special = /[/"'`]/g;
  let i = 0;
  while (i < src.length) {
    special.lastIndex = i;
    const m = special.exec(src);
    if (!m) { parts.push(src.slice(i)); break; }
    parts.push(src.slice(i, m.index));
    i = m.index;
    const c = src[i];
    let end;
    if (c === '/' && src[i + 1] === '/') {
      const e = src.indexOf('\n', i);
      end = e < 0 ? src.length : e;
      parts.push(' '.repeat(end - i));
    } else if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      end = e < 0 ? src.length : e + 2;
      parts.push(blank(src.slice(i, end)));
    } else if (c === '/' || (c === "'" && /\d/.test(src[i - 1] ?? ''))) {
      end = i + 1;
      parts.push(c);
    } else {
      const raw = c === '"' && src[i - 1] === 'R' ? /^([^\s()\\]{0,16})\(/.exec(src.slice(i + 1, i + 18)) : null;
      if (c === '`' || raw) {
        const close = c === '`' ? '`' : `)${raw[1]}"`;
        const at = src.indexOf(close, c === '`' ? i + 1 : i + 1 + raw[0].length);
        end = at < 0 ? src.length : at + close.length;
        parts.push(blank(src.slice(i, end)));
      } else {
        let j = i + 1;
        while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
        j = Math.min(j, src.length);
        const closed = src[j] === c;
        end = closed ? j + 1 : j;
        parts.push(c + blank(src.slice(i + 1, j)) + (closed ? c : ''));
      }
    }
    i = end;
  }
  return parts.join('');
}

// Blanks preprocessor lines and every line not known to be active: a `#if 0` branch is off, the #else of one is on, and any
// other #if/#ifdef/#elif group is unknown, so its mains do not count. Keeps the line count. Expects stripCode output.
function liveLines(code) {
  const open = []; // one state per open #if: 'off' (#if 0 branch), 'on' (#else of #if 0), 'unknown'
  let dead = 0; // open groups not in state 'on'; a line is live when there are none
  return code.split('\n').map((line) => {
    const d = /^\s*#\s*(\w*)/.exec(line);
    const live = dead === 0;
    if (d) {
      const k = d[1];
      if (k === 'endif') { if (open.length && open.pop() !== 'on') dead--; }
      else if (k.startsWith('if')) { open.push(/^\s*#\s*if\s+0\s*$/.test(line) ? 'off' : 'unknown'); dead++; }
      else if (k === 'else' && open.at(-1) === 'off') { open[open.length - 1] = 'on'; dead--; }
      else if (k === 'elif' && open.at(-1) === 'off') open[open.length - 1] = 'unknown';
    }
    return d || !live ? '' : line;
  }).join('\n');
}

// After `main(...)`: optional attributes, a C++ trailing return type, K&R parameter declarations, then `{`. A prototype ends in `;`.
// shortcut: the caller cuts the tail at 400 characters so the patterns stay linear; a longer K&R list or trailing type is not seen
// and such a file is linked as before. Raise the cut when that shows up.
const C_MAIN_TAIL = /^\s*(?:(?:__attribute__\s*\(\((?:[^()]|\([^()]*\))*\)\)|\[\[[^\]]*\]\])\s*)*(?:->[^;{]*)?(?:[\w*\[\]][\w*\[\]\s]*;\s*)*\{/;

// A `main` at file scope (depth 0) that is not qualified (`Foo::main`) or a member (`x.main`, `p->main`), with a body after it.
// close[i] is the index of the `)` that closes the `(` at i, or -1 (see definesCMain).
function isCMainDef(code, at, close) {
  let p = at - 1;
  while (p >= 0 && /\s/.test(code[p])) p--;
  if ([':', '.', '>'].includes(code[p])) return false;
  let q = at + 4;
  while (/\s/.test(code.charAt(q))) q++;
  if (code[q] !== '(') return false;
  const end = close[q];
  if (end < 0 || !C_MAIN_TAIL.test(code.slice(end + 1, end + 401))) return false;
  // A static main is local to its file, so it links next to another main: not a program.
  return !/\b(static|inline)\b/.test(code.slice(Math.max(0, at - 200), at).split(/[;{}]/).pop());
}

// C and C++: a file-scope main with a body. Calls, prototypes, members and methods in a class or namespace (depth > 0) do not match.
// shortcut: a main behind a macro (DEF(main)), in an extern "C" { } block, under #ifndef or #if 1, or with <% %> braces is not seen,
// so that file is kept as before and a clash there still fails as before. Upgrade when a folder with two programs keeps failing.
function definesCMain(src) {
  // Trigraphs and the %: digraph change the text the scan sees (`??=ifdef`), so such a file is not trusted.
  if (/\?\?[=/'()!<>-]|%:/.test(src)) return false;
  // Line splices come first: a `\` at a line end continues a // comment onto the next line.
  const code = liveLines(stripCode(src.replace(/\\[ \t]*\r?\n/g, '')));
  // Matching parens in one pass: a per-main scan for its `)` is quadratic on a run of unmatched `main((}}`.
  const close = new Int32Array(code.length).fill(-1);
  const stack = [];
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '(') stack.push(i);
    else if (code[i] === ')' && stack.length) close[stack.pop()] = i;
  }
  const token = /[{}()]|\bmain\b/g;
  let depth = 0;
  for (let m; (m = token.exec(code)); ) {
    const t = m[0];
    if (t === '(' || t === '{') depth++;
    else if (t === ')' || t === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && isCMainDef(code, m.index, close)) return true;
  }
  return false;
}

// Go: `package main` with `func main()`. A method (`func (t T) main()`) and a comment or string do not count.
function definesGoMain(src) {
  const code = stripCode(src);
  return /^[ \t\uFEFF]*package[ \t]+main\b/m.test(code) && /\bfunc\s+main\s*\(\s*\)/.test(code);
}

export const LANGUAGES = [
  {
    id: 'python', name: 'Python', extensions: ['.py'], image: 'python:3.12-slim', probe: ['python3', '--version'],
    plan: (entry, _files, args) => ({
      steps: [step('run', ['python3', '-u', entry, ...args], RUN_MS, RUN_MB)],
      env: { PYTHONDONTWRITEBYTECODE: '1' },
    }),
  },
  {
    id: 'javascript', name: 'JavaScript', extensions: ['.js', '.mjs', '.cjs'], image: 'node:22-slim', probe: ['node', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['node', entry, ...args], RUN_MS)], env: {} }),
  },
  {
    id: 'typescript', name: 'TypeScript', extensions: ['.ts', '.mts'], image: 'node:22-slim',
    probe: ['node', '--experimental-strip-types', '--no-warnings', '-p', 'process.version'],
    plan: (entry, _files, args) => ({
      steps: [step('run', ['node', '--experimental-strip-types', '--no-warnings', entry, ...args], RUN_MS)],
      env: {},
    }),
  },
  {
    id: 'rust', name: 'Rust', extensions: ['.rs'], image: 'rust:1-slim', probe: ['rustc', '--version'],
    plan: (entry, _files, args) => ({
      steps: [
        step('compile', ['rustc', '--edition', '2021', '--color=never', '-o', 'main', entry], SLOW_COMPILE_MS),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'c', name: 'C', extensions: ['.c'], image: 'gcc:14', probe: ['gcc', '--version'],
    plan: (entry, files, args, contents) => ({
      steps: [
        step('compile', ['gcc', '-std=c17', '-O1', '-Wall', '-fdiagnostics-color=never', ...sourcesFor(entry, files, ['.c'], contents, definesCMain), '-o', 'main', '-lm'], COMPILE_MS, 1024),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'cpp', name: 'C++', extensions: ['.cpp', '.cc', '.cxx'], image: 'gcc:14', probe: ['g++', '--version'],
    plan: (entry, files, args, contents) => ({
      steps: [
        step('compile', ['g++', '-std=c++20', '-O1', '-Wall', '-fdiagnostics-color=never', ...sourcesFor(entry, files, ['.cpp', '.cc', '.cxx'], contents, definesCMain), '-o', 'main', '-lm'], COMPILE_MS, 1024),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'go', name: 'Go', extensions: ['.go'], image: 'golang:1.24', probe: ['go', 'version'],
    plan: (entry, files, args, contents) => {
      const dir = dirname(entry);
      // With go.mod: build the entry's package. Without: build the .go files beside the entry as one package.
      const build = files.includes('go.mod')
        ? ['go', 'build', '-o', 'main', dir === '.' ? '.' : `./${dir}`]
        : ['go', 'build', '-o', 'main', ...sourcesFor(entry, files.filter((f) => dirname(f) === dir && !f.endsWith('_test.go')), ['.go'], contents, definesGoMain)];
      return {
        steps: [step('compile', build, SLOW_COMPILE_MS), step('run', ['./main', ...args], RUN_MS)],
        env: { GOFLAGS: '-mod=mod', GOTOOLCHAIN: 'local', GOPROXY: 'off', CGO_ENABLED: '0' },
      };
    },
  },
  {
    id: 'java', name: 'Java', extensions: ['.java'], image: 'eclipse-temurin:21', probe: ['javac', '-version'],
    plan: (entry, files, args) => {
      // Class name = path under src/ (or src/main/java/) without .java. Works when the package matches the folder.
      const cls = entry.replace(/\.java$/, '').replace(/^(src\/main\/java|src)\//, '').replace(/\//g, '.');
      return {
        steps: [
          step('compile', ['javac', '-encoding', 'UTF-8', '-d', 'out', ...sourcesFor(entry, files, ['.java'])], COMPILE_MS),
          step('run', ['java', '-Xmx256m', '-XX:+UseSerialGC', '-cp', 'out', cls, ...args], RUN_MS),
        ],
        env: {},
      };
    },
  },
  {
    id: 'ruby', name: 'Ruby', extensions: ['.rb'], image: 'ruby:3.3-slim', probe: ['ruby', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['ruby', '-e', RUBY_BOOT, entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    id: 'php', name: 'PHP', extensions: ['.php'], image: 'php:8.3-cli', probe: ['php', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['php', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    id: 'bash', name: 'Bash', extensions: ['.sh', '.bash'], image: 'bash:5', probe: ['bash', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['bash', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    id: 'csharp', name: 'C#', extensions: ['.cs'], image: DOTNET_IMAGE, probe: ['dotnet', '--version'],
    // One file, no project: `dotnet build` and `dotnet run --no-build` treat it as a file-based app.
    plan: (entry, _files, args) => ({
      steps: [
        step('compile', ['dotnet', 'build', ...DOTNET_OFFLINE, entry], SLOW_COMPILE_MS),
        step('run', ['dotnet', 'run', '--no-build', ...DOTNET_OFFLINE, entry, ...args], RUN_MS, RUN_MB),
      ],
      env: DOTNET_ENV,
    }),
  },
  {
    id: 'fsharp', name: 'F#', extensions: ['.fsx'], image: DOTNET_IMAGE, probe: ['dotnet', '--version'],
    // Scripts only: fsi runs a .fsx top to bottom. A compiled .fs needs fsc with explicit references, which is not offline-friendly.
    plan: (entry, _files, args) => ({ steps: [step('run', ['dotnet', 'fsi', '--nologo', entry, ...args], RUN_MS, RUN_MB)], env: DOTNET_ENV }),
  },
  {
    id: 'kotlin', name: 'Kotlin', extensions: ['.kt', '.kts'], image: 'danysk/kotlin:2.3.0-jdk22', probe: ['kotlinc', '-version'],
    plan: (entry, files, args) => (ext(entry) === '.kts'
      // A script compiles and runs in one step, so it gets the compile limit.
      ? { steps: [step('run', ['kotlinc', '-script', entry, ...args], SLOW_COMPILE_MS)], env: KOTLIN_ENV }
      : {
        steps: [
          step('compile', ['kotlinc', ...sourcesFor(entry, files, ['.kt']), '-include-runtime', '-d', 'main.jar'], SLOW_COMPILE_MS),
          step('run', ['java', '-Xmx256m', '-XX:+UseSerialGC', '-jar', 'main.jar', ...args], RUN_MS),
        ],
        env: KOTLIN_ENV,
      }),
  },
  {
    id: 'swift', name: 'Swift', extensions: ['.swift'], image: 'swift:6.0', probe: ['swiftc', '--version'],
    plan: (entry, files, args) => ({
      steps: [
        step('compile', ['swiftc', '-O', ...sourcesFor(entry, files, ['.swift']), '-o', 'main'], SLOW_COMPILE_MS),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'dart', name: 'Dart', extensions: ['.dart'], image: 'dart:3.9', probe: ['dart', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['dart', 'run', entry, ...args], RUN_MS, RUN_MB)], env: { DART_SUPPRESS_ANALYTICS: 'true' } }),
  },
  {
    id: 'lua', name: 'Lua', extensions: ['.lua'], image: 'nickblah/lua:5.4.9-alpine3.23', probe: ['lua', '-v'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['lua', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    id: 'perl', name: 'Perl', extensions: ['.pl'], image: 'perl:5-slim', probe: ['perl', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['perl', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    // ext() lowercases, so R's '.R' is the same extension as '.r'.
    id: 'r', name: 'R', extensions: ['.r'], image: 'r-base:4.5.2', probe: ['Rscript', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['Rscript', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    id: 'haskell', name: 'Haskell', extensions: ['.hs'], image: 'haskell:9.12-slim-bookworm', probe: ['ghc', '--version'],
    plan: (entry, _files, args) => ({
      steps: [
        step('compile', ['ghc', '-O0', '-outputdir', 'build', '-o', 'main', entry], COMPILE_MS),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'elixir', name: 'Elixir', extensions: ['.ex', '.exs'], image: 'elixir:1.19-slim', probe: ['elixir', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['elixir', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    // escript compiles the file in memory and calls main/1 with the arguments as a list of strings.
    id: 'erlang', name: 'Erlang', extensions: ['.erl'], image: 'erlang:28-slim',
    probe: ['erl', '-noshell', '-eval', 'io:format("OTP ~s~n", [erlang:system_info(otp_release)]), halt().'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['escript', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    id: 'julia', name: 'Julia', extensions: ['.jl'], image: 'julia:1.11', probe: ['julia', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['julia', '--startup-file=no', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    id: 'zig', name: 'Zig', extensions: ['.zig'], image: 'kassany/alpine-ziglang:0.16.0', probe: ['zig', 'version'],
    plan: (entry, _files, args) => ({
      steps: [
        step('compile', ['zig', 'build-exe', entry, '-femit-bin=main'], COMPILE_MS, 1024),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'sql', name: 'SQL (SQLite)', extensions: ['.sql'], image: 'python:3.12-slim',
    probe: ['python3', '-c', 'import sqlite3; print(sqlite3.sqlite_version)'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['python3', '-c', SQL_RUN, entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    // babashka is a native Clojure interpreter. The official clojure image keeps its JVM jars under /root, which the sandbox
    // user cannot enter, so the JVM tools cannot run offline there.
    id: 'clojure', name: 'Clojure (babashka)', extensions: ['.clj'], image: 'babashka/babashka:1.13.232', probe: ['bb', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['bb', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    id: 'groovy', name: 'Groovy', extensions: ['.groovy'], image: 'groovy:4-jdk21', probe: ['groovy', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['groovy', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    // The image entrypoint is `opam exec --`, which needs an opam root. The image's root is read-only under the sandbox HOME.
    id: 'ocaml', name: 'OCaml', extensions: ['.ml'], image: 'ocaml/opam:debian-12-ocaml-5.2', probe: ['ocaml', '-version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['ocaml', entry, ...args], RUN_MS, RUN_MB)], env: { OPAMROOT: '/home/opam/.opam' } }),
  },
  {
    id: 'nim', name: 'Nim', extensions: ['.nim'], image: 'nimlang/nim:2.2.6', probe: ['nim', '--version'],
    plan: (entry, _files, args) => ({
      steps: [
        step('compile', ['nim', 'c', '--hints:off', '--nimcache:build', '-o:main', entry], COMPILE_MS, 1024),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'crystal', name: 'Crystal', extensions: ['.cr'], image: 'crystallang/crystal:1.13', probe: ['crystal', 'version'],
    plan: (entry, _files, args) => ({
      steps: [
        step('compile', ['crystal', 'build', entry, '-o', 'main'], SLOW_COMPILE_MS, 1024),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    // One file per program: gfortran needs modules compiled before their users, so other files are not built.
    id: 'fortran', name: 'Fortran', extensions: ['.f90', '.f95', '.f03', '.f08', '.f', '.for'], image: 'gcc:14', probe: ['gfortran', '--version'],
    plan: (entry, _files, args) => ({
      steps: [
        step('compile', ['gfortran', '-O1', '-Wall', '-o', 'main', entry], COMPILE_MS, 1024),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'powershell', name: 'PowerShell', extensions: ['.ps1'], image: 'mcr.microsoft.com/powershell:lts-7.4-debian-12', probe: ['pwsh', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['pwsh', '-NoProfile', '-NonInteractive', '-File', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    id: 'racket', name: 'Racket', extensions: ['.rkt'], image: 'racket/racket:8.14-full', probe: ['racket', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['racket', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
  {
    // A program ends with `:- initialization(main, main).`, so swipl runs main/0 and exits instead of waiting at a toplevel.
    // Only .prolog: ext() lowercases, so '.P' would also catch Pascal's '.p'.
    id: 'prolog', name: 'Prolog', extensions: ['.prolog'], image: 'swipl:10.0.0', probe: ['swipl', '--version'],
    plan: (entry, _files, args) => ({ steps: [step('run', ['swipl', '-q', entry, ...args], RUN_MS, RUN_MB)], env: {} }),
  },
];

// Language id for a project path, or null. `files` (project paths) only decides C vs C++ for a header.
export function detectLanguage(path, files) {
  const e = ext(path);
  if (e === '.h') return pathsOf(files).some((f) => ['.cpp', '.cc', '.cxx', '.hpp'].includes(ext(f))) ? 'cpp' : 'c';
  return LANGUAGES.find((l) => l.extensions.includes(e))?.id ?? null;
}

// Steps, env and docker image for running `entry`. Throws on a bad language, entry or args (trust boundary).
export function planRun(languageId, entry, files, args = []) {
  const lang = LANGUAGES.find((l) => l.id === languageId);
  if (!lang) throw new Error(`no run plan for language "${languageId}"`);
  if (!isProjectPath(entry) || !lang.extensions.includes(ext(entry))) throw new Error(`invalid entry "${entry}" for ${lang.name}`);
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string' && !a.includes('\0'))) throw new Error('args must be an array of strings');
  const paths = pathsOf(files).filter(isProjectPath);
  const { steps, env } = lang.plan(entry, paths, args, files instanceof Map ? files : null);
  return { steps: steps.map((st) => ({ ...st, cmd: [hostCmd(st.cmd[0]), ...st.cmd.slice(1)] })), env, image: lang.image };
}

// Which toolchains exist on this host. Probed once, cached; never rejects.
let probing;
export function availability() {
  probing ??= Promise.all(LANGUAGES.map(async ({ id, name, extensions, probe }) => {
    const version = await probeVersion(probe).catch(() => null);
    return { id, name, extensions, available: version !== null, version };
  }));
  return probing;
}

// Windows has no python3 command: the python.org installer provides `python` (and `py`).
const hostCmd = (c) => (process.platform === 'win32' && c === 'python3' ? 'python' : c);

function probeVersion(argv) {
  return new Promise((resolve) => {
    execFile(hostCmd(argv[0]), argv.slice(1), { timeout: 5000 }, (err, stdout, stderr) => {
      // javac and java print "Picked up JAVA_TOOL_OPTIONS" before the version line
      const line = `${stdout}\n${stderr}`.split('\n').map((s) => s.trim()).find((s) => s && !s.startsWith('Picked up'));
      resolve(err || !line ? null : line.slice(0, 120));
    });
  });
}
