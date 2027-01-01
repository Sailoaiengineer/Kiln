// Which Python runs a notebook kernel or the debugger for a folder: the folder's own virtual environment first
// (.venv, then venv, as VS Code picks it), else python3 on PATH, like kilnctl's `which("python3")`.
import { access, constants } from 'node:fs/promises';
import { join } from 'node:path';

export async function findPython(root) {
  for (const env of ['.venv', 'venv']) {
    const p = join(root, env, 'bin', 'python');
    if (await access(p, constants.X_OK).then(() => true, () => false)) return { cmd: p, label: `Python (${env})` };
  }
  return { cmd: 'python3', label: 'Python' };
}
