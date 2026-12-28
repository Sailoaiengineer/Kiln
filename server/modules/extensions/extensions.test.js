import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { deflateRawSync } from 'node:zlib';
import { boot, makeUser } from '../../test/helpers.js';
import { readZip } from './zip.js';
import { readVsix } from './vsix.js';

// A .vsix is a zip; build one in memory. Odd entries are stored, even ones deflated, so both paths are read.
function crc32(buf) {
  let c, crc = 0xFFFFFFFF;
  for (const b of buf) { c = (crc ^ b) & 0xFF; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
export function zip(files) {
  const locals = [], central = [];
  let off = 0, i = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(typeof content === 'string' ? content : JSON.stringify(content));
    const deflate = i++ % 2 === 0, body = deflate ? deflateRawSync(data) : data;
    const n = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(deflate ? 8 : 0, 8);
    h.writeUInt32LE(crc32(data), 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(deflate ? 8 : 0, 10);
    c.writeUInt32LE(crc32(data), 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    locals.push(h, n, body); central.push(c, n);
    off += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

const THEME = { $schema: 'vscode://schemas/color-theme', include: './base.json', colors: { 'editor.background': '#272822' }, tokenColors: [{ scope: 'comment', settings: { foreground: '#75715E' } }] };
const themeVsix = (version = '1.0.0') => zip({
  'extension/package.json': { name: 'theme-x', publisher: 'acme', version, displayName: '%name%', contributes: { themes: [{ label: 'X Dark', uiTheme: 'vs-dark', path: './themes/x.json' }] } },
  'extension/package.nls.json': { name: 'Theme X' },
  // JSON with comments, as VS Code theme files often are
  'extension/themes/x.json': '// comment\n' + JSON.stringify(THEME),
  'extension/themes/base.json': '{ "colors": { "sideBar.background": "#1e1f1c", }, }',
  'extension/themes/unused.json': '{}',
  'extension/node_modules/big/index.js': 'x'.repeat(5000),
});
const webVsix = zip({
  'extension/package.json': { name: 'hello', publisher: 'acme', version: '0.1.0', browser: './dist/web', main: './dist/node.js', contributes: { commands: [{ command: 'hello.run', title: 'Say Hello', category: 'Hello' }], keybindings: [{ command: 'hello.run', key: 'ctrl+alt+h' }], configuration: { properties: { 'hello.name': { type: 'string', default: 'World' } } } } },
  'extension/dist/web.js': 'exports.activate = () => {}',
  'extension/dist/node.js': 'require("fs")',
});

async function setup(overrides) {
  const t = await boot(overrides);
  const a = makeUser(t.ctx.db, 'Alex'), b = makeUser(t.ctx.db, 'Jamie');
  const upload = async (buf, token) => {
    const r = await fetch(t.base + '/api/extensions/upload', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: buf });
    return { status: r.status, data: await r.json() };
  };
  return { t, a, b, upload };
}

test('readZip reads stored and deflated entries', () => {
  const z = readZip(zip({ 'a.txt': 'hello', 'b/c.txt': 'world' }));
  assert.equal(z.get('a.txt')().toString(), 'hello');
  assert.equal(z.get('b/c.txt')().toString(), 'world');
  assert.throws(() => readZip(Buffer.from('not a zip at all, just text here')), /Not a zip/);
});

test('readVsix keeps only what Kiln uses, resolves %names%, and follows theme includes', () => {
  const p = readVsix(themeVsix());
  assert.equal(p.id, 'acme.theme-x');
  assert.equal(p.displayName, 'Theme X');
  assert.deepEqual([...p.files.keys()].sort(), ['themes/base.json', 'themes/x.json']);
  assert.equal(p.summary.themes[0].path, 'themes/x.json');
  const w = readVsix(webVsix);
  assert.equal(w.summary.browser, 'dist/web.js'); // "./dist/web" without .js, as webpack configs often write it
  assert.equal(w.summary.needsNode, false);
  assert.deepEqual(w.summary.settings, { 'hello.name': 'World' });
  assert.ok(!w.files.has('dist/node.js'));
});

test('readVsix refuses Node-only extensions and paths outside the package', () => {
  assert.throws(() => readVsix(zip({ 'extension/package.json': { name: 'lint', publisher: 'acme', main: './out/extension.js' }, 'extension/out/extension.js': '' })), /Node\.js code/);
  const bad = readVsix(zip({
    'extension/package.json': { name: 'evil', publisher: 'acme', contributes: { snippets: [{ language: 'js', path: '../../etc/passwd' }], themes: [{ label: 'ok', path: 't.json' }] } },
    'extension/t.json': '{}',
  }));
  assert.equal(bad.summary.snippets.length, 0);
  assert.deepEqual(bad.missing, ['../../etc/passwd']);
  assert.throws(() => readVsix(zip({ 'extension/readme.md': 'x' })), /no extension\/package\.json/);
});

test('upload, list, serve files, disable, update and uninstall, per person', async () => {
  const s = await setup();
  try {
    const up = await s.upload(themeVsix(), s.a.token);
    assert.equal(up.status, 200);
    assert.equal(up.data.id, 'acme.theme-x');
    const mine = await s.t.api('GET', '/api/extensions', undefined, s.a.token);
    assert.equal(mine.data.extensions.length, 1);
    assert.deepEqual(mine.data.extensions[0].adds, ['Colour theme']);
    assert.equal((await s.t.api('GET', '/api/extensions', undefined, s.b.token)).data.extensions.length, 0, 'installs are per person');

    const f = await fetch(s.t.base + '/api/extensions/acme.theme-x/file?path=themes%2Fbase.json', { headers: { authorization: `Bearer ${s.a.token}` } });
    assert.equal(f.status, 200);
    assert.equal(f.headers.get('content-type'), 'application/json');
    assert.match(f.headers.get('content-security-policy'), /sandbox/);
    assert.equal(f.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await f.text(), /sideBar\.background/);
    const other = await fetch(s.t.base + '/api/extensions/acme.theme-x/file?path=themes%2Fbase.json', { headers: { authorization: `Bearer ${s.b.token}` } });
    assert.equal(other.status, 404, 'files are served only to people who installed the extension');

    const off = await s.t.api('PATCH', '/api/extensions/acme.theme-x', { enabled: false }, s.a.token);
    assert.equal(off.data.extensions[0].enabled, false);
    await s.upload(themeVsix('2.0.0'), s.a.token);
    const list = (await s.t.api('GET', '/api/extensions', undefined, s.a.token)).data.extensions;
    assert.equal(list[0].version, '2.0.0');
    assert.equal(list[0].enabled, true);
    assert.deepEqual(s.t.ctx.db.prepare('SELECT key FROM ext_packages').all().map((r) => r.key), ['acme.theme-x@2.0.0'], 'the old version is removed');

    const del = await s.t.api('DELETE', '/api/extensions/acme.theme-x', undefined, s.a.token);
    assert.equal(del.data.extensions.length, 0);
    assert.equal(s.t.ctx.db.prepare('SELECT COUNT(*) n FROM ext_files').get().n, 0);
    assert.equal((await s.upload(Buffer.from('nope'), s.a.token)).status, 400);
  } finally { await s.t.close(); }
});

test('search and install by name from an Open VSX registry, extension packs included', async () => {
  const files = { 'acme/theme-x': themeVsix(), 'acme/hello': webVsix };
  const pack = zip({ 'extension/package.json': { name: 'pack', publisher: 'acme', version: '1.0.0', extensionPack: ['acme.theme-x', 'acme.hello', 'acme.missing'] } });
  files['acme/pack'] = pack;
  const reg = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const m = /^\/api\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (url.pathname === '/api/-/search') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ extensions: [{ namespace: 'acme', name: 'theme-x', version: '1.0.0', displayName: 'Theme X', description: 'A theme', downloadCount: 1234, files: { icon: 'https://example.test/i.png' } }, { namespace: 'bad name', name: 'x' }] }));
    }
    if (url.pathname.startsWith('/dl/')) { res.writeHead(200); return res.end(files[url.pathname.slice(4)]); }
    if (m && !m[3] && files[`${m[1]}/${m[2]}`]) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ files: { download: `http://127.0.0.1:${reg.address().port}/dl/${m[1]}/${m[2]}` } }));
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => reg.listen(0, '127.0.0.1', r));
  const s = await setup({ openVsxUrl: `http://127.0.0.1:${reg.address().port}` });
  try {
    const found = await s.t.api('GET', '/api/extensions/search?q=theme', undefined, s.a.token);
    assert.equal(found.status, 200);
    assert.deepEqual(found.data.extensions.map((e) => e.id), ['acme.theme-x'], 'a bad name from the registry is dropped');
    assert.equal(found.data.extensions[0].downloads, 1234);

    const r = await s.t.api('POST', '/api/extensions/install', { id: 'acme.pack' }, s.a.token);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.extensions.map((e) => e.id).sort(), ['acme.hello', 'acme.pack', 'acme.theme-x']);
    assert.deepEqual(r.data.packFailed.map((x) => x.id), ['acme.missing']);
    const hello = r.data.extensions.find((e) => e.id === 'acme.hello');
    assert.deepEqual(hello.summary.commands, [{ command: 'hello.run', title: 'Say Hello', category: 'Hello' }]);

    assert.equal((await s.t.api('POST', '/api/extensions/install', { id: 'not a name' }, s.a.token)).status, 400);
    assert.equal((await s.t.api('POST', '/api/extensions/install', { id: 'acme.nothing' }, s.a.token)).status, 404);
  } finally { await s.t.close(); reg.close(); }
});

test('with no registry set, search says so and install by name is refused', async () => {
  const s = await setup({ openVsxUrl: '' });
  try {
    assert.deepEqual((await s.t.api('GET', '/api/extensions/search?q=x', undefined, s.a.token)).data, { registry: false, extensions: [] });
    assert.equal((await s.t.api('POST', '/api/extensions/install', { id: 'acme.x' }, s.a.token)).status, 503);
    assert.equal((await s.upload(themeVsix(), s.a.token)).status, 200, 'upload still works');
  } finally { await s.t.close(); }
});
