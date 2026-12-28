import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, makeUser, makeProject, addMember, wsClient } from '../../test/helpers.js';
import { connectY } from '../../test/yclient.js';
import { sha256 } from '../../lib/access.js';
const DAY = 86400000;
// Key sets of the v1 prototype's fake data (src/data.js, now removed): the UI still reads these shapes.
const SHAPE = {
  user: ['color', 'email', 'id', 'name', 'online', 'role', 'title'],
  project: ['desc', 'icon', 'id', 'members', 'name', 'online', 'personal', 'role'],
  activity: ['who', 'time', 'text', 'sub'],
  notification: ['id', 'type', 'icon', 'text', 'time'],
};

// Owner, Admin, Editor, Viewer and an outsider on one project "demo". Roles here are the starting roles.
function fixture(t) {
  const people = {};
  for (const [role, name] of [['Owner', 'Olga Owner'], ['Admin', 'Adam Admin'], ['Editor', 'Ed Editor'], ['Viewer', 'Vi Viewer'], ['Outsider', 'Out Sider']]) {
    people[role] = makeUser(t.ctx.db, name);
  }
  const pid = makeProject(t.ctx.db, people.Owner.user.id, 'demo');
  for (const role of ['Admin', 'Editor', 'Viewer']) addMember(t.ctx.db, pid, people[role].user.id, role);
  return {
    pid, people,
    id: (role) => people[role].user.id,
    tok: (role) => people[role].token,
    url: (suffix = '') => `/api/projects/${pid}${suffix}`,
    call: (role, method, path, body) => t.api(method, path, body, people[role].token),
    roleOf: (userId) => t.ctx.db.prepare('SELECT role FROM members WHERE project_id = ? AND user_id = ?').get(pid, userId)?.role ?? null,
  };
}

// Polls a server-side condition, used to know that a closed socket has been processed.
async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const CLOCK = /^\d{1,2}:\d{2} (AM|PM)$/;

test('creating a project makes the creator Owner, seeds starter files, and validates input', async () => {
  const t = await boot();
  try {
    const { user, token } = makeUser(t.ctx.db, 'Olga');
    const res = await t.api('POST', '/api/projects', { name: 'kiln-app', description: 'Demo', icon: 'box' }, token);
    assert.equal(res.status, 200);
    assert.equal(res.data.role, 'Owner');
    assert.deepEqual(res.data.members, [user.id]);
    assert.equal(res.data.online, 0);
    const files = await t.ctx.services.sync.getProjectFiles(res.data.id);
    assert.deepEqual([...files.keys()].sort(), ['README.md', 'app.js', 'index.html', 'main.py', 'style.css']);
    assert.match(files.get('main.py'), /input\(/);
    assert.match(files.get('README.md'), /^# kiln-app\n\nDemo\n$/);
    assert.deepEqual((await t.api('GET', '/api/projects', undefined, token)).data.map((p) => [p.name, p.role]), [['kiln-app', 'Owner']]);
    for (const body of [{ name: '' }, { name: 'has space' }, { name: '-lead' }, { name: 'x'.repeat(61) }, { name: 'ok', icon: 'Bad Icon' }]) {
      assert.equal((await t.api('POST', '/api/projects', body, token)).status, 400, JSON.stringify(body));
    }
    const renamed = await t.api('PATCH', `/api/projects/${res.data.id}`, { name: 'renamed', description: '' }, token);
    assert.equal(renamed.data.name, 'renamed');
    assert.equal(renamed.data.description, '');
    assert.equal((await t.api('PATCH', `/api/projects/${res.data.id}`, { name: 'no good' }, token)).status, 400);
  } finally { await t.close(); }
});

test('role matrix: each project endpoint answers by role, non-members get 404, anonymous gets 401', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const ROLES = ['Owner', 'Admin', 'Editor', 'Viewer', 'Outsider'];
    const cases = [
      ['GET', '', undefined, [200, 200, 200, 200, 404]],
      ['PATCH', '', { description: 'Matrix' }, [200, 200, 403, 403, 404]],
      ['GET', '/members', undefined, [200, 200, 200, 200, 404]],
      ['GET', '/activity', undefined, [200, 200, 200, 200, 404]],
      ['GET', '/invites', undefined, [200, 200, 403, 403, 404]],
      ['POST', '/invites', { role: 'Viewer' }, [200, 200, 403, 403, 404]],
      ['PATCH', `/members/${f.id('Viewer')}`, { role: 'Viewer' }, [200, 200, 403, 403, 404]],
    ];
    for (const [method, suffix, body, expected] of cases) {
      for (const [i, role] of ROLES.entries()) {
        const res = await f.call(role, method, f.url(suffix), body);
        assert.equal(res.status, expected[i], `${method} ${suffix || '/'} as ${role}`);
      }
    }
    assert.equal((await t.api('GET', f.url())).status, 401);
  } finally { await t.close(); }
});

test('only the Owner deletes a project; deleting removes members and their access', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    for (const role of ['Admin', 'Editor', 'Viewer']) assert.equal((await f.call(role, 'DELETE', f.url())).status, 403, role);
    assert.equal((await f.call('Outsider', 'DELETE', f.url())).status, 404);
    assert.equal((await f.call('Owner', 'DELETE', f.url())).status, 200);
    assert.equal((await f.call('Owner', 'GET', f.url())).status, 404);
    assert.equal(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM members WHERE project_id = ?').get(f.pid).n, 0);
  } finally { await t.close(); }
});

