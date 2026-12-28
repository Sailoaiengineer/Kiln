import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';
import { parseModelerSrc, modelerSrc, modelerImportsIn, resolveModeler } from './modeler.js';

test('a modeler src round-trips names with spaces, accents, slashes and percent signs', () => {
  for (const [project, object] of [['Chair Shop', 'Oak chair'], ['Café', 'Crème/brûlée 100%'], ['p', null]]) {
    const src = modelerSrc(project, object);
    assert.match(src, /^modeler\/[^/]+\/[^/]+$/, src);
    assert.deepEqual(parseModelerSrc(src), { project, object });
  }
  assert.equal(modelerSrc('p', null), 'modeler/p/_');
  assert.equal(parseModelerSrc('modeler/p/_').object, null);
});

test('things that are not modeler srcs parse to null', () => {
  assert.equal(parseModelerSrc('modeler/p'), null);
  assert.equal(parseModelerSrc('other/p/x'), null);
  assert.equal(parseModelerSrc('modeler/%E0%A4%A/x'), null, 'a bad escape is not an import');
  assert.equal(parseModelerSrc('modeler/a/b/c'), null);
});

test('modeler imports are found in compiled HTML, as data-src of a node or src of a model', () => {
  const html = '<div data-node="asset" data-src="modeler/Chair%20Shop/_" hidden></div><model src="modeler/Caf%C3%A9/chair"></model><img src="/x.png">';
  assert.deepEqual(modelerImportsIn(html), ['modeler/Chair%20Shop/_', 'modeler/Caf%C3%A9/chair']);
});

// Projects: owner has "Chair" (current, two models), another project "Chair" (one model), "Desk" (two models),
// and a project of someone else named "Desk" (a viewer must not see it).
async function world() {
  const t = await boot();
  const db = t.ctx.db;
  const me = makeUser(db, 'Me');
  const other = makeUser(db, 'Other');
  const current = makeProject(db, me.user.id, 'Chair');
  const second = makeProject(db, me.user.id, 'chair');
  const desk = makeProject(db, me.user.id, 'Desk');
  const theirs = makeProject(db, other.user.id, 'Desk'); // Other's project, shared with Me as a Viewer
  addMember(db, theirs, me.user.id, 'Viewer');
  const asset = (pid, name, n) => db.prepare('INSERT INTO assets (id, project_id, name, size, uploaded_by, created_at, sha256) VALUES (?,?,?,?,?,?,?)')
    .run(`a_${n}`, pid, name, 1, me.user.id, n, 'x');
  asset(current, 'oak', 1); asset(current, 'Oak (old)', 2);
  asset(second, 'lamp', 3);
  asset(desk, 'drawer', 4); asset(desk, 'top', 5);
  asset(theirs, 'secret', 6);
  return { t, me, current, second, desk, theirs };
}

test('an import names a project and a model; the current project wins and names are case-insensitive', async () => {
  const w = await world();
  try {
    const at = (project, object, currentProjectId) => resolveModeler(w.t.ctx.db, { userId: w.me.user.id, currentProjectId, project, object });
    assert.equal(at('Chair', 'Oak (old)', w.current).asset.id, 'a_2');
    assert.equal(at('CHAIR', 'oak', w.current).asset.id, 'a_1', 'names match without case');
    assert.equal(at('chair', 'oak', w.current).asset.id, 'a_1', 'the current project wins over the other Chair');
    assert.equal(at('Desk', 'top', w.desk).asset.id, 'a_5', 'the current Desk wins over the one another user shared with you');
  } finally { await w.t.close(); }
});

test('two projects of the user with the same name are an error that says so', async () => {
  const w = await world();
  try {
    assert.throws(() => resolveModeler(w.t.ctx.db, { userId: w.me.user.id, currentProjectId: w.desk, project: 'chair', object: 'lamp' }), (e) => {
      assert.equal(e.status, 409);
      assert.match(e.message, /2 projects you can open are named "chair"/);
      return true;
    });
  } finally { await w.t.close(); }
});

test('the only model is "_"; several models or none are errors that list the names', async () => {
  const w = await world();
  try {
    const at = (project, object, currentProjectId) => resolveModeler(w.t.ctx.db, { userId: w.me.user.id, currentProjectId, project, object });
    assert.equal(at('chair', null, w.second).asset.name, 'lamp');
    assert.throws(() => at('Desk', null, w.desk), (e) => e.status === 404 && /2 saved models \(drawer, top\)/.test(e.message));
    assert.throws(() => at('Desk', 'chair', w.desk), (e) => e.status === 404 && /no saved model named "chair" \(saved: drawer, top\)/.test(e.message));
  } finally { await w.t.close(); }
});

test('a project the user is not a member of, or one that does not exist, is not found', async () => {
  const w = await world();
  try {
    const at = (project, object) => resolveModeler(w.t.ctx.db, { userId: w.me.user.id, currentProjectId: w.current, project, object });
    assert.throws(() => at('nobody-has-this', 'x'), (e) => e.status === 404 && /No project named "nobody-has-this" that you can open/.test(e.message));
    const stranger = makeUser(w.t.ctx.db, 'Stranger');
    assert.throws(() => resolveModeler(w.t.ctx.db, { userId: stranger.user.id, currentProjectId: w.current, project: 'Chair', object: 'oak' }), (e) => e.status === 404);
    assert.throws(() => at('Desk', 'top', w.current), (e) => e.status === 409, 'Another user shared a Desk with you as a Viewer: two Desks are two choices');
  } finally { await w.t.close(); }
});

test('removing a membership takes the project out of the choices at once', async () => {
  const w = await world();
  try {
    w.t.ctx.db.prepare('DELETE FROM members WHERE project_id = ? AND user_id = ?').run(w.second, w.me.user.id);
    assert.equal(resolveModeler(w.t.ctx.db, { userId: w.me.user.id, currentProjectId: w.desk, project: 'chair', object: 'oak' }).projectId, w.current);
  } finally { await w.t.close(); }
});

test('an uploaded file is found without its .glb, and an exact name wins over it', () => {
  const rows = [{ id: 'a1', name: 'chair.glb' }];
  const db = { prepare: (sql) => ({ all: () => (sql.includes('FROM projects') ? [{ id: 'p1', name: 'shop' }] : rows) }) };
  const find = () => resolveModeler(db, { userId: 'u', currentProjectId: 'p1', project: 'shop', object: 'chair' }).asset.id;
  assert.equal(find(), 'a1');
  rows.push({ id: 'a2', name: 'chair' });
  assert.equal(find(), 'a2');
});
