import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTarget, pathArgs, probe, relativeFile } from '../open-path.js';

let root;
const dir = (...p) => join(root, ...p);
const file = (...p) => {
  const f = dir(...p);
  mkdirSync(join(f, '..'), { recursive: true });
  writeFileSync(f, 'print(1)\n');
  return f;
};

before(() => {
  root = mkdtempSync(join(tmpdir(), 'kiln-open-'));
  mkdirSync(dir('project', 'src'), { recursive: true });
  file('project', 'src', 'main.py');
  mkdirSync(dir('project', '.git'));
  mkdirSync(dir('loose'), { recursive: true });
  file('loose', 'main.py');
  file('loose', 'notes:v2.txt');
  file('loose', 'data:12');
  file('loose', 'my café', 'naïve.py');
  mkdirSync(dir('worktree'));
  writeFileSync(dir('worktree', '.git'), 'gitdir: elsewhere\n');
  file('worktree', 'app.js');
});

after(() => rmSync(root, { recursive: true, force: true }));

describe('openTarget opens a folder', () => {
  it('opens the folder itself', () => {
    assert.deepEqual(openTarget(dir('project'), { cwd: root }), { ok: true, folder: dir('project'), file: null, line: null });
  });
  it('accepts a trailing slash', () => {
    assert.deepEqual(openTarget(dir('loose') + '/', { cwd: root }), { ok: true, folder: dir('loose'), file: null, line: null });
  });
  it('takes a relative path from cwd', () => {
    assert.deepEqual(openTarget('project', { cwd: root }), { ok: true, folder: dir('project'), file: null, line: null });
  });
});

describe('openTarget opens a file', () => {
  it('a file in a folder with no .git opens its own folder', () => {
    const r = openTarget(dir('loose', 'main.py'), { cwd: root });
    assert.deepEqual(r, { ok: true, folder: dir('loose'), file: dir('loose', 'main.py'), line: null });
  });
  it('a file under a .git folder opens the nearest folder with .git', () => {
    const r = openTarget(dir('project', 'src', 'main.py'), { cwd: root });
    assert.equal(r.folder, dir('project'));
    assert.equal(r.file, dir('project', 'src', 'main.py'));
  });
  it('a .git file (a git worktree) also counts as the folder', () => {
    assert.equal(openTarget(dir('worktree', 'app.js'), { cwd: root }).folder, dir('worktree'));
  });
  it('file:12 opens the file at line 12', () => {
    assert.deepEqual(openTarget(dir('loose', 'main.py') + ':12', { cwd: root }), { ok: true, folder: dir('loose'), file: dir('loose', 'main.py'), line: 12 });
  });
  it('a relative file:line is taken from cwd', () => {
    assert.equal(openTarget('project/src/main.py:3', { cwd: root }).line, 3);
  });
  it('a real file whose name has a colon opens as itself, with no line', () => {
    assert.deepEqual(openTarget(dir('loose', 'notes:v2.txt'), { cwd: root }).file, dir('loose', 'notes:v2.txt'));
    assert.equal(openTarget(dir('loose', 'notes:v2.txt'), { cwd: root }).line, null);
  });
  it('a real file named like "name:12" opens as itself, not as a line', () => {
    const r = openTarget(dir('loose', 'data:12'), { cwd: root });
    assert.equal(r.file, dir('loose', 'data:12'));
    assert.equal(r.line, null);
  });
  it('spaces and unicode in the path', () => {
    const r = openTarget(dir('loose', 'my café', 'naïve.py') + ':7', { cwd: root });
    assert.equal(r.file, dir('loose', 'my café', 'naïve.py'));
    assert.equal(r.line, 7);
  });
  it('line 0 is not a line: the colon is part of the name', () => {
    assert.equal(openTarget(dir('loose', 'main.py') + ':0', { cwd: root }).ok, false);
  });
});

describe('openTarget refuses with a plain message', () => {
  it('a missing path', () => {
    const r = openTarget(dir('nope'), { cwd: root });
    assert.equal(r.ok, false);
    assert.match(r.message, /could not find/);
    assert.ok(r.message.includes(dir('nope')));
  });
  it('a missing file with a line', () => {
    assert.equal(openTarget(dir('loose', 'gone.py') + ':4', { cwd: root }).ok, false);
  });
  it('a file under a missing folder', () => {
    assert.equal(openTarget(dir('loose', 'gone', 'main.py'), { cwd: root }).ok, false);
  });
  it('a folder without permission', () => {
    const denied = (p) => (p === dir('locked') ? 'denied' : 'missing');
    const r = openTarget(dir('locked'), { cwd: root, probe: denied });
    assert.equal(r.ok, false);
    assert.match(r.message, /cannot read/);
  });
  it('a file in a folder without permission', () => {
    const denied = (p) => (p === dir('locked') ? 'denied' : 'missing');
    assert.match(openTarget(dir('locked', 'x.py') + ':2', { cwd: root, probe: denied }).message, /could not find|cannot read/);
  });
});

describe('probe', () => {
  it('reports folder, file and missing', () => {
    assert.equal(probe(dir('project')), 'folder');
    assert.equal(probe(dir('loose', 'main.py')), 'file');
    assert.equal(probe(dir('nope')), 'missing');
  });
});

describe('pathArgs', () => {
  it('keeps plain paths of a packaged app (argv[0] is the program)', () => {
    assert.deepEqual(pathArgs(['/opt/Kiln/kiln', '/home/me/project', 'main.py:3']), ['/home/me/project', 'main.py:3']);
  });
  it('drops flags and kiln:// links', () => {
    const argv = ['kiln', '--no-sandbox', '-psn_0', '/home/me/a', 'kiln://open/p_abcdefghijkl', 'KILN://invite/x', '--user-data-dir=/x'];
    assert.deepEqual(pathArgs(argv), ['/home/me/a']);
  });
  it('in dev, skips the app folder that electron . passes first', () => {
    assert.deepEqual(pathArgs(['electron', '.', '/home/me/a'], { isDev: true }), ['/home/me/a']);
    assert.deepEqual(pathArgs(['electron', '/app/desktop', '--no-sandbox', '/home/me/a'], { isDev: true }), ['/home/me/a']);
    assert.deepEqual(pathArgs(['electron', '.'], { isDev: true }), []);
  });
  it('ignores empty and non-string entries', () => {
    assert.deepEqual(pathArgs(['kiln', '', null, '/x']), ['/x']);
    assert.deepEqual(pathArgs(undefined), []);
  });
});

describe('relativeFile', () => {
  it('is the file path from its folder, or null for a folder', () => {
    const r = openTarget(dir('project', 'src', 'main.py'), { cwd: root });
    assert.equal(relativeFile(r), 'src/main.py');
    assert.equal(relativeFile(openTarget(dir('project'), { cwd: root })), null);
  });
});