test('members: Admins manage Editors and Viewers, only the Owner grants or removes Admin, the Owner is never demoted or removed', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const patch = (role, target, body) => f.call(role, 'PATCH', f.url(`/members/${f.id(target)}`), body);
    const del = (role, target) => f.call(role, 'DELETE', f.url(`/members/${f.id(target)}`));

    assert.equal((await patch('Admin', 'Viewer', { role: 'Admin' })).status, 403, 'Admin cannot grant Admin');
    assert.equal((await patch('Admin', 'Editor', { role: 'Viewer' })).status, 200, 'Admin demotes an Editor');
    assert.equal(f.roleOf(f.id('Editor')), 'Viewer');
    assert.equal((await patch('Admin', 'Admin', { role: 'Editor' })).status, 403, 'Admin cannot demote self');
    assert.equal((await patch('Admin', 'Owner', { role: 'Viewer' })).status, 403, 'nobody demotes the Owner');
    assert.equal((await patch('Owner', 'Owner', { role: 'Admin' })).status, 403, 'the Owner cannot demote self');
    assert.equal((await patch('Owner', 'Viewer', { role: 'Owner' })).status, 400, 'Owner is only set by transfer');
    assert.equal((await patch('Owner', 'Viewer', { role: 'Admin' })).status, 200, 'Owner grants Admin');
    assert.equal(f.roleOf(f.id('Viewer')), 'Admin');
    assert.equal((await del('Admin', 'Viewer')).status, 403, 'Admin cannot remove another Admin');
    assert.equal((await patch('Owner', 'Viewer', { role: 'Editor' })).status, 200, 'Owner demotes an Admin');

    assert.equal((await del('Admin', 'Owner')).status, 403, 'nobody removes the Owner');
    assert.equal((await del('Owner', 'Owner')).status, 403, 'the Owner must transfer before leaving');
    assert.equal((await del('Viewer', 'Admin')).status, 403, 'an Editor cannot remove an Admin');
    assert.equal((await del('Admin', 'Editor')).status, 200, 'Admin removes a Viewer');
    assert.equal(f.roleOf(f.id('Editor')), null);
    assert.equal((await del('Owner', 'Admin')).status, 200, 'Owner removes an Admin');
    assert.equal(f.roleOf(f.id('Admin')), null);

    assert.equal((await f.call('Outsider', 'DELETE', f.url(`/members/${f.id('Outsider')}`))).status, 404, 'non-members cannot leave');
    assert.equal((await f.call('Viewer', 'DELETE', f.url(`/members/${f.id('Viewer')}`))).status, 200, 'an Editor leaves');
    assert.deepEqual((await f.call('Owner', 'GET', f.url('/members'))).data.map((m) => m.id), [f.id('Owner')]);
  } finally { await t.close(); }
});

test('transfer: target becomes Owner, old Owner becomes Admin, only the Owner may transfer', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const body = { userId: f.id('Editor') };
    assert.equal((await f.call('Admin', 'POST', f.url('/transfer'), body)).status, 403);
    assert.equal((await f.call('Outsider', 'POST', f.url('/transfer'), body)).status, 404);
    assert.equal((await f.call('Owner', 'POST', f.url('/transfer'), { userId: f.id('Owner') })).status, 400);
    assert.equal((await f.call('Owner', 'POST', f.url('/transfer'), { userId: f.people.Outsider.user.id })).status, 404);
    assert.equal((await f.call('Owner', 'POST', f.url('/transfer'), body)).status, 200);
    assert.equal(f.roleOf(f.id('Editor')), 'Owner');
    assert.equal(f.roleOf(f.id('Owner')), 'Admin');
    assert.equal(t.ctx.db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(f.pid).owner_id, f.id('Editor'));
    assert.equal((await f.call('Owner', 'POST', f.url('/transfer'), { userId: f.id('Admin') })).status, 403, 'the old Owner no longer transfers');
    assert.ok((await f.call('Editor', 'GET', '/api/notifications')).data.some((n) => n.text === 'You are now the Owner of demo'));
  } finally { await t.close(); }
});

