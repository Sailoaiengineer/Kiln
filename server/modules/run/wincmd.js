// Windows: many toolchains (kotlinc, groovy, elixir, mvn, gradle, npx, tsc...) are .cmd/.bat files, and Node's spawn
// cannot start those without a shell (EINVAL since CVE-2024-27980, ENOENT before). winCommand finds the command on
// PATH with PATHEXT like cmd.exe does; a .cmd/.bat is then run as `cmd.exe /d /s /c "<line>"` with every argument
// escaped the way cross-spawn does it (so file names and run arguments from the user are never interpreted by cmd):
//   1. MSVCRT quoting: backslashes before a quote are doubled, quotes become \", the whole argument goes in quotes.
//   2. Every cmd metacharacter ( ) [ ] % ! ^ " ` < > & | ; , * ? and space gets a ^, so cmd sees no quoted region and no operator, and
//      %VAR% cannot expand (%^VAR^% names no variable). For a batch file this is done twice, because the batch
//      file passes %* through cmd's parser once more.
// /d skips AutoRun, /s keeps the outer quotes literal; windowsVerbatimArguments stops Node from quoting again.
// Anywhere else, and for .exe/.com files, the argv is returned unchanged.
import { statSync } from 'node:fs';
import path from 'node:path';

const META = /([()\][%!^"`<>&|;, *?])/g;

export function escapeCmdArg(arg, doubleEscape) {
  let a = String(arg);
  a = a.replace(/(\\*)"/g, '$1$1\\"'); // backslashes before a quote are doubled, the quote escaped
  a = a.replace(/(\\*)$/, '$1$1'); // trailing backslashes doubled, since the closing quote follows
  a = `"${a}"`;
  a = a.replace(META, '^$1');
  if (doubleEscape) a = a.replace(META, '^$1');
  return a;
}

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

// Full path of `cmd` on PATH, trying each PATHEXT, or null. The run's own folder is not searched, so a project file
// named like a toolchain (kotlinc.bat) is never picked up in its place.
export function whichWin(cmd, env = process.env) {
  const pathext = (env.PATHEXT || env.Pathext || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const hasExt = path.win32.extname(cmd) !== '';
  const names = hasExt ? [cmd, ...pathext.map((e) => cmd + e)] : pathext.map((e) => cmd + e);
  const dirs = /[\\/]/.test(cmd) ? [''] : [...(env.PATH || env.Path || '').split(';').filter(Boolean)];
  for (const d of dirs) {
    for (const n of names) {
      const p = d ? path.win32.join(d, n) : n;
      if (isFile(p)) return p;
    }
  }
  return null;
}

// -> { file, args, options } ready for spawn/execFile. `platform` and `resolve` are for tests.
export function winCommand(file, args, { env = process.env, platform = process.platform, resolve = whichWin } = {}) {
  if (platform !== 'win32') return { file, args, options: {} };
  const found = resolve(file, env);
  if (!found || !/\.(cmd|bat)$/i.test(found)) return { file: found ?? file, args, options: {} };
  // The command itself is not quoted, only ^-escaped (a space becomes ^ too), as cross-spawn does.
  const line = [found.replace(META, '^$1'), ...args.map((a) => escapeCmdArg(a, true))].join(' ');
  const comspec = env.ComSpec || env.COMSPEC || process.env.ComSpec || 'cmd.exe';
  return { file: comspec, args: ['/d', '/s', '/c', `"${line}"`], options: { windowsVerbatimArguments: true } };
}
