// The API tab with a stand-in host: the form, Send, the answer, and saved requests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountApiTester } from './apitester-view.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup({ linked = true, canEdit = true, answer } = {}) {
  const on = {};
  const host = { innerHTML: '', addEventListener: (t, f) => { on[t] = f; }, removeEventListener: () => {}, querySelector: () => null };
  const calls = [];
  let saved = [{ name: 'health', method: 'GET', url: 'http://localhost:3000/health', headers: [['Accept', 'text/plain']], body: '' }];
  const api = {
    get: async (url) => { calls.push(['GET', url]); return { requests: saved }; },
    post: async (url, body) => {
      calls.push(['POST', url, body]);
      if (url.endsWith('/http/send')) { if (answer instanceof Error) throw answer; return answer ?? { status: 201, statusText: 'Created', headers: [['content-type', 'application/json']], body: '{"id":7,"name":"<b>x</b>"}', type: 'application/json', ms: 12, size: 26, truncated: false, redirected: false }; }
      if (url.endsWith('/delete')) { saved = saved.filter((r) => r.name !== body.name); return { requests: saved }; }
      saved = [...saved.filter((r) => r.name !== body.name), body]; return { requests: saved };
    },
  };
  const view = mountApiTester(host, { api, project: () => ({ id: 'p1', linked, canEdit }) });
  const type = (ap, value) => on.input({ target: { dataset: { ap }, value } });
  const click = async (ap, v) => { on.click({ target: { closest: () => ({ tagName: 'BUTTON', dataset: { ap, v } }) } }); await tick(); await tick(); };
  return { host, view, calls, type, click, on, choose: async (name) => { on.change({ target: { dataset: { ap: 'pick' }, value: name } }); await tick(); } };
}

test('a POST with a header and a JSON body is sent, and the answer is shown escaped and indented', async () => {
  const w = setup(); w.view.render(); await tick();
  assert.match(w.host.innerHTML, /GET health/, 'saved requests are listed');
  w.on.change({ target: { dataset: { ap: 'method' }, value: 'POST' } });
  w.type('url', ' http://localhost:3000/users ');
  w.type('headers', 'Authorization: Bearer t0k\n# X-Off: 1');
  w.type('body', '{"name":"Ana"}');
  await w.click('send');
  assert.deepEqual(w.calls.find((c) => c[1].endsWith('/http/send')), ['POST', '/api/folder/p1/http/send',
    { method: 'POST', url: 'http://localhost:3000/users', headers: [['Authorization', 'Bearer t0k'], ['Content-Type', 'application/json']], body: '{"name":"Ana"}' }]);
  const h = w.host.innerHTML;
  assert.match(h, /ap-ok">201 Created/);
  assert.match(h, /12 ms, 26 B/);
  assert.match(h, /&quot;name&quot;: &quot;&lt;b&gt;x&lt;\/b&gt;&quot;/, 'indented, and never markup');
  await w.click('view', 'headers');
  assert.match(w.host.innerHTML, /<th>content-type<\/th>/);
});

test('a header typo is shown before anything is sent; a failed request says why', async () => {
  const w = setup(); w.view.render(); await tick();
  w.type('headers', 'Accept application/json');
  w.on.keydown({ key: 'Enter', ctrlKey: true, target: { dataset: { ap: 'url' } }, preventDefault() {} }); await tick();
  assert.ok(!w.calls.some((c) => c[1].endsWith('/send')));
  const dead = setup({ answer: { error: 'Nothing is listening at that address. Is the server running?', ms: 3 } }); dead.view.render(); await tick();
  await dead.click('send');
  assert.match(dead.host.innerHTML, /role="alert">Nothing is listening/);
});

test('open a saved request, save it under a new name, and delete one', async () => {
  const w = setup(); w.view.render(); await tick();
  await w.choose('health');
  assert.equal(w.view.form.url, 'http://localhost:3000/health');
  assert.equal(w.view.form.headers, 'Accept: text/plain');
  w.type('name', 'health 2');
  await w.click('save');
  assert.deepEqual(w.calls.at(-1)[2].name, 'health 2');
  assert.match(w.host.innerHTML, /GET health 2/);
  await w.click('delete');
  assert.deepEqual(w.calls.at(-1), ['POST', '/api/folder/p1/http/requests/delete', { name: 'health 2' }]);
  assert.doesNotMatch(w.host.innerHTML, /health 2/);
});

test('not a folder on This computer: it says so; a Viewer cannot send', async () => {
  const w = setup({ linked: false }); w.view.render();
  assert.match(w.host.innerHTML, /folder opened on This computer/);
  const v = setup({ canEdit: false }); v.view.render(); await tick();
  assert.match(v.host.innerHTML, /data-ap="send" disabled/);
});

test('switching projects forgets the saved pick, so Delete cannot remove a same-named request of the new project', async () => {
  let id = 'p1';
  const host = { innerHTML: '', addEventListener: (t, f) => { host[t] = f; }, removeEventListener: () => {}, querySelector: () => null };
  const api = { get: async () => ({ requests: [{ name: 'health', method: 'GET', url: 'http://x/', headers: [], body: '' }] }), post: async () => ({ requests: [] }) };
  const view = mountApiTester(host, { api, project: () => ({ id, linked: true, canEdit: true }) });
  view.render(); await tick();
  host.change({ target: { dataset: { ap: 'pick' }, value: 'health' } }); await tick();
  assert.match(host.innerHTML, /data-ap="delete" >/);
  id = 'p2'; view.render();
  assert.match(host.innerHTML, /data-ap="delete" disabled/);
});