test('invites: admin-only roles, token stored hashed, accept rules, maxUses, expiry and revocation', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const { db } = t.ctx;
    assert.equal((await f.call('Admin', 'POST', f.url('/invites'), { role: 'Admin' })).status, 403, 'Admin cannot invite Admin');
    assert.equal((await f.call('Owner', 'POST', f.url('/invites'), { role: 'Owner' })).status, 400, 'never Owner');

    const created = await f.call('Admin', 'POST', f.url('/invites'), { role: 'Editor', email: 'casey@studio.io' });
    assert.equal(created.status, 200);
    const { token, url, maxUses, role } = created.data;
    assert.equal(role, 'Editor');
    assert.equal(maxUses, null, 'no use limit by default');
    assert.equal(url,`${t.ctx.config.publicUrl}/#invite=${token}`);
    assert.deepEqual(db.prepare('SELECT token_hash FROM invites').all().map((r) => r.token_hash), [sha256(token)]);
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM invites').all()).includes(token), 'raw token is not stored');
    const list = (await f.call('Admin', 'GET', f.url('/invites'))).data;
    assert.equal(list.length, 1);
    assert.equal(list[0].status, 'active');
    assert.ok(!('token' in list[0]) && !JSON.stringify(list).includes(token), 'listing never returns the token');
    for (const bad of [{ maxUses: 0 }, { maxUses: 51 }, { maxUses: 1.5 }, { days: 0 }, { days: 31 }, { email: 'nope' }]) {
      assert.equal((await f.call('Admin', 'POST', f.url('/invites'), bad)).status, 400, JSON.stringify(bad));
    }

    assert.deepEqual((await t.api('GET', `/api/invites/${token}`)).data, { projectName: 'demo', role: 'Editor', inviter: 'Adam Admin' });
    assert.equal((await t.api('GET', '/api/invites/not-a-token')).status, 404);
    assert.equal((await t.api('POST', `/api/invites/${token}/accept`, {})).status, 401, 'accept needs sign-in');

    const newcomer = makeUser(db, 'New Person');
    assert.deepEqual((await t.api('POST', `/api/invites/${token}/accept`, {}, newcomer.token)).data, { projectId: f.pid, role: 'Editor' });
    assert.equal(f.roleOf(newcomer.user.id), 'Editor');
    assert.equal((await t.api('POST', `/api/invites/${token}/accept`, {}, newcomer.token)).status, 200, 'accepting twice is harmless');
    assert.equal(db.prepare('SELECT uses FROM invites WHERE token_hash = ?').get(sha256(token)).uses, 1, 'a repeat accept uses no slot');

    const viewerInvite = await f.call('Admin', 'POST', f.url('/invites'), { role: 'Viewer' });
    assert.equal((await t.api('POST', `/api/invites/${viewerInvite.data.token}/accept`, {}, f.tok('Editor'))).data.role, 'Editor', 'an Editor keeps the higher role');
    const adminInvite = await f.call('Owner', 'POST', f.url('/invites'), { role: 'Admin' });
    assert.equal((await t.api('POST', `/api/invites/${adminInvite.data.token}/accept`, {}, f.tok('Viewer'))).data.role, 'Admin', 'a Viewer is upgraded');
    assert.equal(f.roleOf(f.id('Viewer')), 'Admin');

    const once = await f.call('Admin', 'POST', f.url('/invites'), { maxUses: 1 });
    assert.equal((await t.api('POST', `/api/invites/${once.data.token}/accept`, {}, makeUser(db, 'First').token)).status, 200);
    assert.equal((await t.api('POST', `/api/invites/${once.data.token}/accept`, {}, makeUser(db, 'Second').token)).status, 410);
    assert.equal((await t.api('GET', `/api/invites/${once.data.token}`)).status, 410);

    const old = await f.call('Admin', 'POST', f.url('/invites'), { days: 1 });
    db.prepare('UPDATE invites SET expires_at = ? WHERE id = ?').run(Date.now() - 1, old.data.id);
    assert.equal((await t.api('POST', `/api/invites/${old.data.token}/accept`, {}, makeUser(db, 'Late').token)).status, 410);
    assert.equal((await t.api('GET', `/api/invites/${old.data.token}`)).status, 410);

    const live = await f.call('Admin', 'POST', f.url('/invites'), {});
    assert.equal((await f.call('Editor', 'DELETE', f.url(`/invites/${live.data.id}`))).status, 403);
    assert.equal((await f.call('Admin', 'DELETE', f.url('/invites/i_missing'))).status, 404);
    assert.equal((await f.call('Admin', 'DELETE', f.url(`/invites/${live.data.id}`))).status, 200);
    const revoked = await t.api('POST', `/api/invites/${live.data.token}/accept`, {}, makeUser(db, 'Too Late').token);
    assert.equal(revoked.status, 410);
    assert.match(revoked.data.error, /revoked/);

    const statuses = (await f.call('Admin', 'GET', f.url('/invites'))).data.map((i) => i.status);
    assert.deepEqual([...new Set(statuses)].sort(), ['active', 'expired', 'revoked', 'used up']);
  } finally { await t.close(); }
});

test('activity and notifications: logged for joins and role changes, read marks clear unread', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    assert.equal((await f.call('Owner', 'PATCH', f.url(`/members/${f.id('Viewer')}`), { role: 'Editor' })).status, 200);
    const change = (await f.call('Owner', 'GET', f.url('/activity'))).data.find((a) => a.text === 'Changed a member role');
    assert.equal(change.who, f.id('Owner'));
    assert.equal(change.sub, 'Vi Viewer: Viewer to Editor');
    assert.match(change.time, CLOCK);
    assert.equal(typeof change.at, 'number');

    const notes = (await f.call('Viewer', 'GET', '/api/notifications')).data;
    assert.equal(notes.length, 1);
    assert.equal(notes[0].text, 'Your role in demo is now Editor');
    assert.equal(notes[0].read, false);
    assert.equal(notes[0].type, 'member');
    assert.match(notes[0].time, /^\d+[mhd]$/);
    assert.equal((await f.call('Viewer', 'POST', '/api/notifications/read', {})).status, 200);
    assert.equal((await f.call('Viewer', 'GET', '/api/notifications')).data[0].read, true);
    assert.equal((await f.call('Viewer', 'POST', '/api/notifications/read', { ids: 'x' })).status, 400);

    const invite = await f.call('Admin', 'POST', f.url('/invites'), { role: 'Editor' });
    await t.api('POST', `/api/invites/${invite.data.token}/accept`, {}, makeUser(t.ctx.db, 'Newbie').token);
    const inviterNote = (await f.call('Admin', 'GET', '/api/notifications')).data.find((n) => n.text === 'Newbie joined demo as Editor');
    assert.equal(inviterNote.type, 'invite', 'inviter is told');
    const joined = (await f.call('Owner', 'GET', f.url('/activity'))).data.find((a) => a.text === 'Joined the project');
    assert.equal(joined.sub, 'Newbie: Editor');
  } finally { await t.close(); }
});

