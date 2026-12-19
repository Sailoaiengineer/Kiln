import test from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionHost } from './host.js';
import { BUILTIN_EXTENSIONS } from './builtins.js';
import { buildSrcdoc, SANDBOX_CSP } from './sandbox.js';

test('extension host: installs, activates, registers panels/commands/status items, and disposes cleanly', async () => {
  const files = new Map([['app.js', '// TODO: wire physics\nconst x = 1;\n']]);
  let opened = null;
  const host = createExtensionHost(() => ({
    getActivePath: () => 'app.js',
    listFiles: () => [...files.keys()],
    getText: (p) => files.get(p) ?? null,
    setText: (p, t) => files.set(p, t),
    openFile: (p, line) => { opened = { p, line }; },
    createFile: (p, t) => files.set(p, t),
    toast: () => {},
  }));
  for (const b of BUILTIN_EXTENSIONS) host.registerBuiltin(b);
  host.boot();

  assert.equal(host.isEnabled('kiln.todo-tree'), true);
  assert.ok(host.listPanels().some((p) => p.id === 'kiln.todo-tree:tree'));
  assert.ok(host.listStatusItems().some((s) => s.text === 'TODOs: 1'));

  // Enable JSON formatter and run real command on active file
  files.set('data.json', '{"b":1,"a":2}');
  const jsonHost = createExtensionHost(() => ({
    getActivePath: () => 'data.json',
    listFiles: () => ['data.json'],
    getText: (p) => files.get(p) ?? null,
    setText: (p, t) => files.set(p, t),
    toast: () => {},
  }));
  for (const b of BUILTIN_EXTENSIONS) jsonHost.registerBuiltin(b);
  jsonHost.enable('kiln.json-formatter');
  assert.equal(jsonHost.runCommand('kiln.json-formatter:format-json'), true);
  assert.equal(files.get('data.json'), '{\n  "b": 1,\n  "a": 2\n}\n');

  // Install & remove sandboxed custom JS extension (never executes in main window!)
  const custom = await host.installCustom({
    name: 'Ping Tool',
    permissions: ['commands', 'files:read'],
    code: `api.registerCommand({ id: 'ping', label: 'Ping', run() { api.editor.openFile('app.js', 2); } });`,
  });
  assert.equal(host.isEnabled(custom.id), true);
  assert.deepEqual(custom.permissions, ['commands', 'files:read']);
  assert.equal(await host.uninstallCustom(custom.id), true);
  assert.equal(host.listCatalog().some((c) => c.id === custom.id), false);
});

test('sandbox srcdoc: never interpolates user code and enforces connect-src none CSP', () => {
  const html = buildSrcdoc();
  assert.ok(html.includes("connect-src 'none'"));
  assert.ok(SANDBOX_CSP.includes("default-src 'none'"));
  assert.ok(html.includes("msg.type === 'boot'"));
});

test('sandbox srcdoc: extension code runs in a Worker (a window could navigate itself to leak files)', () => {
  const html = buildSrcdoc();
  assert.ok(html.includes('new Worker(URL.createObjectURL('));
  assert.ok(SANDBOX_CSP.includes('worker-src blob:'));
  assert.equal((html.match(/<\/script>/g) || []).length, 1);
});

test('custom extensions from the server run only after this member allows that exact code', async () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try {
    let code = 'api.toast("hi")';
    const api = {
      get: async (url) => url.endsWith('/bundle')
        ? { code }
        : { extensions: [{ id: 'acme.tool', name: 'Acme', builtin: false, enabled: true, permissions: ['commands'] }] },
    };
    const host = createExtensionHost(() => ({ toast: () => {} }));
    await host.syncFromServer('p1', api);
    const row = () => host.listCatalog().find((e) => e.id === 'acme.tool');
    assert.equal(row().needsApproval, true);
    assert.equal(row().active, false);
    assert.equal(host.approve('acme.tool'), true);
    assert.equal(row().active, true);

    // An Admin changes the code: it stops and asks again.
    code = 'api.toast("changed")';
    await host.syncFromServer('p1', api);
    assert.equal(row().needsApproval, true);
    assert.equal(row().active, false);
  } finally { delete globalThis.localStorage; }
});
