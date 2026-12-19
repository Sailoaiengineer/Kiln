import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../api.js';
import { createHistoryApi, historyErrorMessage } from './history-api.js';

// Fake { get, post } like src/api.js: records every call and answers with the handler's result or throws its error.
function fakeApi(handler) {
  const calls = [];
  const call = async (method, path, body) => {
    calls.push({ method, path, body });
    return handler(method, path, body);
  };
  return { calls, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b) };
}

const P = 'p_abc123';
const base = `/api/projects/${P}/history`;

test('list: GET with the encoded path, returns the versions newest first as given', async () => {
  const versions = [{ id: 'v2', path: 'src/a b.js', createdAt: 2, authors: [], size: 9, reason: 'edit' }];
  const api = fakeApi(() => ({ versions }));
  const h = createHistoryApi(api, P);
  assert.deepEqual(await h.list('src/a b.js'), versions);
  assert.deepEqual(api.calls, [{ method: 'GET', path: `${base}?path=src%2Fa%20b.js`, body: undefined }]);
});

test('list: an unknown path or a malformed answer gives an empty list, not a crash', async () => {
  assert.deepEqual(await createHistoryApi(fakeApi(() => ({ versions: [] })), P).list('x.js'), []);
  assert.deepEqual(await createHistoryApi(fakeApi(() => ({})), P).list('x.js'), []);
  assert.deepEqual(await createHistoryApi(fakeApi(() => null), P).list('x.js'), []);
});

test('deleted: GET the deleted list and return its files', async () => {
  const files = [{ path: 'old.js', deletedAt: 5, lastVersionId: 'v9' }];
  const api = fakeApi(() => ({ files }));
  assert.deepEqual(await createHistoryApi(api, P).deleted(), files);
  assert.equal(api.calls[0].path, `${base}/deleted`);
  assert.deepEqual(await createHistoryApi(fakeApi(() => ({})), P).deleted(), []);
});

test('get: GET one version by id, encoded', async () => {
  const api = fakeApi(() => ({ id: 'v 1', content: 'hello' }));
  const v = await createHistoryApi(api, P).get('v 1');
  assert.equal(v.content, 'hello');
  assert.equal(api.calls[0].path, `${base}/versions/v%201`);
  assert.equal(api.calls[0].method, 'GET');
});

test('restore: POST to the version restore route and return savedVersionId', async () => {
  const api = fakeApi(() => ({ ok: true, path: 'a.js', savedVersionId: 'v7' }));
  const r = await createHistoryApi(api, P).restore('v3');
  assert.deepEqual(r, { ok: true, path: 'a.js', savedVersionId: 'v7' });
  assert.deepEqual(api.calls, [{ method: 'POST', path: `${base}/versions/v3/restore`, body: {} }]);
});

test('undo: restores the saved version id, and makes no call when there is nothing to undo', async () => {
  const api = fakeApi(() => ({ ok: true, path: 'a.js', savedVersionId: null }));
  const h = createHistoryApi(api, P);
  await h.undo('v7');
  assert.deepEqual(api.calls, [{ method: 'POST', path: `${base}/versions/v7/restore`, body: {} }]);
  for (const bad of [null, undefined, '', 0, 42, {}]) {
    await assert.rejects(h.undo(bad), /Nothing to undo/);
  }
  assert.equal(api.calls.length, 1, 'no request for a missing id');
});

test('project id is encoded in every route', async () => {
  const api = fakeApi(() => ({ versions: [], files: [] }));
  const h = createHistoryApi(api, 'a b/c');
  await h.list('x');
  await h.deleted();
  assert.ok(api.calls.every((c) => c.path.startsWith('/api/projects/a%20b%2Fc/history')));
});

test('errors from the server reach the caller unchanged, so the panel can show them', async () => {
  const api = fakeApi(() => { throw new ApiError(409, 'A folder is in the way at this path'); });
  await assert.rejects(createHistoryApi(api, P).restore('v1'), (e) => e.status === 409 && e.message === 'A folder is in the way at this path');
  const notFound = fakeApi(() => { throw new ApiError(404, 'Not found'); });
  await assert.rejects(createHistoryApi(notFound, P).get('nope'), (e) => e.status === 404);
});

test('historyErrorMessage: plain words for each status the history routes return', () => {
  assert.equal(historyErrorMessage(new ApiError(404, 'Not found')), 'That version no longer exists.');
  assert.match(historyErrorMessage(new ApiError(403, 'Forbidden')), /role/);
  assert.match(historyErrorMessage(new ApiError(401, 'x')), /sign in/i);
  assert.equal(historyErrorMessage(new ApiError(409, 'A folder is in the way')), 'A folder is in the way');
  assert.equal(historyErrorMessage(new ApiError(400, 'path: required')), 'path: required');
  assert.equal(historyErrorMessage(new ApiError(500, 'Request failed (500)')), 'Request failed (500)');
});

test('historyErrorMessage: a network failure (no status) says the server was not reached', () => {
  assert.match(historyErrorMessage(new TypeError('Failed to fetch')), /Could not reach the server/);
  assert.match(historyErrorMessage(undefined), /Could not reach the server/);
});