test('presence: join and leave broadcast, two tabs count once, closing one tab keeps the user online', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const ownerId = f.id('Owner'), editorId = f.id('Editor');
    const join = { t: 'presence.join', projectId: f.pid };
    const tab1 = wsClient(t.port, f.tok('Owner')); await tab1.opened;
    assert.deepEqual((await tab1.request(join)).online, [ownerId]);
    await tab1.next((m) => m.t === 'presence.update' && m.online.length === 1);

    const editor = wsClient(t.port, f.tok('Editor')); await editor.opened;
    assert.deepEqual((await editor.request(join)).online.sort(), [editorId, ownerId].sort());
    assert.deepEqual((await tab1.next((m) => m.t === 'presence.update' && m.online.includes(editorId))).online.sort(), [editorId, ownerId].sort());

    const tab2 = wsClient(t.port, f.tok('Owner')); await tab2.opened;
    assert.deepEqual((await tab2.request(join)).online.sort(), [editorId, ownerId].sort(), 'two tabs of one user count once');

    const outsider = wsClient(t.port, f.tok('Outsider')); await outsider.opened;
    const refused = await outsider.request(join);
    assert.equal(refused.t, 'presence.join.error');
    assert.equal(refused.status, 404);
    assert.equal((await f.call('Owner', 'GET', f.url())).data.online, 2);

    const before = t.ctx.hub.clients.size;
    tab1.close();
    await until(() => t.ctx.hub.clients.size === before - 1);
    assert.equal((await f.call('Owner', 'GET', f.url())).data.online, 2, 'still online in the second tab');

    tab2.close();
    await until(() => t.ctx.hub.clients.size === before - 2);
    assert.deepEqual((await editor.next((m) => m.t === 'presence.update' && !m.online.includes(ownerId))).online, [editorId]);
    assert.equal((await f.call('Owner', 'GET', f.url())).data.online, 1);

    assert.equal((await editor.request({ t: 'presence.leave', projectId: f.pid })).projectId, f.pid);
    assert.equal((await f.call('Owner', 'GET', f.url())).data.online, 0);
    editor.close(); outsider.close();
  } finally { await t.close(); }
});

test('member changes push project.member, notifications, and presence removal over WS', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const viId = f.id('Viewer');
    const owner = wsClient(t.port, f.tok('Owner')); await owner.opened;
    const vi = wsClient(t.port, f.tok('Viewer')); await vi.opened;
    await owner.request({ t: 'presence.join', projectId: f.pid });
    await owner.next((m) => m.t === 'presence.update' && m.online.length === 1);
    await vi.request({ t: 'presence.join', projectId: f.pid });
    await owner.next((m) => m.t === 'presence.update' && m.online.length === 2);

    assert.equal((await f.call('Owner', 'PATCH', f.url(`/members/${viId}`), { role: 'Editor' })).status, 200);
    const change = await owner.next((m) => m.t === 'project.member' && m.userId === viId);
    assert.deepEqual([change.projectId, change.role], [f.pid, 'Editor']);
    const note = await vi.next((m) => m.t === 'notification');
    assert.equal(note.text, 'Your role in demo is now Editor');
    assert.equal(note.read, false);

    assert.equal((await f.call('Owner', 'DELETE', f.url(`/members/${viId}`))).status, 200);
    assert.equal((await vi.next((m) => m.t === 'project.member' && m.userId === viId && m.role === null)).userId, viId);
    assert.match((await vi.next((m) => m.t === 'notification')).text, /removed from demo/);
    assert.deepEqual((await owner.next((m) => m.t === 'presence.update' && !m.online.includes(viId))).online, [f.id('Owner')]);
    owner.close(); vi.close();
  } finally { await t.close(); }
});

test('bootstrap: v1 UI shapes, roles scoped to the project, activity authors who left stay resolvable', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    assert.equal((await f.call('Owner', 'PATCH', f.url(`/members/${f.id('Viewer')}`), { role: 'Editor' })).status, 200);
    const res = await f.call('Owner', 'GET', `/api/bootstrap?project=${f.pid}`);
    assert.equal(res.status, 200);
    const b = res.data;
    assert.deepEqual(Object.keys(b).sort(), ['activity', 'me', 'notifications', 'projects', 'teams', 'users']);
    assert.equal(b.me, f.id('Owner'));
    assert.deepEqual(b.teams, []);

    assert.deepEqual(Object.keys(b.users[f.id('Owner')]).sort(), SHAPE.user);
    assert.equal(b.users[f.id('Owner')].role, 'Owner');
    assert.equal(b.users[f.id('Admin')].role, 'Admin');
    assert.equal(b.users[f.id('Viewer')].role, 'Editor');
    assert.equal(b.users[f.id('Owner')].online, false);
    assert.equal(b.users[f.id('Outsider')], undefined);

    assert.deepEqual(Object.keys(b.projects[0]).sort(), SHAPE.project);
    assert.equal(b.projects[0].desc, '');
    assert.equal(b.projects[0].role, 'Owner');
    assert.deepEqual(b.projects[0].members.sort(), [f.id('Owner'), f.id('Admin'), f.id('Editor'), f.id('Viewer')].sort());

    assert.deepEqual(Object.keys(b.activity[0]).sort(), ['at', 'sub', 'text', 'time', 'who']);
    for (const k of SHAPE.activity) assert.ok(k in b.activity[0], k);
    assert.match(b.activity[0].time, CLOCK);

    const viewerBoot = (await f.call('Viewer', 'GET', '/api/bootstrap')).data;
    for (const k of SHAPE.notification) assert.ok(k in viewerBoot.notifications[0], k);
    assert.equal(viewerBoot.notifications[0].type, 'member');
    assert.equal(viewerBoot.users[f.id('Viewer')].role, 'Editor', 'without a project, the highest role across my projects');

    assert.equal((await f.call('Outsider', 'GET', `/api/bootstrap?project=${f.pid}`)).status, 404);

    assert.equal((await f.call('Viewer', 'DELETE', f.url(`/members/${f.id('Viewer')}`))).status, 200);
    const after = (await f.call('Owner', 'GET', `/api/bootstrap?project=${f.pid}`)).data;
    assert.ok(after.activity.some((a) => a.who === f.id('Viewer') && a.text === 'Left the project'));
    assert.equal(after.users[f.id('Viewer')].role, null);
    assert.equal(after.users[f.id('Viewer')].name, 'Vi Viewer');
    assert.equal(after.users[f.id('Viewer')].email, '', 'a former member\'s email is not served to the members who remain');
  } finally { await t.close(); }
});

