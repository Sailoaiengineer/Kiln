import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findGit } from './git-bin.js';
import { createGit } from './git.js';

test('findGit: plain git off Windows', () => {
  assert.equal(findGit({ platform: 'linux', env: { PATH: '.:/usr/bin' }, exists: () => true }), 'git');
});

test('findGit: on Windows the full path from an absolute PATH folder, never a relative one', () => {
  const seen = [];
  const exists = (p) => { seen.push(p); return p === 'C:\\Program Files\\Git\\cmd\\git.exe'; };
  const env = { Path: '.;tools;"C:\\Program Files\\Git\\cmd";C:\\Windows' };
  assert.equal(findGit({ platform: 'win32', env, exists }), 'C:\\Program Files\\Git\\cmd\\git.exe');
  assert.deepEqual(seen, ['C:\\Program Files\\Git\\cmd\\git.exe'], '"." and "tools" are skipped');
  assert.equal(findGit({ platform: 'win32', env: { PATH: '.;C:\\nogit' }, exists: () => false }), 'git');
});

test('a repo whose config sets core.fsmonitor to a command does not get it run', { skip: process.platform === 'win32' }, async () => {
  // Plain git from PATH: a test machine may put a wrapper first that already drops fsmonitor, which would hide a regression.
  const oldPath = process.env.PATH;
  process.env.PATH = oldPath.split(':').filter((d) => !/rm-guard/.test(d)).join(':');
  const dir = mkdtempSync(join(tmpdir(), 'kiln-fsm-'));
  try {
    const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' } });
    g('init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'a.txt'), 'one\n'); g('add', 'a.txt'); g('commit', '-q', '-m', 'First');
    const marker = join(dir, 'ran');
    const hook = join(dir, 'hook.sh');
    writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`); chmodSync(hook, 0o755);
    g('config', 'core.fsmonitor', hook);
    const info = await createGit({ root: () => dir }).info('p');
    assert.equal(info.git, true);
    assert.equal(info.clean, true);
    assert.equal(existsSync(marker), false, 'the repo\'s fsmonitor command ran');
  } finally { process.env.PATH = oldPath; rmSync(dir, { recursive: true, force: true }); }
});
