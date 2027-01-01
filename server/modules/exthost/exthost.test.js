import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';

const until = async (fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail('timed out'); };

test('without the desktop engine the route says where extensions work; viewers are refused', async () => {
  const t = await boot();
  try {
    const owner = makeUser(t.ctx.db, 'Alex'), viewer = makeUser(t.ctx.db, 'Morgan');
    const pid = makeProject(t.ctx.db, owner.user.id);
    addMember(t.ctx.db, pid, viewer.user.id, 'Viewer');
    assert.equal((await t.api('POST', `/api/projects/${pid}/exthost`, {}, viewer.token)).status, 403);
    assert.equal((await t.api('POST', `/api/projects/${pid}/exthost`, {}, owner.token)).status, 501);
  } finally { await t.close(); }
});

const engineDir = process.env.KILN_ENGINE_DIR;
test('real engine: starts behind a token, mirrors the project both ways, stops on close', { skip: engineDir ? false : 'set KILN_ENGINE_DIR to the unpacked engine' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-exthost-'));
  const t = await boot({ extHost: { engineDir, dataDir: join(dir, 'ext'), projectsDir: join(dir, 'projects') } });
  let url;
  try {
    const owner = makeUser(t.ctx.db, 'Alex');
    const pid = makeProject(t.ctx.db, owner.user.id);
    await t.ctx.services.sync.writeFile(pid, 'a.txt', 'one\ntwo\n');
    const r = await t.api('POST', `/api/projects/${pid}/exthost`, {}, owner.token);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    url = `http://${r.data.authority}/${r.data.quality}-${r.data.commit}/vscode-remote-resource?path=${encodeURIComponent(join(r.data.folder, 'a.txt'))}`;
    assert.equal((await fetch(url)).status, 403, 'no token, no access');
    assert.equal(await readFile(join(r.data.folder, 'a.txt'), 'utf8'), 'one\ntwo\n');
    await writeFile(join(r.data.folder, 'a.txt'), 'one\n2\n');
    await until(async () => (await t.ctx.services.sync.getProjectFiles(pid)).get('a.txt') === 'one\n2\n');
    await t.ctx.services.sync.writeFile(pid, 'b.txt', 'new');
    await until(() => existsSync(join(r.data.folder, 'b.txt')));
  } finally { await t.close(); await rm(dir, { recursive: true, force: true, maxRetries: 10 }).catch(() => {}); }
  await assert.rejects(fetch(url), 'the engine is gone');
});

test('deleting a project stops its mirror; the files stay in its folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kiln-ext-'));
  // No engine here: the route answers 503, but the project's mirror folder is made all the same.
  const t = await boot({ extHost: { engineDir: join(dir, 'no-engine'), dataDir: join(dir, 'ext'), projectsDir: join(dir, 'projects') } });
  try {
    const owner = makeUser(t.ctx.db, 'Alex');
    const pid = makeProject(t.ctx.db, owner.user.id);
    await t.ctx.services.sync.writeFile(pid, 'a.txt', 'keep me');
    assert.equal((await t.api('POST', `/api/projects/${pid}/exthost`, {}, owner.token)).status, 503);
    const { readdir } = await import('node:fs/promises');
    const folder = async () => join(dir, 'projects', (await readdir(join(dir, 'projects')))[0] ?? 'none');
    await until(async () => existsSync(join(await folder(), 'a.txt')));
    assert.equal((await t.api('DELETE', `/api/projects/${pid}`, undefined, owner.token)).status, 200);
    await t.ctx.services.sync.writeFile(pid, 'late.txt', 'x'); // loads an empty doc for the deleted project
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await readFile(join(await folder(), 'a.txt'), 'utf8'), 'keep me');
  } finally { await t.close(); await rm(dir, { recursive: true, force: true }); }
});
