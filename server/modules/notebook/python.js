// Which Python runs a notebook kernel or the debugger for a folder: the folder's own virtual environment first
// (.venv, then venv, as VS Code picks it), else python3 on PATH, like kilnctl's `which("python3")`.
import { access, constants } from 'node:fs/promises';
import { join } from 'node:path';

// On Windows a virtual environment keeps python.exe in Scripts, and python.org's installer puts python (not python3) on PATH;
// python3 there is usually the Microsoft Store placeholder, which only says "Python was not found".
export async function findPython(root, platform = process.platform) {
  const win = platform === 'win32';
  for (const env of ['.venv', 'venv']) {
    const p = win ? join(root, env, 'Scripts', 'python.exe') : join(root, env, 'bin', 'python');
    if (await access(p, win ? constants.F_OK : constants.X_OK).then(() => true, () => false)) return { cmd: p, label: `Python (${env})` };
  }
  return { cmd: win ? 'python' : 'python3', label: 'Python' };
}