test('removing a member closes their open Yjs socket with 4403, and leaving does too', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const docName = `project:${f.pid}`;
    const editor = connectY(t.port, f.tok('Editor'), docName);
    await editor.synced;
    const editorClosed = new Promise((resolve) => editor.ws.once('close', resolve));
    assert.equal((await f.call('Owner', 'DELETE', f.url(`/members/${f.id('Editor')}`))).status, 200);
    assert.equal(await editorClosed, 4403);

    const viewer = connectY(t.port, f.tok('Viewer'), docName);
    await viewer.synced;
    const viewerClosed = new Promise((resolve) => viewer.ws.once('close', resolve));
    assert.equal((await f.call('Viewer', 'DELETE', f.url(`/members/${f.id('Viewer')}`))).status, 200);
    assert.equal(await viewerClosed, 4403);
  } finally { await t.close(); }
});

test('lifecycle hooks fire after removal, leave and deletion; a failing hook does not fail the request', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const removed = [], deleted = [], revoked = [];
    t.ctx.services.projects.onMemberRemoved((pid, uid) => removed.push([pid, uid]));
    t.ctx.services.projects.onMemberRemoved(() => { throw new Error('a module hook failed'); });
    t.ctx.services.projects.onProjectDeleted((pid) => deleted.push(pid));
    t.ctx.services.chatRealtime = { revoke: (uid, pid) => revoked.push([uid, pid]) };

    assert.equal((await f.call('Owner', 'PATCH', f.url(`/members/${f.id('Viewer')}`), { role: 'Editor' })).status, 200);
    assert.deepEqual(removed, [], 'a role change is not a removal');
    assert.deepEqual(revoked, []);

    assert.equal((await f.call('Owner', 'DELETE', f.url(`/members/${f.id('Viewer')}`))).status, 200, 'a throwing hook does not fail the removal');
    assert.equal(f.roleOf(f.id('Viewer')), null);
    assert.deepEqual(removed, [[f.pid, f.id('Viewer')]]);
    assert.deepEqual(revoked, [[f.id('Viewer'), f.pid]]);

    assert.equal((await f.call('Editor', 'DELETE', f.url(`/members/${f.id('Editor')}`))).status, 200, 'self-leave');
    assert.deepEqual(removed.at(-1), [f.pid, f.id('Editor')]);
    assert.equal(revoked.length, 2);

    assert.deepEqual(deleted, []);
    assert.equal((await f.call('Owner', 'DELETE', f.url())).status, 200);
    assert.deepEqual(deleted, [f.pid]);
  } finally { await t.close(); }
});

// Adds users to a project until it has n members (the test owns the roster, so the cap is exercised directly).
function fillTo(t, pid, n) {
  const count = () => t.ctx.db.prepare('SELECT COUNT(*) AS n FROM members WHERE project_id = ?').get(pid).n;
  while (count() < n) addMember(t.ctx.db, pid, makeUser(t.ctx.db, `Member ${count()}`).user.id, 'Viewer');
  return count();
}

// Counts the SQL statements a block of code prepares on the app's database.
async function queriesDuring(t, fn) {
  const { db } = t.ctx;
  const real = db.prepare;
  let n = 0;
  db.prepare = (...a) => { n++; return real.apply(db, a); };
  try { await fn(); } finally { delete db.prepare; }
  return n;
}

test('the default cap is 50 members: the 50th joins, the 51st is refused with 409 naming the limit', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    assert.equal(fillTo(t, f.pid, 49), 49);
    const inv = (await f.call('Admin', 'POST', f.url('/invites'), { role: 'Viewer', maxUses: 5 })).data;
    const fiftieth = makeUser(t.ctx.db, 'Fiftieth');
    assert.equal((await t.api('POST', `/api/invites/${inv.token}/accept`, {}, fiftieth.token)).status, 200);
    assert.equal(f.roleOf(fiftieth.user.id), 'Viewer');

    const fiftyFirst = makeUser(t.ctx.db, 'Fifty First');
    const refused = await t.api('POST', `/api/invites/${inv.token}/accept`, {}, fiftyFirst.token);
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, 'This project has reached its 50-member limit');
    assert.equal(f.roleOf(fiftyFirst.user.id), null, 'the refused user is not added');
    assert.equal(t.ctx.db.prepare('SELECT uses FROM invites WHERE id = ?').get(inv.id).uses, 1, 'the refused accept does not use up a slot');
    assert.equal(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM members WHERE project_id = ?').get(f.pid).n, 50);
  } finally { await t.close(); }
});

test('a member already at the cap can still take a higher role; the cap message uses the configured number', async () => {
  const t = await boot({ maxMembers: 3 });
  try {
    const owner = makeUser(t.ctx.db, 'Owner');
    const pid = makeProject(t.ctx.db, owner.user.id, 'small');
    const viewer = makeUser(t.ctx.db, 'Viewer');
    addMember(t.ctx.db, pid, viewer.user.id, 'Viewer');
    const extra = makeUser(t.ctx.db, 'Third');
    const invite = (await t.api('POST', `/api/projects/${pid}/invites`, { role: 'Editor' }, owner.token)).data;
    assert.equal((await t.api('POST', `/api/invites/${invite.token}/accept`, {}, extra.token)).status, 200, 'the third member fits');

    const late = makeUser(t.ctx.db, 'Fourth');
    const refused = await t.api('POST', `/api/invites/${invite.token}/accept`, {}, late.token);
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error, 'This project has reached its 3-member limit');

    const promo = (await t.api('POST', `/api/projects/${pid}/invites`, { role: 'Admin' }, owner.token)).data;
    assert.equal((await t.api('POST', `/api/invites/${promo.token}/accept`, {}, viewer.token)).data.role, 'Admin', 'an existing member keeps access at the cap');
    assert.equal(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM members WHERE project_id = ?').get(pid).n, 3);
  } finally { await t.close(); }
});

