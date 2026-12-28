// Regressions found in the pre-launch bug hunt, one check each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import { boot, makeUser, makeProject, addMember, wsClient } from './helpers.js';
import { connectY } from './yclient.js';
import { parseDiagnostics } from '../modules/run/diagnostics.js';
import { merge3 } from '../modules/github/merge.js';
import { changeSpan } from '../lib/project-files.js';
import { previewHook } from '../modules/run/preview.js';

const until = async (ok, ms = 4000) => { for (const t0 = Date.now(); !(await ok());) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } };
const using = async (overrides, fn) => { const t = await boot(overrides); try { await fn(t); } finally { await t.close(); } };

test('diagnostics: one huge output line cannot stall the event loop', () => {
  const t0 = Date.now();
  parseDiagnostics('php', 'Warning: ' + "' in x".repeat(100_000), '/w');
  parseDiagnostics('perl', 'x at '.repeat(60_000), '/w');
  parseDiagnostics('javascript', '    at ' + 'a ('.repeat(120_000), '/w');
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
});

test('login: a parallel burst gets no more tries than the lockout allows', () => using({}, async (t) => {
  await t.api('POST', '/api/auth/signup', { email: 'a@b.co', name: 'A', password: 'correct horse' });
  const got = await Promise.all(Array.from({ length: 18 }, () => t.api('POST', '/api/auth/login', { email: 'a@b.co', password: 'wrong' })));
  assert.equal(got.filter((r) => r.status === 401).length, 10);
}));

test('deleting a project removes its text, tells members and stops their connections', () => using({}, async (t) => {
  const { db } = t.ctx;
  const owner = makeUser(db, 'Owner'), mate = makeUser(db, 'Mate');
  const pid = makeProject(db, owner.user.id); addMember(db, pid, mate.user.id, 'Editor');
  await t.ctx.services.sync.writeFile(pid, 'secret.txt', 'top secret');
  await until(() => db.prepare('SELECT 1 FROM yjs_docs WHERE name = ?').get(`project:${pid}`));
  const ws = wsClient(t.port, mate.token); await ws.opened;
  ws.send({ t: 'presence.join', projectId: pid }); await ws.next('presence.update');
  const y = connectY(t.port, mate.token, `project:${pid}`); await y.synced;
  const closed = new Promise((r) => y.ws.on('close', r));
  assert.equal((await t.api('DELETE', `/api/projects/${pid}`, undefined, owner.token)).status, 200);
  assert.equal((await ws.next('project.member')).role, null);
  assert.equal(await closed, 4403);
  await new Promise((r) => setTimeout(r, 700)); // past the save debounce
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM yjs_docs').get().n, 0);
  ws.close();
}));

test('presence: nobody can overwrite another member’s cursor', () => using({}, async (t) => {
  const { db } = t.ctx;
  const alice = makeUser(db, 'Alice'), eve = makeUser(db, 'Eve');
  const pid = makeProject(db, alice.user.id); addMember(db, pid, eve.user.id, 'Viewer');
  const a = connectY(t.port, alice.token, `project:${pid}`), e = connectY(t.port, eve.token, `project:${pid}`);
  await Promise.all([a.synced, e.synced]);
  a.awareness.setLocalStateField('user', { name: 'Alice' });
  await until(() => e.awareness.getStates().get(a.doc.clientID)?.user);
  const enc = encoding.createEncoder(); encoding.writeVarUint(enc, 1);
  e.awareness.meta.set(a.doc.clientID, { clock: 999, lastUpdated: Date.now() });
  encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(e.awareness, [a.doc.clientID], new Map([[a.doc.clientID, { user: { name: 'Eve' } }]])));
  e.ws.send(encoding.toUint8Array(enc));
  e.awareness.setLocalStateField('user', { name: 'Eve' }); // sent after: once it arrives, the forged frame was handled
  await until(() => a.awareness.getStates().get(e.doc.clientID)?.user);
  const room = connectY(t.port, alice.token, `project:${pid}`); await room.synced;
  await until(() => room.awareness.getStates().get(a.doc.clientID));
  assert.equal(room.awareness.getStates().get(a.doc.clientID).user.name, 'Alice');
  for (const c of [a, e, room]) c.close();
}));

