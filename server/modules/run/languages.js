// Run plans per language: the argv steps the sandbox runs in order for a project entry file.
// Commands are argv arrays, never a shell. Paths are project-relative. The sandbox runs them with
// cwd = HOME = the run workdir and TMPDIR = workdir/.tmp, and merges each plan's `env` over its base env.
import { execFile } from 'node:child_process';
import { basename, dirname, extname } from 'node:path';
import { winCommand } from './wincmd.js';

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
// The entry first, then every project file with one of the given extensions (no duplicates).
const sourcesFor = (entry, files, exts) => [...new Set([entry, ...files.filter((f) => exts.includes(ext(f)))])];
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
    id: 'c', name: 'C', extensions: ['.c'], image: 'gcc:14', probe: ['gcc', '--version'], clash: /\bmain\s*\(/,
    plan: (entry, files, args) => ({
      steps: [
        step('compile', ['gcc', '-std=c17', '-O1', '-Wall', '-fdiagnostics-color=never', ...sourcesFor(entry, files, ['.c']), '-o', 'main', '-lm'], COMPILE_MS, 1024),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'cpp', name: 'C++', extensions: ['.cpp', '.cc', '.cxx'], image: 'gcc:14', probe: ['g++', '--version'], clash: /\bmain\s*\(/,
    plan: (entry, files, args) => ({
      steps: [
        step('compile', ['g++', '-std=c++20', '-O1', '-Wall', '-fdiagnostics-color=never', ...sourcesFor(entry, files, ['.cpp', '.cc', '.cxx']), '-o', 'main', '-lm'], COMPILE_MS, 1024),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'go', name: 'Go', extensions: ['.go'], image: 'golang:1.24', probe: ['go', 'version'], clash: /^func main\s*\(/m,
    plan: (entry, files, args) => {
      const dir = dirname(entry);
      // With go.mod: build the entry's package. Without: build the .go files beside the entry as one package.
      const build = files.includes('go.mod')
        ? ['go', 'build', '-o', 'main', dir === '.' ? '.' : `./${dir}`]
        : ['go', 'build', '-o', 'main', ...sourcesFor(entry, files.filter((f) => dirname(f) === dir && !f.endsWith('_test.go')), ['.go'])];
      return {
        steps: [step('compile', build, SLOW_COMPILE_MS), step('run', ['./main', ...args], RUN_MS)],
        env: { GOFLAGS: '-mod=mod', GOTOOLCHAIN: 'local', GOPROXY: 'off', CGO_ENABLED: '0' },
      };
    },
  },
  {
    id: 'java', name: 'Java', extensions: ['.java'], image: 'eclipse-temurin:21', probe: ['javac', '-version'], clash: 'name',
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
    id: 'kotlin', name: 'Kotlin', extensions: ['.kt', '.kts'], image: 'danysk/kotlin:2.3.0-jdk22', probe: ['kotlinc', '-version'], clash: /\bfun\s+main\s*\(/,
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
    id: 'swift', name: 'Swift', extensions: ['.swift'], image: 'swift:6.0', probe: ['swiftc', '--version'], clash: 'all',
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

// Whether a program in a build-together language refers to the project's other sources: a quoted include in C and C++, a function
// or type declared in the same folder's package in Go, and a file's name (its class) in Java and Kotlin.
function usesOthers(id, text, dir, files) {
  const word = (w) => new RegExp(`\\b${w}\\b`).test(text);
  if (id === 'c' || id === 'cpp') return /^\s*#\s*include\s*"/m.test(text);
  const lang = LANGUAGES.find((l) => l.id === id);
  const others = [...files].filter(([p]) => lang.extensions.includes(ext(p)));
  if (id === 'go') return others.some(([p, t]) => dirname(p) === dir && /^package main\b/m.test(t) && [...t.matchAll(/^(?:func|type|var|const)\s+(\w+)/gm)].some((m) => m[1] !== 'main' && word(m[1])));
  return others.some(([p]) => { const name = basename(p, extname(p)); return /^\w+$/.test(name) && word(name); });
}

// Copy of the project for running an unnamed file as `language`. The entry is written under the name that language reads
// (main.<ext>, or the public class name for Java), beside the original, which is left out. A name already taken gets a number.
// Languages with `clash` build every source of the kind together, so one broken file elsewhere in the project would stop a
// quick program that never needed it. Their other sources are used only when the text refers to them (usesOthers), and never
// one that brings a second main (`clash`).
// Returns { entry, files } with new paths and a new Map; the project files are not changed.
export function stageUnnamed(languageId, entry, files) {
  const lang = LANGUAGES.find((l) => l.id === languageId);
  if (!lang) throw new Error(`no run plan for language "${languageId}"`);
  const text = files.get(entry) ?? '';
  const dir = dirname(entry);
  const prefix = dir === '.' ? '' : `${dir}/`;
  const ext0 = lang.extensions[0];
  const base = lang.id === 'java' ? (text.match(/public\s+(?:final\s+|abstract\s+)?(?:class|interface|enum|record)\s+(\w+)/)?.[1] ?? 'Main') : 'main';
  const wanted = `${prefix}${base}${ext0}`;
  const alone = lang.clash && !usesOthers(lang.id, text, dir, files);
  const staged = new Map();
  for (const [p, content] of files) {
    if (p === entry || !lang.extensions.includes(ext(p))) {
      if (p !== entry) staged.set(p, content);
      continue;
    }
    const clashes = alone || lang.clash === 'all' || (lang.clash === 'name' ? p === wanted : lang.clash?.test(content));
    if (!clashes) staged.set(p, content);
  }
  let name = wanted;
  for (let n = 2; staged.has(name); n++) name = `${prefix}${base}${n}${ext0}`;
  staged.set(name, text);
  return { entry: name, files: staged };
}

// Steps, env and docker image for running `entry`. Throws on a bad language, entry or args (trust boundary).
export function planRun(languageId, entry, files, args = []) {
  const lang = LANGUAGES.find((l) => l.id === languageId);
  if (!lang) throw new Error(`no run plan for language "${languageId}"`);
  if (!isProjectPath(entry) || !lang.extensions.includes(ext(entry))) throw new Error(`invalid entry "${entry}" for ${lang.name}`);
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string' && !a.includes('\0'))) throw new Error('args must be an array of strings');
  const paths = pathsOf(files).filter(isProjectPath);
  const { steps, env } = lang.plan(entry, paths, args);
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
    const { file, args, options } = winCommand(hostCmd(argv[0]), argv.slice(1)); // kotlinc, groovy, elixir are .bat/.cmd on Windows
    execFile(file, args, { timeout: 5000, windowsHide: true, ...options }, (err, stdout, stderr) => {
      // javac and java print "Picked up JAVA_TOOL_OPTIONS" before the version line
      const line = `${stdout}\n${stderr}`.split('\n').map((s) => s.trim()).find((s) => s && !s.startsWith('Picked up'));
      resolve(err || !line ? null : line.slice(0, 120));
    });
  });
}