test('the member service refuses a join past the cap too, so any module adding members is bound by it', async () => {
  const t = await boot({ maxMembers: 2 });
  try {
    const f = fixture(t);
    const { addMember: add } = t.ctx.services.projects;
    assert.throws(() => add(f.pid, makeUser(t.ctx.db).user.id, 'Viewer'), { status: 409, message: 'This project has reached its 2-member limit' });
    assert.equal(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM members WHERE project_id = ?').get(f.pid).n, 4, 'nothing was inserted');
  } finally { await t.close(); }
});

test('an Admin can create 30 invite links an hour; the 31st is refused with Retry-After', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    for (let i = 0; i < 30; i++) assert.equal((await f.call('Admin', 'POST', f.url('/invites'), { role: 'Viewer' })).status, 200, `invite ${i + 1}`);
    const blocked = await fetch(`${t.base}${f.url('/invites')}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${f.tok('Admin')}` }, body: '{"role":"Viewer"}',
    });
    assert.equal(blocked.status, 429);
    const secs = Number(blocked.headers.get('retry-after'));
    assert.ok(secs > 3500 && secs <= 3600, `retry-after ${secs}`);
    assert.equal(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM invites WHERE project_id = ?').get(f.pid).n, 30);
    assert.equal((await f.call('Owner', 'POST', f.url('/invites'), { role: 'Viewer' })).status, 200, 'the limit is per user');
  } finally { await t.close(); }
});

test('member lookups by user and invite listings use indexes (projects-003)', async () => {
  const t = await boot();
  try {
    const plan = (sql, ...args) => t.ctx.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((r) => r.detail).join(' | ');
    assert.match(plan('SELECT project_id FROM members WHERE user_id = ?', 'u'), /members_user/);
    assert.match(plan('SELECT id FROM invites WHERE project_id = ? ORDER BY created_at DESC', 'p'), /invites_project_created/);
  } finally { await t.close(); }
});

test('listing projects and bootstrapping costs the same number of queries however many projects or authors there are', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    // Warm up first: statements used on every request (the session lookup) are prepared once and then cached.
    await f.call('Viewer', 'GET', '/api/projects'); await f.call('Viewer', 'GET', '/api/bootstrap');
    const small = await queriesDuring(t, () => f.call('Viewer', 'GET', '/api/projects'));
    const bootSmall = await queriesDuring(t, () => f.call('Viewer', 'GET', '/api/bootstrap'));
    for (let i = 0; i < 4; i++) {
      const pid = makeProject(t.ctx.db, f.id('Owner'), `extra ${i}`);
      addMember(t.ctx.db, pid, f.id('Viewer'), 'Viewer');
      for (let k = 0; k < 3; k++) addMember(t.ctx.db, pid, makeUser(t.ctx.db, `Busy ${i}.${k}`).user.id, 'Editor');
      t.ctx.db.prepare('INSERT INTO activity (project_id, user_id, text, sub, at) VALUES (?,?,?,?,?)').run(pid, f.id('Owner'), 'Did a thing', '', Date.now());
      t.ctx.db.prepare('INSERT INTO activity (project_id, user_id, text, sub, at) VALUES (?,?,?,?,?)').run(pid, f.id('Editor'), 'Also a thing', '', Date.now());
    }
    const projects = (await f.call('Viewer', 'GET', '/api/projects')).data;
    assert.equal(projects.length, 5);
    assert.equal(projects.find((p) => p.name === 'extra 0').members.length, 5);
    assert.equal(await queriesDuring(t, () => f.call('Viewer', 'GET', '/api/projects')), small, 'project list does not query per project');
    assert.equal(await queriesDuring(t, () => f.call('Viewer', 'GET', '/api/bootstrap')), bootSmall, 'bootstrap does not query per project or author');
    const b = (await f.call('Viewer', 'GET', '/api/bootstrap')).data;
    assert.ok(b.users[f.id('Editor')] && b.users[f.id('Owner')], 'activity authors are resolved in one batch');
  } finally { await t.close(); }
});

test('invite links carry the creator\'s current authority: dead once the creator leaves, dropped below Admin, capped after a transfer', async () => {
  const t = await boot();
  try {
    const left = fixture(t);
    const leftLink = (await left.call('Admin', 'POST', left.url('/invites'), { role: 'Editor' })).data.token;
    assert.equal((await left.call('Owner', 'DELETE', left.url(`/members/${left.id('Admin')}`))).status, 200);
    assert.equal((await t.api('GET', `/api/invites/${leftLink}`)).status, 410, 'a removed creator\'s link is dead');
    assert.equal((await t.api('POST', `/api/invites/${leftLink}/accept`, {}, makeUser(t.ctx.db, 'Late A').token)).status, 410);

    const demoted = fixture(t);
    const demotedLink = (await demoted.call('Admin', 'POST', demoted.url('/invites'), { role: 'Editor' })).data.token;
    assert.equal((await demoted.call('Owner', 'PATCH', demoted.url(`/members/${demoted.id('Admin')}`), { role: 'Viewer' })).status, 200);
    const newcomer = makeUser(t.ctx.db, 'Late B');
    assert.equal((await t.api('POST', `/api/invites/${demotedLink}/accept`, {}, newcomer.token)).status, 410, 'a creator who fell below Admin no longer adds anyone');
    assert.equal(demoted.roleOf(newcomer.user.id), null);

    const moved = fixture(t);
    const adminLink = (await moved.call('Owner', 'POST', moved.url('/invites'), { role: 'Admin' })).data.token;
    assert.equal((await moved.call('Owner', 'POST', moved.url('/transfer'), { userId: moved.id('Admin') })).status, 200);
    const heirLink = await t.api('POST', `/api/invites/${adminLink}/accept`, {}, makeUser(t.ctx.db, 'Late C').token);
    assert.equal(heirLink.data.role, 'Editor', 'the former Owner is now an Admin, so their Admin link grants Editor at most');
  } finally { await t.close(); }
});

const PERSONAL_SHARE = 'Your personal workspace is just for you. Create a project to work with others.';

