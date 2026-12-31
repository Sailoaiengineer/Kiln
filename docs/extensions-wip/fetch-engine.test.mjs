// Self-test for fetch-engine.mjs. Uses the tarball already downloaded to the spike folder; nothing is downloaded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createReadStream, existsSync, readdirSync, statSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SCRIPT = 'C:\\Users\\Sailesh\\AppData\\Local\\Temp\\kiln-agents\\packaging\\fetch-engine.mjs';
const SPIKE = 'C:\\Users\\Sailesh\\AppData\\Local\\Temp\\kiln-spike';
const TARBALL = join(SPIKE, 'vscodium-reh-win32-x64-1.121.03429.tar.gz');
const WORK = 'C:\\Users\\Sailesh\\AppData\\Local\\Temp\\kiln-agents\\packaging\\selftest';

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
const BOGUS = join(WORK, 'bogus.tar.gz');
writeFileSync(BOGUS, 'not the engine');

let hits = 0;
const server = createServer((req, res) => {
  hits++;
  const file = req.url === '/engine.tar.gz' ? TARBALL : req.url === '/bogus.tar.gz' ? BOGUS : null;
  if (!file) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': statSync(file).size });
  createReadStream(file).pipe(res);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;

const attempt = async (args) => {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], { timeout: 600_000 });
    return { code: 0, stdout, stderr };
  } catch (e) {
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
};

test.after(() => server.close());

test('downloads over HTTP, checks sha256, unpacks, then does nothing on a second run', { timeout: 900_000 }, async () => {
  const target = join(WORK, 'a', 'engine');
  const first = await attempt(['--from', `${base}/engine.tar.gz`, '--target', target]);
  assert.equal(first.code, 0, first.stderr);
  assert.ok(existsSync(join(target, 'node.exe')));
  assert.ok(existsSync(join(target, 'out', 'server-main.js')));
  assert.equal(hits, 1);

  const second = await attempt(['--from', `${base}/engine.tar.gz`, '--target', target]);
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stdout, /already in/);
  assert.equal(hits, 1, 'second run must not download');
  assert.deepEqual(readdirSync(join(WORK, 'a')).sort(), ['engine']);
});

test('a file path works the same as a URL', { timeout: 900_000 }, async () => {
  const target = join(WORK, 'b', 'engine');
  const r = await attempt(['--from', TARBALL, '--target', target]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(target, 'out', 'server-main.js')));
});

test('a checksum mismatch is refused, nothing is unpacked, no staging folder is left', async () => {
  const target = join(WORK, 'c', 'engine');
  mkdirSync(join(WORK, 'c'), { recursive: true });
  const r = await attempt(['--from', `${base}/bogus.tar.gz`, '--target', target]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /checksum mismatch/);
  assert.equal(existsSync(target), false);
  assert.deepEqual(readdirSync(join(WORK, 'c')), []);
});

test('bad arguments are refused', async () => {
  const r = await attempt(['--bogus', 'x']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /usage/);
});
