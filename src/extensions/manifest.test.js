import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseExtensionFile, customIdFor, checkFrameMessage, isPrivatePath, MAX_FRAME_MESSAGE } from './manifest.js';

test('parseExtensionFile: a .js file is code, its permissions come from a first-line comment', () => {
  const x = parseExtensionFile('hello.js', '// kiln-permissions: files:read, ui:panel\napi.ok();');
  assert.equal(x.name, 'hello');
  assert.deepEqual(x.permissions, ['files:read', 'ui:panel']);
  assert.equal(parseExtensionFile('plain.js', 'kiln.onActivate(() => {});').permissions.length, 0);
});

test('parseExtensionFile: a .json manifest, and refused files with a plain reason', () => {
  const j = parseExtensionFile('tool.json', JSON.stringify({ name: 'Tool', permissions: ['files:read'], code: 'kiln.onActivate(()=>{})' }));
  assert.equal(j.name, 'Tool');
  assert.throws(() => parseExtensionFile('x.json', '{"code":"a","permissions":["shell:exec"]}'), /"shell:exec", which Kiln does not support/);
  assert.throws(() => parseExtensionFile('x.txt', 'hi'), /Pick a .js or .json file/);
  assert.throws(() => parseExtensionFile('x.js', '   '), /empty/);
  assert.throws(() => parseExtensionFile('x.json', '{nope'), /not valid JSON/);
  assert.throws(() => parseExtensionFile('x.js', 'a'.repeat(300 * 1024)), /larger than 256 KB/);
});

test('customIdFor makes a server-valid custom id that never uses the kiln. namespace', () => {
  assert.equal(customIdFor('My Tool!'), 'custom.my-tool');
  assert.equal(customIdFor('kiln.ai'), 'custom.kiln-ai');
  assert.equal(customIdFor('!!!'), 'custom.extension');
});

test('checkFrameMessage refuses a message from another window, and a message that is not an extension message', () => {
  assert.equal(checkFrameMessage({ __kilnExt: true, type: 'bootReady' }, { sourceOk: false }).ok, false);
  assert.match(checkFrameMessage({ __kilnExt: true, type: 'bootReady' }, { sourceOk: false }).error, /another window/);
  assert.match(checkFrameMessage({ type: 'bootReady' }, { sourceOk: true }).error, /Not an extension message/);
  assert.match(checkFrameMessage({ __kilnExt: true, type: 'shell' }, { sourceOk: true }).error, /Unknown message type/);
});

test('checkFrameMessage refuses a call without its permission, an unknown call, and a message that is too large', () => {
  const call = (method, perms, extra = {}) => checkFrameMessage({ __kilnExt: true, type: 'rpc', payload: { reqId: 1, method, args: [], ...extra } }, { sourceOk: true, permissions: perms });
  assert.equal(call('files.write', ['files:read']).error, 'Missing files:write permission');
  assert.equal(call('ui.render', []).error, 'Missing ui:panel permission');
  assert.match(call('fetch.url', ['files:read']).error, /Unknown call/);
  assert.equal(call('files.list', ['files:read']).ok, true);
  assert.match(checkFrameMessage({ __kilnExt: true, type: 'rpc', payload: { reqId: 'x', method: 'files.list' } }, { sourceOk: true, permissions: ['files:read'] }).error, /request id/);
  const big = { __kilnExt: true, type: 'rpc', payload: { reqId: 2, method: 'files.write', args: ['a', 'b'.repeat(MAX_FRAME_MESSAGE)] } };
  assert.equal(checkFrameMessage(big, { sourceOk: true, permissions: ['files:write'] }).error, 'Message is too large');
  assert.equal(checkFrameMessage({ __kilnExt: true, type: 'open', payload: { path: 'a.js' } }, { sourceOk: true, permissions: [] }).error, 'Missing files:read permission');
});

test('isPrivatePath: unnamed Untitled-N drafts are private, named files are not', () => {
  assert.equal(isPrivatePath('Untitled-1'), true);
  assert.equal(isPrivatePath('src/Untitled-2'), true);
  assert.equal(isPrivatePath('Untitled-1.py'), false);
  assert.equal(isPrivatePath(null), true);
});