test('personal workspace: created on first call, the same project on every later call, one under concurrent calls', async () => {
  const t = await boot();
  try {
    const { user, token } = makeUser(t.ctx.db, 'Solo');
    const first = await t.api('POST', '/api/projects/personal', undefined, token);
    assert.equal(first.status, 200);
    assert.equal(first.data.name, 'Personal');
    assert.equal(first.data.role, 'Owner');
    assert.equal(first.data.personal, true);
    assert.deepEqual(first.data.members, [user.id]);
    const files = await t.ctx.services.sync.getProjectFiles(first.data.id);
    assert.deepEqual([...files.keys()].sort(), ['README.md', 'app.js', 'index.html', 'main.py', 'style.css']);
    assert.equal(t.ctx.db.prepare('SELECT owner_id, personal FROM projects WHERE id = ?').get(first.data.id).personal, 1);

    const again = await t.api('POST', '/api/projects/personal', undefined, token);
    assert.equal(again.data.id, first.data.id, 'second call returns the same project');

    const burst = await Promise.all([1, 2, 3, 4].map(() => t.api('POST', '/api/projects/personal', undefined, token)));
    assert.ok(burst.every((r) => r.status === 200 && r.data.id === first.data.id), 'concurrent calls share one project');
    assert.equal(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE owner_id = ? AND personal = 1').get(user.id).n, 1);

    const other = makeUser(t.ctx.db, 'Other');
    assert.notEqual((await t.api('POST', '/api/projects/personal', undefined, other.token)).data.id, first.data.id, 'each user gets their own');
    assert.equal((await t.api('POST', '/api/projects/personal')).status, 401);
  } finally { await t.close(); }
});

test('the personal flag is false for ordinary projects and true for the personal one, in GET and bootstrap', async () => {
  const t = await boot();
  try {
    const { token } = makeUser(t.ctx.db, 'Mixed');
    const personal = (await t.api('POST', '/api/projects/personal', undefined, token)).data.id;
    const shared = (await t.api('POST', '/api/projects', { name: 'team' }, token)).data.id;
    const list = (await t.api('GET', '/api/projects', undefined, token)).data;
    assert.equal(list.find((p) => p.id === personal).personal, true);
    assert.equal(list.find((p) => p.id === shared).personal, false);
    assert.equal((await t.api('GET', `/api/projects/${personal}`, undefined, token)).data.personal, true);
    const boot2 = (await t.api('GET', '/api/bootstrap', undefined, token)).data;
    assert.equal(boot2.projects.find((p) => p.id === personal).personal, true);
    assert.equal(boot2.projects.find((p) => p.id === shared).personal, false);
    assert.ok(boot2.projects.every((p) => SHAPE.project.every((k) => k in p) && Object.keys(p).sort().join() === SHAPE.project.join()));
  } finally { await t.close(); }
});

test('the personal workspace refuses invites, direct member adds, accepts, transfers and deletes with 403', async () => {
  const t = await boot();
  try {
    const solo = makeUser(t.ctx.db, 'Solo');
    const pid = (await t.api('POST', '/api/projects/personal', undefined, solo.token)).data.id;
    const outsider = makeUser(t.ctx.db, 'Outsider');
    const friend = makeUser(t.ctx.db, 'Friend');

    const inv = await t.api('POST', `/api/projects/${pid}/invites`, { role: 'Viewer' }, solo.token);
    assert.equal(inv.status, 403);
    assert.equal(inv.data.error, PERSONAL_SHARE);

    assert.throws(() => t.ctx.services.projects.addMember(pid, friend.user.id, 'Viewer'), { status: 403, message: PERSONAL_SHARE });
    assert.equal(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM members WHERE project_id = ?').get(pid).n, 1, 'nothing was added');

    // An invite that predates the personal flag (set directly) is refused on accept.
    t.ctx.db.prepare(`INSERT INTO invites (id, project_id, token_hash, role, max_uses, created_by, created_at, expires_at)
      VALUES ('i_old', ?, ?, 'Viewer', 5, ?, ?, ?)`).run(pid, sha256('old-token'), solo.user.id, Date.now(), Date.now() + DAY);
    const accepted = await t.api('POST', '/api/invites/old-token/accept', {}, outsider.token);
    assert.equal(accepted.status, 403);
    assert.equal(accepted.data.error, PERSONAL_SHARE);
    assert.equal(t.ctx.db.prepare('SELECT uses FROM invites WHERE id = ?').get('i_old').uses, 0, 'the use was not counted');

    const transfer = await t.api('POST', `/api/projects/${pid}/transfer`, { userId: friend.user.id }, solo.token);
    assert.equal(transfer.status, 403);
    assert.equal(transfer.data.error, PERSONAL_SHARE);

    const del = await t.api('DELETE', `/api/projects/${pid}`, undefined, solo.token);
    assert.equal(del.status, 403);
    assert.equal(del.data.error, "Your personal workspace can't be deleted.");
    assert.equal((await t.api('GET', `/api/projects/${pid}`, undefined, solo.token)).status, 200, 'still there');
  } finally { await t.close(); }
});

test('the personal workspace can be renamed by its Owner', async () => {
  const t = await boot();
  try {
    const solo = makeUser(t.ctx.db, 'Solo');
    const pid = (await t.api('POST', '/api/projects/personal', undefined, solo.token)).data.id;
    const renamed = await t.api('PATCH', `/api/projects/${pid}`, { name: 'Notes' }, solo.token);
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.name, 'Notes');
    assert.equal(renamed.data.personal, true);
    assert.equal((await t.api('POST', '/api/projects/personal', undefined, solo.token)).data.id, pid, 'a rename does not create a second workspace');
  } finally { await t.close(); }
});

test('a link without explicit limits has no use cap and no expiry: it works past 10 uses and after 400 days', async (nt) => {
  const t = await boot();
  try {
    const f = fixture(t);
    const link = (await f.call('Admin', 'POST', f.url('/invites'), { role: 'Viewer' })).data;
    assert.deepEqual([link.maxUses, link.expiresAt], [null, null]);
    for (let i = 0; i < 12; i++) assert.equal((await t.api('POST', `/api/invites/${link.token}/accept`, {}, makeUser(t.ctx.db, `Joiner ${i}`).token)).status, 200, `join ${i + 1}`);
    const row = (await f.call('Admin', 'GET', f.url('/invites'))).data[0];
    assert.deepEqual([row.status, row.uses, row.maxUses, row.expiresAt], ['active', 12, null, null]);

    nt.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    nt.mock.timers.tick(400 * DAY);
    assert.equal((await t.api('GET', `/api/invites/${link.token}`)).status, 200, 'still open 400 days on');
    assert.equal((await t.api('POST', `/api/invites/${link.token}/accept`, {}, makeUser(t.ctx.db, 'Late').token)).status, 200);
  } finally { await t.close(); }
});

test('explicit maxUses and days still limit a link', async (nt) => {
  const t = await boot();
  try {
    const f = fixture(t);
    const capped = (await f.call('Admin', 'POST', f.url('/invites'), { role: 'Viewer', maxUses: 2 })).data;
    assert.deepEqual([capped.maxUses, capped.expiresAt], [2, null]);
    const join = (name) => t.api('POST', `/api/invites/${capped.token}/accept`, {}, makeUser(t.ctx.db, name).token);
    assert.equal((await join('One')).status, 200);
    assert.equal((await join('Two')).status, 200);
    assert.equal((await join('Three')).status, 410, 'the third use is refused');

    nt.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const timed = (await f.call('Admin', 'POST', f.url('/invites'), { role: 'Viewer', days: 1 })).data;
    assert.deepEqual([timed.maxUses, timed.expiresAt], [null, Date.now() + DAY]);
    nt.mock.timers.tick(DAY + 1000);
    assert.equal((await t.api('GET', `/api/invites/${timed.token}`)).status, 410, 'a one-day link expires');
    assert.equal((await t.api('POST', `/api/invites/${timed.token}/accept`, {}, makeUser(t.ctx.db, 'Late').token)).status, 410);
  } finally { await t.close(); }
});

test('removing a member turns off every open invite link of the project, and no other project\'s', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const other = makeProject(t.ctx.db, f.id('Owner'), 'other');
    const mine = (await f.call('Admin', 'POST', f.url('/invites'), { role: 'Viewer' })).data.token;
    const kept = (await t.api('POST', `/api/projects/${other}/invites`, { role: 'Viewer' }, f.tok('Owner'))).data.token;
    assert.deepEqual((await f.call('Owner', 'DELETE', f.url(`/members/${f.id('Viewer')}`))).data, { ok: true, revoked: 1 });
    assert.equal(f.roleOf(f.id('Viewer')), null);

    const dead = await t.api('GET', `/api/invites/${mine}`);
    assert.equal(dead.status, 410);
    assert.match(dead.data.error, /revoked/);
    assert.equal((await t.api('POST', `/api/invites/${mine}/accept`, {}, makeUser(t.ctx.db, 'Late').token)).status, 410);
    assert.equal((await t.api('GET', `/api/invites/${kept}`)).status, 200, 'another project keeps its links');
    assert.equal((await f.call('Owner', 'DELETE', f.url(`/members/${f.id('Editor')}`))).data.revoked, 0, 'no active link is left to turn off');
  } finally { await t.close(); }
});

