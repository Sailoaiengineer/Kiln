// Command-line paths: `kiln <folder>`, `kiln <file>`, `kiln <file>:<line>`. No electron import, so node:test runs it.
// Only real command-line arguments reach here. kiln:// links, Chromium flags and web pages never do.
import { accessSync, constants, statSync } from 'node:fs';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';

const LINE_SUFFIX = /^(.+):([1-9]\d*)$/;

// 'folder', 'file', 'missing' or 'denied'. Symbolic links are followed.
export function probe(path) {
  let st;
  try {
    st = statSync(path);
  } catch (err) {
    return err.code === 'EACCES' || err.code === 'EPERM' ? 'denied' : 'missing';
  }
  try {
    accessSync(path, constants.R_OK);
  } catch {
    return 'denied';
  }
  return st.isDirectory() ? 'folder' : 'file';
}

// The arguments that may name a path. argv[0] is the program. In dev (`electron .`) argv[1] is the app
// folder, so it is skipped too. Flags (anything starting with -) and kiln:// links are never paths.
export function pathArgs(argv, { isDev = false } = {}) {
  const args = (argv ?? []).slice(1).filter((a) => typeof a === 'string' && a !== '' && !a.startsWith('-') && !/^kiln:/i.test(a));
  return isDev ? args.slice(1) : args;
}

// What to open for one argument. Relative paths start at cwd (the directory the command ran in).
// Returns { ok: true, folder, file, line } where file and line are null for a folder,
// or { ok: false, message } with a plain sentence for the person.
export function openTarget(arg, { cwd = process.cwd(), probe: look = probe } = {}) {
  const whole = resolve(cwd, arg);
  const state = look(whole);
  if (state === 'folder') return { ok: true, folder: whole, file: null, line: null };
  if (state === 'file') return fileTarget(whole, null, look);
  if (state === 'denied') return cannotRead(arg);
  // A name that really contains a colon wins above. Otherwise "file:12" means file, line 12.
  const m = LINE_SUFFIX.exec(whole);
  if (m) {
    const part = look(m[1]);
    if (part === 'file') return fileTarget(m[1], Number(m[2]), look);
    if (part === 'denied') return cannotRead(arg);
  }
  return { ok: false, message: `Kiln could not find "${arg}". Check the path and try again.` };
}

function cannotRead(arg) {
  return { ok: false, message: `Kiln cannot read "${arg}". Check its permissions.` };
}

// The project folder of a file: the nearest folder above it with a .git folder (or a .git file, as in a
// git worktree). Without one, the file's own folder.
function fileTarget(file, line, look) {
  const isRepo = (dir) => ['folder', 'file'].includes(look(join(dir, '.git')));
  const root = parse(file).root;
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (isRepo(dir)) return { ok: true, folder: dir, file, line };
    if (dir === root) break;
  }
  return { ok: true, folder: dirname(file), file, line };
}

// The file path relative to its folder, with forward slashes. Used when the app opens the file.
export function relativeFile(target) {
  return target.file ? relative(target.folder, target.file).split(sep).join('/') : null;
}
