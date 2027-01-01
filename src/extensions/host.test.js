import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionHost } from './host.js';

// A stand-in for the sandbox frame: records what the host sends, and lets a test deliver a message from the frame.
function fakeMount(log) {
  return ({ extId, onMessage }) => {
    const sent = [];
    const handle = { frame: { hidden: false }, post: (m) => sent.push({ __kilnHost: true, ...m }), dispose: () => { log.disposed.push(extId); }, deliver: (data, meta = { sourceOk: true }) => onMessage(data, meta), sent };
    log.frames.push(handle);
    return handle;
  };
}

// A fake server with a project, a built-in and a custom extension, and the write route.
function fakeApi(state) {
  const calls = [];
  const api = {
    calls,
    get: async (url) => {
      calls.push(['GET', url]);
      if (url.endsWith('/bundle')) return { code: state.code[url.split('/').slice(-2)[0]] ?? '' };
      return { extensions: state.list };
    },
    post: async (url, body) => { calls.push(['POST', url, body]); if (url.endsWith('/write')) return { ok: true }; state.code[body.id] = body.code; state.list.push({ id: body.id, builtin: false, installed: true, enabled: true, permissions: body.permissions, name: body.name, version: '1.0.0' }); return { ok: true }; },
    patch: async (url, body) => { calls.push(['PATCH', url, body]); return { ok: true }; },
    del: async (url) => { calls.push(['DELETE', url]); return { ok: true }; },
  };
  return api;
}

function setup({ list, code, files, active, admin = true }) {
  const state = { list, code };
  const api = fakeApi(state);
  const log = { frames: [], disposed: [] };
  const written = [];
  const env = {
    listFiles: () => [...files.keys()],
    readFile: (p) => (files.has(p) ? files.get(p) : null),
    activePath: () => active.path,
    openFile: () => {},
    toast: () => {},
    isAdmin: () => admin,
    userName: () => 'Tester',
    afterWrite: (p) => written.push(p),
  };
  const host = createExtensionHost({ api, env, frameHost: () => ({}), mount: fakeMount(log) });
  return { host, api, log, written, state };
}

const TODO = { id: 'kiln.todo-tree', name: 'TODO Tree', version: '1.0.0', permissions: ['files:read', 'ui:panel', 'status:item'], builtin: true, installed: true, enabled: true };

test('a built-in runs: it boots, reports ready, reads files, and the status bar shows its text', async () => {
  const files = new Map([['app.js', '// TODO: one\n'], ['Untitled-1', '// TODO: draft\n']]);
  const { host, log } = setup({ list: [TODO], code: { 'kiln.todo-tree': 'kiln.onActivate(() => {})' }, files, active: { path: 'app.js' } });
  await host.load('p1');
  const fr = log.frames[0];
  fr.deliver({ __kilnExt: true, type: 'bootReady' });
  assert.deepEqual(fr.sent[0], { __kilnHost: true, type: 'boot', code: 'kiln.onActivate(() => {})' });
  fr.deliver({ __kilnExt: true, type: 'ready' });
  assert.equal(host.list()[0].ready, true);

  fr.deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 1, method: 'files.list', args: [] } });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(fr.sent.at(-1), { __kilnHost: true, type: 'rpcResult', reqId: 1, result: ['app.js'] }); // Untitled-1 is never listed

  fr.deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 2, method: 'statusBar.set', args: ['1 TODOs'] } });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(host.statusItems(), [{ id: 'kiln.todo-tree', text: '1 TODOs', name: 'TODO Tree' }]);
});

test('a call without its permission is refused and reaches no server route', async () => {
  const files = new Map([['data.json', '{}']]);
  const { host, log, api } = setup({ list: [{ ...TODO, id: 'kiln.json-tools', permissions: ['files:read', 'ui:panel'] }], code: { 'kiln.json-tools': 'x' }, files, active: { path: 'data.json' } });
  await host.load('p1');
  const fr = log.frames[0];
  fr.deliver({ __kilnExt: true, type: 'bootReady' });
  fr.deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 7, method: 'files.write', args: ['data.json', '{"a":2}'] } });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(fr.sent.at(-1), { __kilnHost: true, type: 'rpcResult', reqId: 7, error: 'Missing files:write permission' });
  assert.equal(api.calls.some((c) => c[0] === 'POST' && c[1].endsWith('/write')), false);
});