test('a member who leaves turns off the links too, so the leaver cannot rejoin with an old one', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const link = (await f.call('Admin', 'POST', f.url('/invites'), { role: 'Viewer' })).data.token;
    assert.deepEqual((await f.call('Editor', 'DELETE', f.url(`/members/${f.id('Editor')}`))).data, { ok: true, revoked: 1 });
    assert.equal((await t.api('POST', `/api/invites/${link}/accept`, {}, f.tok('Editor'))).status, 410, 'the leaver cannot use it');
    assert.equal(f.roleOf(f.id('Editor')), null, 'the leaver is not added back');
    assert.equal((await t.api('POST', `/api/invites/${link}/accept`, {}, f.tok('Outsider'))).status, 410);
  } finally { await t.close(); }
});

test('demoting a member does not turn off invite links', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const link = (await f.call('Admin', 'POST', f.url('/invites'), { role: 'Viewer' })).data.token;
    assert.equal((await f.call('Owner', 'PATCH', f.url(`/members/${f.id('Editor')}`), { role: 'Viewer' })).status, 200);
    assert.equal((await t.api('GET', `/api/invites/${link}`)).status, 200);
    assert.equal((await t.api('POST', `/api/invites/${link}/accept`, {}, makeUser(t.ctx.db, 'Newcomer').token)).status, 200);
  } finally { await t.close(); }
});

test('an accept racing a removal either joins before the link dies or is refused after it, never both', async () => {
  const t = await boot();
  try {
    const f = fixture(t);
    const link = (await f.call('Admin', 'POST', f.url('/invites'), { role: 'Viewer' })).data.token;
    const racer = makeUser(t.ctx.db, 'Racer');
    const [accepted, removed] = await Promise.all([
      t.api('POST', `/api/invites/${link}/accept`, {}, racer.token),
      f.call('Owner', 'DELETE', f.url(`/members/${f.id('Viewer')}`)),
    ]);
    assert.deepEqual(removed.data, { ok: true, revoked: 1 }, 'the link is still active when the removal runs, in either order');
    assert.equal((await t.api('GET', `/api/invites/${link}`)).status, 410);
    if (accepted.status === 200) assert.equal(f.roleOf(racer.user.id), 'Viewer');
    else { assert.equal(accepted.status, 410); assert.equal(f.roleOf(racer.user.id), null); }
  } finally { await t.close(); }
});
