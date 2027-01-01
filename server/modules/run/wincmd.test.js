// Windows .cmd/.bat launching: escaping and the cmd.exe argv. The real cmd.exe round trip runs only on Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { escapeCmdArg, whichWin, winCommand } from './wincmd.js';

test('off Windows the argv is unchanged', () => {
  assert.deepEqual(winCommand('kotlinc', ['a.kt'], { platform: 'linux' }), { file: 'kotlinc', args: ['a.kt'], options: {} });
});

test('an .exe is run directly by its full path, a missing command is left for spawn to report', () => {
  const exe = winCommand('python', ['main.py'], { platform: 'win32', resolve: () => 'C:\\Py\\python.exe' });
  assert.deepEqual(exe, { file: 'C:\\Py\\python.exe', args: ['main.py'], options: {} });
  const none = winCommand('nope', ['x'], { platform: 'win32', resolve: () => null });
  assert.deepEqual(none, { file: 'nope', args: ['x'], options: {} });
});

test('a .bat goes through cmd.exe /d /s /c with every argument escaped for cmd and the batch file', () => {
  const r = winCommand('kotlinc', ['-script', 'a b & calc.kts', '%PATH%', 'x"y\\'], {
    platform: 'win32', env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, resolve: () => 'C:\\Program Files\\kotlinc\\bin\\kotlinc.bat',
  });
  assert.equal(r.file, 'C:\\Windows\\system32\\cmd.exe');
  assert.deepEqual(r.options, { windowsVerbatimArguments: true });
  assert.deepEqual(r.args.slice(0, 3), ['/d', '/s', '/c']);
  const line = r.args[3];
  assert.ok(line.startsWith('"C:\\Program^ Files\\kotlinc\\bin\\kotlinc.bat '), line);
  assert.ok(line.endsWith('"'));
  // No unescaped & | < > % is left for cmd to act on.
  assert.doesNotMatch(line.slice(1, -1).replace(/\^./g, ''), /[&|<>%"]/);
});

test('escapeCmdArg: MSVCRT quoting, then ^ before each metacharacter', () => {
  assert.equal(escapeCmdArg('abc', false), '^"abc^"');
  assert.equal(escapeCmdArg('a&b', false), '^"a^&b^"');
  assert.equal(escapeCmdArg('a"b', false), '^"a\\^"b^"');
  assert.equal(escapeCmdArg('dir\\', false), '^"dir\\\\^"');
  assert.equal(escapeCmdArg('%x%', true), '^^^"^^^%x^^^%^^^"');
});

test('on Windows, a .cmd with hostile arguments gets them back unchanged', { skip: process.platform !== 'win32' && 'needs cmd.exe' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kiln-wincmd-'));
  try {
    writeFileSync(path.join(dir, 'echoargs.cmd'), `@"${process.execPath}" -e "console.log(JSON.stringify(process.argv.slice(1)))" %*\r\n`);
    const env = { ...process.env, PATH: `${dir};${process.env.PATH}` };
    assert.equal(whichWin('echoargs', env).toLowerCase(), path.join(dir, 'echoargs.cmd').toLowerCase());
    const args = ['plain', 'two words', 'a&b|c', '%PATH%', 'q"uote', 'trail\\', '(x)^!'];
    const { file, args: a, options } = winCommand('echoargs', args, { env });
    const out = execFileSync(file, a, { env, encoding: 'utf8', ...options });
    assert.deepEqual(JSON.parse(out.trim()), args);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