test('a message from a foreign window is ignored and never answered', async () => {
  const files = new Map([['app.js', 'x']]);
  const { host, log, api } = setup({ list: [{ ...TODO, permissions: ['files:read', 'files:write', 'ui:panel'] }], code: { 'kiln.todo-tree': 'x' }, files, active: { path: 'app.js' } });
  await host.load('p1');
  const fr = log.frames[0];
  const before = fr.sent.length;
  fr.deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 3, method: 'files.write', args: ['app.js', 'pwned'] } }, { sourceOk: false });
  fr.deliver({ __kilnExt: true, type: 'bootReady' }, { sourceOk: false });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fr.sent.length, before);
  assert.equal(api.calls.some((c) => c[0] === 'POST'), false);
});

test('an extension can write only through the server route, and never to an Untitled draft', async () => {
  const files = new Map([['data.json', '{"a":1}'], ['Untitled-1', 'draft']]);
  const { host, log, api, written } = setup({ list: [{ ...TODO, id: 'kiln.json-tools', permissions: ['files:read', 'files:write'] }], code: { 'kiln.json-tools': 'x' }, files, active: { path: 'data.json' } });
  await host.load('p1');
  const fr = log.frames[0];
  fr.deliver({ __kilnExt: true, type: 'bootReady' });
  fr.deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 4, method: 'files.write', args: ['data.json', '{\n  "a": 1\n}\n'] } });
  fr.deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 5, method: 'files.write', args: ['Untitled-1', 'x'] } });
  await new Promise((r) => setTimeout(r, 0));
  const write = api.calls.find((c) => c[0] === 'POST' && c[1].endsWith('/write'));
  assert.equal(write[1], '/api/projects/p1/extensions/kiln.json-tools/write');
  assert.deepEqual(write[2], { path: 'data.json', content: '{\n  "a": 1\n}\n' });
  assert.deepEqual(written, ['data.json']);
  assert.equal(fr.sent.at(-1).error, 'Unnamed files are private drafts and cannot be changed by extensions');
});

test('custom code from the server does not run until this browser allows this exact code', async () => {
  const code = 'kiln.onActivate(() => {})';
  const custom = { id: 'acme.tool', name: 'Acme', version: '1.0.0', builtin: false, installed: true, enabled: true, permissions: ['ui:panel'] };
  const { host, log } = setup({ list: [custom], code: { 'acme.tool': code }, files: new Map(), active: { path: null } });
  await host.load('p2');
  assert.equal(log.frames.length, 0);
  assert.equal(host.list()[0].needsApproval, true);
  host.allow('acme.tool');
  assert.equal(log.frames.length, 1);
  assert.equal(host.list()[0].needsApproval, false);
});

test('an installed-from-file extension is allowed by the person, and its approval is kept for the exact code', async () => {
  const files = new Map();
  const { host, log, state } = setup({ list: [], code: {}, files, active: { path: null } });
  await host.load('p3');
  const parsed = { name: 'Hello', version: '1.0.0', description: '', permissions: ['ui:panel'], code: 'kiln.onActivate(() => {})' };
  const id = await host.installFromFile(parsed, 'custom.hello');
  assert.equal(id, 'custom.hello');
  assert.equal(state.list.some((e) => e.id === 'custom.hello'), true);
  // The file was allowed, so it starts at once. Code the server later changes must be allowed again.
  assert.equal(log.frames.length, 1);
  assert.equal(host.list().find((e) => e.id === 'custom.hello').needsApproval, false);
  state.code['custom.hello'] = 'kiln.onActivate(() => { /* changed */ })';
  await host.load('p3');
  assert.equal(host.list().find((e) => e.id === 'custom.hello').needsApproval, true);
  assert.equal(log.frames.length, 1);
});

