// Format Document: request checks and the route (any run-less test uses the app with no docker), then the real daemon
// formatting a messy Go and Dart file. The daemon test is skipped, with the reason, when docker or an image is missing.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';
import { FORMATTERS, checkFormatRequest } from './format.js';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60000 });
const daemonUp = (() => { try { docker('info', '--format', '{{.ServerVersion}}'); return true; } catch { return false; } })();
const imagesPresent = daemonUp ? docker('image', 'ls', '--format', '{{.Repository}}:{{.Tag}}').split('\n') : [];
const SKIP = daemonUp ? false : 'docker info failed: no docker daemon reachable';
const missing = Object.values(FORMATTERS).map((f) => f.image).filter((i) => !imagesPresent.includes(i));

const body = (over = {}) => ({ language: 'go', path: 'main.go', text: 'package main\n', ...over });

test('every formatter names an image and the extensions it accepts', () => {
  for (const [id, f] of Object.entries(FORMATTERS)) {
    assert.ok(f.image && f.extensions.length && f.cmd.length, id);
  }
});

test('checkFormatRequest accepts a known language with a matching path', () => {
  const { formatter, text } = checkFormatRequest(body({ path: 'src/a.GO' }));
  assert.equal(formatter, FORMATTERS.go);
  assert.equal(text, 'package main\n');
});

test('checkFormatRequest rejects unknown or inherited language ids, bad paths, a wrong extension and bad text', () => {
  for (const language of ['cobol', 'constructor', '__proto__', 'python']) {
    assert.throws(() => checkFormatRequest(body({ language })), { status: 400 }, language);
  }
  for (const path of ['/abs.go', '../x.go', 'a/../b.go', '-x.go', 'a//b.go', 'main.dart', 'main', '']) {
    assert.throws(() => checkFormatRequest(body({ path })), { status: 400 }, path);
  }
  assert.throws(() => checkFormatRequest(body({ text: 12 })), { status: 400 });
  assert.throws(() => checkFormatRequest(body({ text: 'x'.repeat(1024 * 1024 + 1) })), { status: 400 });
  assert.throws(() => checkFormatRequest(body({ language: undefined })), { status: 400 });
});

describe('POST /api/projects/:id/format', () => {
  test('members may format (Viewer included), non-members get 404, bad input 400', async (t) => {
    const app = await boot();
    t.after(() => app.close());
    const owner = makeUser(app.ctx.db, 'Owner');
    const viewer = makeUser(app.ctx.db, 'Viewer');
    const stranger = makeUser(app.ctx.db, 'Stranger');
    const projectId = makeProject(app.ctx.db, owner.user.id);
    addMember(app.ctx.db, projectId, viewer.user.id, 'Viewer');
    const url = `/api/projects/${projectId}/format`;
    assert.equal((await app.api('POST', url, body(), stranger.token)).status, 404);
    assert.equal((await app.api('POST', url, { ...body(), language: 'cobol' }, viewer.token)).status, 400);
    assert.equal((await app.api('POST', url, { ...body(), path: '/x.go' }, viewer.token)).status, 400);
    assert.equal((await app.api('POST', url, body(), null)).status, 401);
    // a valid request passes the checks; without docker here the process driver cannot run gofmt, so the sandbox step fails
    assert.notEqual((await app.api('POST', url, body(), viewer.token)).status, 400);
  });
});

describe('docker sandbox: formatting', { skip: SKIP }, () => {
  async function appWithProject(t) {
    const dataDir = await mkdtemp(path.join(tmpdir(), 'kiln-fmt-'));
    await chmod(dataDir, 0o755);
    const app = await boot({ sandbox: 'docker', dataDir });
    t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
    const owner = makeUser(app.ctx.db, 'Owner');
    const projectId = makeProject(app.ctx.db, owner.user.id);
    return { app, owner, projectId, url: `/api/projects/${projectId}/format` };
  }

  // Each input is messy; each expected text is what that formatter printed when run by hand in its image.
  const CASES = [
    ['go', 'main.go', 'package main\nimport "fmt"\nfunc main(){\nx:=1\nfmt.Println( x,"a" )\n}\n', 'package main\n\nimport "fmt"\n\nfunc main() {\n\tx := 1\n\tfmt.Println(x, "a")\n}\n'],
    ['dart', 'lib/main.dart', 'void main(){print( "a" );int x=1;}\n', 'void main() {\n  print("a");\n  int x = 1;\n}\n'],
    ['swift', 'main.swift', 'import Foundation\nlet   x=1\nprint( x )\n', 'import Foundation\n\nlet x = 1\nprint(x)\n'],
    ['elixir', 'm.ex', 'def   f(x)  do\nx+1\n  end\n', 'def f(x) do\n  x + 1\nend\n'],
    ['zig', 'main.zig', 'pub fn main()void{const x:u32=1;\nprint("{}",.{x});}\n', 'pub fn main() void {\n    const x: u32 = 1;\n    print("{}", .{x});\n}\n'],
    ['crystal', 'main.cr', 'def   f(x)  \n  x+1\nend\nputs   f(1)\n', 'def f(x)\n  x + 1\nend\n\nputs f(1)\n'],
    ['nim', 'main.nim', 'proc   f(x:int):int=\n  x+1\necho  f(1)\n', 'proc f(x: int): int =\n  x+1\necho f(1)\n'],
  ];
  for (const [language, path, text, expected] of CASES) {
    test(`a messy ${language} file comes back formatted by its toolchain`, { skip: missing.includes(FORMATTERS[language].image) && `image ${FORMATTERS[language].image} not pulled`, timeout: 120000 }, async (t) => {
      const { app, owner, url } = await appWithProject(t);
      const r = await app.api('POST', url, { language, path, text }, owner.token);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.text, expected);
    });
  }

  test('code that does not parse gives 422 and no text', { skip: missing.includes(FORMATTERS.go.image) && `image ${FORMATTERS.go.image} not pulled`, timeout: 120000 }, async (t) => {
    const { app, owner, url } = await appWithProject(t);
    const r = await app.api('POST', url, { language: 'go', path: 'main.go', text: 'package main\nfunc main( {\n' }, owner.token);
    assert.equal(r.status, 422);
    assert.equal(r.data.text, undefined);
  });
});
