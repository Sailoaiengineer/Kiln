// How Kiln runs git inside a folder the person opened. That folder is not trusted: it may hold a git.exe, or a .git/config
// that names programs. So:
// - On Windows, git is found on PATH by its full path, because Windows looks in the working folder first, and the
//   working folder is the person's folder (a git.exe there would run as them just by opening Source Control).
// - core.fsmonitor is off, because a repo's own config can set it to any command, and status and diff would run it.
//   It only makes status faster in very large repos; the answers are the same.
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

export const SAFE_GIT_CONFIG = ['-c', 'core.fsmonitor=false'];

// The command to run for git: 'git' off Windows; on Windows the first git.exe in an absolute PATH folder, or 'git'
// when none is found (the same as before, so a missing git still shows as missing).
export function findGit({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (platform !== 'win32') return 'git';
  const path = env.PATH ?? env.Path ?? Object.entries(env).find(([k]) => k.toUpperCase() === 'PATH')?.[1] ?? '';
  for (const raw of path.split(';')) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !/^([A-Za-z]:[\\/]|\\\\)/.test(dir)) continue; // only C:\... or \\server\...: "." or a relative entry would be the folder again
    const exe = win32.join(dir, 'git.exe');
    if (exists(exe)) return exe;
  }
  return 'git';
}

let cached = null;
export const gitBin = () => (cached ??= findGit());
// For tests only: looked up again on the next call.
export const resetGitBin = () => { cached = null; };