test('a viewer or Editor cannot install from a file', async () => {
  const { host } = setup({ list: [], code: {}, files: new Map(), active: { path: null }, admin: false });
  await host.load('p4');
  await assert.rejects(host.installFromFile({ name: 'x', version: '1', description: '', permissions: [], code: 'a' }, 'custom.x'), /Only an Owner or Admin/);
});

test('a theme can change only the app colour tokens, and a bad value is refused', async () => {
  const docStyle = new Map();
  globalThis.document = { documentElement: { style: { setProperty: (k, v) => docStyle.set(k, v), removeProperty: (k) => docStyle.delete(k) } } };
  try {
    const theme = { ...TODO, id: 'kiln.themes-pack', permissions: ['ui:theme'] };
    const { host, log } = setup({ list: [theme], code: { 'kiln.themes-pack': 'x' }, files: new Map(), active: { path: null } });
    await host.load('p5');
    const fr = log.frames[0];
    fr.deliver({ __kilnExt: true, type: 'bootReady' });
    fr.deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 9, method: 'theme.apply', args: [{ '--accent': '#38BDF8' }] } });
    fr.deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 10, method: 'theme.apply', args: [{ '--evil': 'red' }] } });
    fr.deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 11, method: 'theme.apply', args: [{ '--accent': 'url(x)' }] } });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(docStyle.get('--accent'), '#38BDF8');
    assert.match(fr.sent.find((m) => m.reqId === 10).error, /cannot be changed by a theme/);
    assert.match(fr.sent.find((m) => m.reqId === 11).error, /Bad colour/);
  } finally { delete globalThis.document; }
});

test('a call that started in one project is refused if the person has moved to another project', async () => {
  const files = new Map([['data.json', '{}']]);
  const { host, log, api } = setup({ list: [{ ...TODO, id: 'kiln.json-tools', permissions: ['files:read', 'files:write'] }], code: { 'kiln.json-tools': 'x' }, files, active: { path: 'data.json' } });
  await host.load('p1');
  const fr = log.frames[0];
  fr.deliver({ __kilnExt: true, type: 'bootReady' });
  fr.deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 12, method: 'files.write', args: ['data.json', '{"x":1}'] } });
  const moved = host.load('p2'); // the synchronous part switches the project before the call runs
  await moved;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(api.calls.some((c) => c[0] === 'POST' && c[1].endsWith('/write')), false);
});

test('a picked theme comes back after a restart, and only for its own extension', async () => {
  const style = new Map(), store = new Map();
  globalThis.document = { documentElement: { style: { setProperty: (k, v) => style.set(k, v), removeProperty: (k) => style.delete(k) } } };
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) } });
  const start = async () => {
    const s = setup({ list: [{ ...TODO, id: 'kiln.themes-pack', permissions: ['ui:theme'] }, TODO], code: { 'kiln.themes-pack': 'x', 'kiln.todo-tree': 'y' }, files: new Map(), active: { path: null } });
    await s.host.load('p1');
    return s;
  };
  try {
    const { host, log } = await start();
    log.frames[0].deliver({ __kilnExt: true, type: 'bootReady' });
    log.frames[0].deliver({ __kilnExt: true, type: 'rpc', payload: { reqId: 1, method: 'theme.apply', args: [{ '--accent': '#38BDF8' }] } });
    await new Promise((r) => setTimeout(r, 0));
    host.teardown();
    assert.equal(style.size, 0);
    await start();
    assert.equal(style.get('--accent'), '#38BDF8');
    style.clear();
    store.set('kiln.ext.theme.v1', JSON.stringify({ id: 'kiln.themes-pack', vars: { '--accent': 'url(x)' } }));
    await start();
    assert.equal(style.size, 0, 'a stored value is checked like a new one');
  } finally {
    delete globalThis.document;
    if (before) Object.defineProperty(globalThis, 'localStorage', before); else delete globalThis.localStorage;
  }
});

test('teardown while a load is in flight (VS Code\'s editor took over) starts nothing afterwards', async () => {
  const { host, log } = setup({ list: [TODO], code: { 'kiln.todo-tree': 'x' }, files: new Map(), active: { path: null } });
  const p = host.load('p1');
  host.teardown();
  await p;
  assert.equal(log.frames.length, 0);
  assert.equal(host.list().length, 0);
});
