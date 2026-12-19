import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember } from '../../test/helpers.js';

async function setup() {
  const t = await boot();
  const db = t.ctx.db;
  const owner = makeUser(db, 'Alex');
  const editor = makeUser(db, 'Jamie');
  const viewer = makeUser(db, 'Morgan');
  const pid = makeProject(db, owner.user.id);
  addMember(db, pid, editor.user.id, 'Editor');
  addMember(db, pid, viewer.user.id, 'Viewer');
  await t.ctx.services.sync.writeFile(pid, 'data.json', '{"a":1}\n');
  return { t, api: t.api, pid, owner, editor, viewer, close: t.close };
}

test('catalog & built-in lifecycle: list, search, install/toggle/uninstall, and core kiln.ai protection', async () => {
  const s = await setup();
  try {
    const cat = await s.api('GET', '/api/extensions/catalog?q=todo', undefined, s.viewer.token);
    assert.equal(cat.status, 200);
    assert.equal(cat.data.extensions.length, 1);
    assert.equal(cat.data.extensions[0].id, 'kiln.todo-tree');
    assert.match(cat.data.csp, /connect-src 'none'/);

    // Viewer cannot install built-in
    const vDeny = await s.api('POST', `/api/projects/${s.pid}/extensions/install`, { id: 'kiln.todo-tree' }, s.viewer.token);
    assert.equal(vDeny.status, 403);

    // Editor can install, disable, and uninstall built-in
    const inst = await s.api('POST', `/api/projects/${s.pid}/extensions/install`, { id: 'kiln.todo-tree' }, s.editor.token);
    assert.equal(inst.status, 200);

    const list1 = await s.api('GET', `/api/projects/${s.pid}/extensions`, undefined, s.viewer.token);
    const todo = list1.data.extensions.find((e) => e.id === 'kiln.todo-tree');
    assert.equal(todo.installed, true);
    assert.equal(todo.enabled, true);

    const bundle = await s.api('GET', `/api/projects/${s.pid}/extensions/kiln.todo-tree/bundle`, undefined, s.viewer.token);
    assert.equal(bundle.status, 200);
    assert.match(bundle.data.code, /kiln\.onActivate/);
    assert.match(bundle.data.csp, /connect-src 'none'/);

    // Cannot uninstall core kiln.ai
    const delAi = await s.api('DELETE', `/api/projects/${s.pid}/extensions/kiln.ai`, undefined, s.owner.token);
    assert.equal(delAi.status, 400);

    // Can disable & uninstall built-in
    const off = await s.api('PATCH', `/api/projects/${s.pid}/extensions/kiln.todo-tree`, { enabled: false }, s.editor.token);
    assert.equal(off.data.enabled, false);
    const del = await s.api('DELETE', `/api/projects/${s.pid}/extensions/kiln.todo-tree`, undefined, s.editor.token);
    assert.equal(del.status, 200);
  } finally {
    await s.close();
  }
});

test('custom extensions: Admin+ gate, manifest/permission/namespace/size validation, and CSP', async () => {
  const s = await setup();
  try {
    const validCustom = {
      id: 'acme.hello',
      name: 'Hello World',
      version: '1.0.0',
      description: 'Greets the workspace',
      permissions: ['files:read', 'ui:panel'],
      code: 'kiln.onActivate(() => kiln.ui.render("<div>Hello</div>"));',
    };

    // Editor cannot upload custom extension
    const eDeny = await s.api('POST', `/api/projects/${s.pid}/extensions/install`, validCustom, s.editor.token);
    assert.equal(eDeny.status, 403);

    // Reject reserved kiln.* namespace
    const badNs = await s.api('POST', `/api/projects/${s.pid}/extensions/install`, { ...validCustom, id: 'kiln.evil' }, s.owner.token);
    assert.equal(badNs.status, 400);

    // Reject unknown/privileged permission
    const badPerm = await s.api('POST', `/api/projects/${s.pid}/extensions/install`, { ...validCustom, permissions: ['shell:exec'] }, s.owner.token);
    assert.equal(badPerm.status, 400);

    // Reject oversized code (> 256 KB)
    const big = await s.api('POST', `/api/projects/${s.pid}/extensions/install`, { ...validCustom, code: 'a'.repeat(260 * 1024) }, s.owner.token);
    assert.equal(big.status, 400);

    // Owner/Admin succeeds
    const ok = await s.api('POST', `/api/projects/${s.pid}/extensions/install`, validCustom, s.owner.token);
    assert.equal(ok.status, 200);
    assert.match(ok.data.csp, /connect-src 'none'/);

    // Editor cannot disable or delete custom extension
    const ePatch = await s.api('PATCH', `/api/projects/${s.pid}/extensions/acme.hello`, { enabled: false }, s.editor.token);
    assert.equal(ePatch.status, 403);
    const eDel = await s.api('DELETE', `/api/projects/${s.pid}/extensions/acme.hello`, undefined, s.editor.token);
    assert.equal(eDel.status, 403);
  } finally {
    await s.close();
  }
});

test('files:write bridge: enforces installed+enabled+permission, legal path, and records Version History snapshot', async () => {
  const s = await setup();
  try {
    // Install read-only todo-tree and write-capable json-tools
    await s.api('POST', `/api/projects/${s.pid}/extensions/install`, { id: 'kiln.todo-tree' }, s.editor.token);
    await s.api('POST', `/api/projects/${s.pid}/extensions/install`, { id: 'kiln.json-tools' }, s.editor.token);

    // Read-only extension blocked from writing
    const noPerm = await s.api('POST', `/api/projects/${s.pid}/extensions/kiln.todo-tree/write`, {
      path: 'data.json', content: '{}',
    }, s.editor.token);
    assert.equal(noPerm.status, 403);

    // Illegal path blocked
    const badPath = await s.api('POST', `/api/projects/${s.pid}/extensions/kiln.json-tools/write`, {
      path: '../escape.json', content: '{}',
    }, s.editor.token);
    assert.equal(badPath.status, 400);

    // Valid write succeeds and snapshots Version History
    const w = await s.api('POST', `/api/projects/${s.pid}/extensions/kiln.json-tools/write`, {
      path: 'data.json', content: '{\n  "a": 1\n}\n',
    }, s.editor.token);
    assert.equal(w.status, 200);
    assert.ok(w.data.beforeVersionId);
    assert.ok(w.data.afterVersionId);

    const files = await s.t.ctx.services.sync.getProjectFiles(s.pid);
    assert.equal(files.get('data.json'), '{\n  "a": 1\n}\n');
  } finally {
    await s.close();
  }
});
