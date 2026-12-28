// The model viewer page and `import from modeler` inside a preview capability: who may get which GLB, and when.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';

const GLB = Buffer.from('glTF-test-bytes-that-are-not-parsed-here');

async function setup(t) {
  const app = await boot();
  t.after(() => app.close());
  app.ctx.services.sync = { getProjectFiles: async () => new Map([['lamp.model.js', 'export default () => null']]) };
  const db = app.ctx.db;
  const owner = makeUser(db, 'Owner');
  const member = makeUser(db, 'Member');
  const here = makeProject(db, owner.user.id, 'Lamps');
  const shop = makeProject(db, owner.user.id, 'Chair Shop');
  addMember(db, here, member.user.id, 'Editor');
  addMember(db, shop, member.user.id, 'Viewer');
  const dir = join(app.ctx.config.dataDir, 'assets');
  await mkdir(dir, { recursive: true });
  const asset = async (id, pid, name) => {
    db.prepare('INSERT INTO assets (id, project_id, name, size, uploaded_by, created_at, sha256) VALUES (?,?,?,?,?,?,?)')
      .run(id, pid, name, GLB.length, owner.user.id, Date.now(), 'x');
    await writeFile(join(dir, id + '.glb'), GLB);
  };
  await asset('a_oak', shop, 'Oak/chair 100%');
  await asset('a_lamp', here, 'lamp');
  const mint = async (who) => {
    const r = await app.api('POST', `/api/preview/${here}`, {}, who.token);
    assert.equal(r.status, 200);
    return r.data.url;
  };
  return { app, db, here, shop, owner, member, mint };
}

test('the model viewer page loads three and the engine through the import map and sends nothing unless asked', async (t) => {
  const s = await setup(t);
  const url = await s.mint(s.owner);
  const r = await fetch(s.app.base + url + '__model/');
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /<script type="importmap">/);
  assert.match(html, /"three":"\/preview\/[\w-]+\/__reel\/three\.js"/);
  assert.match(html, /"kiln-model":"\/preview\/[\w-]+\/__reel\/kiln-model\.js"/);
  assert.match(html, /<script type="module">/);
  assert.equal(r.headers.get('content-security-policy').startsWith('sandbox allow-scripts'), true);
});

test('a modeler import is served as a GLB with CORS, to a member of the page project and of the other project', async (t) => {
  const s = await setup(t);
  const url = await s.mint(s.member); // Member is an Editor here and a Viewer of the shop
  const enc = encodeURIComponent;
  const r = await fetch(`${s.app.base}${url}modeler/${enc('Chair Shop')}/${enc('Oak/chair 100%')}`);
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(r.headers.get('content-type'), 'model/gltf-binary');
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), GLB);
  const nested = await fetch(`${s.app.base}${url}site/pages/modeler/Lamps/lamp`); // from a page in a folder
  assert.equal(nested.status, 200);
  const own = await fetch(`${s.app.base}${url}modeler/Lamps/_`);
  assert.equal(own.status, 200, 'the current project wins, and _ is its only model');
});

test('the import is refused when the user cannot open the project now, and the page says why', async (t) => {
  const s = await setup(t);
  const url = await s.mint(s.member);
  s.db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(s.shop, s.member.user.id);
  const gone = await fetch(`${s.app.base}${url}modeler/Chair%20Shop/_`);
  assert.equal(gone.status, 404);
  assert.match(await gone.text(), /No project named "Chair Shop" that you can open/);
  const nomodel = await fetch(`${s.app.base}${url}modeler/Lamps/nope`);
  assert.equal(nomodel.status, 404);
  assert.match(await nomodel.text(), /no saved model named "nope" \(saved: lamp\)/);
});

test('losing membership of the page project stops its imports at once', async (t) => {
  const s = await setup(t);
  const url = await s.mint(s.owner);
  s.db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(s.here, s.owner.user.id);
  assert.equal((await fetch(`${s.app.base}${url}modeler/Chair%20Shop/_`)).status, 404, 'the capability belongs to the page project, which the user has left');
});

test('paths that only look like imports are not served as GLB', async (t) => {
  const s = await setup(t);
  const url = await s.mint(s.owner);
  assert.equal((await fetch(`${s.app.base}${url}modeler/Lamps`)).status, 404);
  assert.notEqual((await fetch(`${s.app.base}${url}modeler/%E0%A4%A/_`)).status, 200, 'a bad escape is refused by the router');
});
