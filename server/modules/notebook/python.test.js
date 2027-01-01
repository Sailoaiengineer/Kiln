import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findPython } from './python.js';

test('findPython: the folder\'s venv first, in bin on Linux and macOS and in Scripts on Windows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kiln-py-'));
  try {
    assert.deepEqual(await findPython(root, 'linux'), { cmd: 'python3', label: 'Python' });
    assert.deepEqual(await findPython(root, 'win32'), { cmd: 'python', label: 'Python' }, 'python3 on Windows is usually the Store placeholder');
    await mkdir(join(root, '.venv', 'Scripts'), { recursive: true });
    await writeFile(join(root, '.venv', 'Scripts', 'python.exe'), '');
    assert.deepEqual(await findPython(root, 'win32'), { cmd: join(root, '.venv', 'Scripts', 'python.exe'), label: 'Python (.venv)' });
    assert.equal((await findPython(root, 'linux')).cmd, 'python3', 'a Windows venv is not used on Linux');
    await mkdir(join(root, 'venv', 'bin'), { recursive: true });
    await writeFile(join(root, 'venv', 'bin', 'python'), '');
    await chmod(join(root, 'venv', 'bin', 'python'), 0o755);
    assert.deepEqual(await findPython(root, 'linux'), { cmd: join(root, 'venv', 'bin', 'python'), label: 'Python (venv)' });
  } finally { await rm(root, { recursive: true, force: true }); }
});
