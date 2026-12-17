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
// The entry first, then every project file with one of the given extensions (no duplicates).
const sourcesFor = (entry, files, exts) => [...new Set([entry, ...files.filter((f) => exts.includes(ext(f)))])];
// Ruby: $stdout unbuffered so prompts show; $0 is set so `if __FILE__ == $0` guards still hold.
const RUBY_BOOT = '$stdout.sync = true; $0 = f = File.expand_path(ARGV.shift); load f';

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
    plan: (entry, files, args) => ({
      steps: [
        step('compile', ['gcc', '-std=c17', '-O1', '-Wall', '-fdiagnostics-color=never', ...sourcesFor(entry, files, ['.c']), '-o', 'main', '-lm'], COMPILE_MS, 1024),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'cpp', name: 'C++', extensions: ['.cpp', '.cc', '.cxx'], image: 'gcc:14', probe: ['g++', '--version'],
    plan: (entry, files, args) => ({
      steps: [
        step('compile', ['g++', '-std=c++20', '-O1', '-Wall', '-fdiagnostics-color=never', ...sourcesFor(entry, files, ['.cpp', '.cc', '.cxx']), '-o', 'main', '-lm'], COMPILE_MS, 1024),
        step('run', ['./main', ...args], RUN_MS, RUN_MB),
      ],
      env: {},
    }),
  },
  {
    id: 'go', name: 'Go', extensions: ['.go'], image: 'golang:1.24', probe: ['go', 'version'],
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
  const { steps, env } = lang.plan(entry, paths, args);
  return { steps, env, image: lang.image };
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

function probeVersion(argv) {
  return new Promise((resolve) => {
    execFile(argv[0], argv.slice(1), { timeout: 5000 }, (err, stdout, stderr) => {
      // javac and java print "Picked up JAVA_TOOL_OPTIONS" before the version line
      const line = `${stdout}\n${stderr}`.split('\n').map((s) => s.trim()).find((s) => s && !s.startsWith('Picked up'));
      resolve(err || !line ? null : line.slice(0, 120));
    });
  });
}
