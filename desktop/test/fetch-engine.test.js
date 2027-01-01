// Self-test for scripts/fetch-engine.mjs. Nothing is downloaded from the internet: a local HTTP server serves the files.
// The checksum and argument tests always run. The unpack tests need the real engine tarball
// (vscodium-reh-win32-x64-1.121.03429.tar.gz, about 70 MB) already on disk: set KILN_ENGINE_TARBALL to its path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readdirSync, statSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('../scripts/fetch-engine.mjs', import.meta.url));
const TARBALL = process.env.KILN_ENGINE_TARBALL;
const needsTarball = TARBALL && existsSync(TARBALL) ? false : 'set KILN_ENGINE_TARBALL to the downloaded engine tarball';
const WORK = mkdtempSync(join(tmpdir(), 'kiln-fetch-engine-test-'));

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

test.after(() => { server.close(); rmSync(WORK, { recursive: true, force: true }); });

test('downloads over HTTP, checks sha256, unpacks, then does nothing on a second run', { timeout: 900_000, skip: needsTarball }, async () => {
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

test('a file path works the same as a URL', { timeout: 900_000, skip: needsTarball }, async () => {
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