test('writeFile keeps an edit that was still on its way in the right place', () => using({}, async (t) => {
  const owner = makeUser(t.ctx.db, 'Owner'); const pid = makeProject(t.ctx.db, owner.user.id);
  const { sync } = t.ctx.services;
  await sync.writeFile(pid, 'a.js', 'const x = 1;\nlog(x);\n');
  const text = (await sync.getDoc(`project:${pid}`)).getMap('files').get('a.js');
  const second = text._start; // the first inserted run survives a one-character change
  await sync.writeFile(pid, 'a.js', 'const x = 7;\nlog(x);\n');
  assert.equal(second.deleted, false);
  assert.equal(text.toString(), 'const x = 7;\nlog(x);\n');
}));

test('changeSpan never splits a surrogate pair', () => {
  for (const [a, b] of [['a😀b', 'a😁b'], ['😀', '🐀'], ['x😀', 'x😀😀']]) {
    const c = changeSpan(a, b);
    assert.equal(a.slice(0, c.start) + c.ins + a.slice(c.start + c.del), b);
    assert.ok(c.ins.isWellFormed() && a.slice(0, c.start).isWellFormed() && a.slice(c.start + c.del).isWellFormed());
  }
});

test('merge3 reports a conflict in a very long file instead of overflowing the stack', () => {
  const many = Array.from({ length: 150_000 }, (_, i) => `l${i}`);
  assert.equal(merge3('a\nb\nc', ['a', ...many, 'c'].join('\n'), 'a\nB\nc').conflicts, 1);
});

test('static files: compressed, cached by name, and a missing chunk is 404', async () => {
  const distDir = mkdtempSync(join(tmpdir(), 'kiln-dist-')); mkdirSync(join(distDir, 'assets'));
  writeFileSync(join(distDir, 'index.html'), '<p>app</p>'); writeFileSync(join(distDir, 'assets', 'a-1.js'), 'x'.repeat(5000));
  await using({ distDir }, async (t) => {
    const js = await fetch(t.base + '/assets/a-1.js');
    assert.equal(js.headers.get('content-encoding'), 'gzip');
    assert.match(js.headers.get('cache-control'), /immutable/);
    assert.equal((await js.text()).length, 5000);
    assert.equal((await fetch(t.base + '/assets/gone.js')).status, 404);
    const page = await fetch(t.base + '/any/route');
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    assert.equal(await page.text(), '<p>app</p>');
    const raw = await new Promise((r) => http.get(t.base + '/', { headers: { 'if-none-match': page.headers.get('etag') } }, r));
    assert.equal(raw.statusCode, 304);
  });
});

test('desktop server: a web page re-pointed at this computer is refused', () => using({ oauthHandoff: true }, async (t) => {
  const status = (host) => new Promise((r) => http.get(t.base + '/api/health', { headers: { host } }, (x) => r(x.statusCode)));
  assert.equal(await status('evil.example:' + t.port), 403);
  assert.equal(await status('127.0.0.1:' + t.port), 200);
}));

test('expired sessions are removed at startup', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'kiln-')), 'k.db');
  await using({ dbPath }, (t) => { const u = makeUser(t.ctx.db, 'U'); t.ctx.db.prepare('UPDATE sessions SET expires_at = 1 WHERE user_id = ?').run(u.user.id); });
  await using({ dbPath }, (t) => assert.equal(t.ctx.db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0));
});

test('preview: the injected hook is one line of valid script', () => {
  const src = String(previewHook);
  const oneLine = src.replace(/^\s*\/\/.*$/gm, '').replace(/\s*\n\s*/g, ' ');
  assert.doesNotThrow(() => new Function(`(${oneLine})`));
  assert.ok(oneLine.includes('kilnPreviewEval'));
});

test('a removed member cannot return through an old invite link, only a newer one', () => using({}, async (t) => {
  const owner = makeUser(t.ctx.db, 'Owner'), mate = makeUser(t.ctx.db, 'Mate'); const pid = makeProject(t.ctx.db, owner.user.id);
  const invite = async () => (await t.api('POST', `/api/projects/${pid}/invites`, {}, owner.token)).data.token;
  const accept = async (token) => (await t.api('POST', `/api/invites/${token}/accept`, {}, mate.token)).status;
  const old = await invite();
  assert.equal(await accept(old), 200);
  await t.api('DELETE', `/api/projects/${pid}/members/${mate.user.id}`, undefined, owner.token);
  assert.equal(await accept(old), 403);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await accept(await invite()), 200);
}));
