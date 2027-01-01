// API tester: the API tab of the bottom panel, for a folder on This computer. Method, address, headers and body; Send
// (or Ctrl+Enter) asks the server to send it from this computer (server/modules/folder/apitester.js), so a local dev
// server works with no CORS rules in the way. The answer shows status, time, size, headers and body. Requests can be
// saved by name for the project; they are kept in Kiln on this computer, not in the folder.
// No CSS or icon imports (main.js brings apitester.css), so node:test can run it with a small stand-in page.
import { METHODS, parseHeaders, headersText, prettyBody, sizeText, statusKind, withJsonType } from './apitester-model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// host: the API tab's element. project() -> { id, linked, canEdit } or null. api: { get, post }.
export function mountApiTester(host, { project, api }) {
  const S = { forId: null, saved: [], pick: '', busy: false, res: null, error: '', view: 'body' };
  const F = { method: 'GET', url: 'http://localhost:3000/', headers: '', body: '', name: '' };

  function render() {
    const p = project();
    if (!p?.linked) { host.innerHTML = '<p class="ap-empty">The API tester works for a folder opened on This computer. Open a folder to use it.</p>'; S.forId = null; return; }
    if (S.forId !== p.id) { S.forId = p.id; S.saved = []; S.pick = ''; S.res = null; S.error = ''; loadSaved(); } // the last project's saved pick must not delete a same-named one here
    const edit = p.canEdit && !S.busy;
    host.innerHTML = `<div class="ap">
      <div class="ap-bar">
        <label class="sr" for="ap-method">Method</label>
        <select class="input ap-method" id="ap-method" data-ap="method">${METHODS.map((m) => `<option ${m === F.method ? 'selected' : ''}>${m}</option>`).join('')}</select>
        <label class="sr" for="ap-url">Address</label>
        <input class="input mono ap-url" id="ap-url" data-ap="url" value="${esc(F.url)}" spellcheck="false" autocomplete="off" placeholder="http://localhost:3000/api">
        <button class="btn primary" data-ap="send" ${edit ? '' : 'disabled'} title="Send (Ctrl+Enter)">${S.busy ? 'Sending…' : 'Send'}</button>
      </div>
      <div class="ap-saved">
        <label class="ap-lbl" for="ap-pick">Saved</label>
        <select class="input ap-pick" id="ap-pick" data-ap="pick"><option value="">${S.saved.length ? 'Choose a saved request' : 'No saved requests yet'}</option>${S.saved.map((r) => `<option value="${esc(r.name)}" ${r.name === S.pick ? 'selected' : ''}>${esc(r.method)} ${esc(r.name)}</option>`).join('')}</select>
        <label class="sr" for="ap-name">Name to save as</label>
        <input class="input ap-name" id="ap-name" data-ap="name" value="${esc(F.name)}" placeholder="Name" autocomplete="off">
        <button class="btn ghost" data-ap="save" ${edit ? '' : 'disabled'}>Save</button>
        <button class="btn ghost" data-ap="delete" ${edit && S.pick ? '' : 'disabled'}>Delete</button>
      </div>
      <div class="ap-split">
        <div class="ap-req">
          <label class="ap-lbl" for="ap-headers">Headers, one per line</label>
          <textarea class="input mono ap-text" id="ap-headers" data-ap="headers" spellcheck="false" placeholder="Accept: application/json">${esc(F.headers)}</textarea>
          <label class="ap-lbl" for="ap-body">Body</label>
          <textarea class="input mono ap-text" id="ap-body" data-ap="body" spellcheck="false" placeholder='{"name": "test"}'>${esc(F.body)}</textarea>
        </div>
        <div class="ap-res" aria-live="polite">${resHtml()}</div>
      </div>
    </div>`;
  }

  function resHtml() {
    if (S.error) return `<p class="ap-bad" role="alert">${esc(S.error)}</p>`;
    const r = S.res;
    if (!r) return '<p class="ap-empty">The answer shows here.</p>';
    if (r.error) return `<p class="ap-bad" role="alert">${esc(r.error)}</p><p class="ap-meta">${r.ms} ms</p>`;
    const body = r.body == null ? `<p class="ap-empty">A ${esc(r.type || 'file')} answer is not shown as text.</p>` : `<pre class="mono ap-pre">${esc(prettyBody(r.body, r.type))}</pre>`;
    const heads = `<table class="ap-heads">${r.headers.map(([k, v]) => `<tr><th>${esc(k)}</th><td class="mono">${esc(v)}</td></tr>`).join('')}</table>`;
    return `<div class="ap-status"><span class="ap-code ap-${statusKind(r.status)}">${r.status} ${esc(r.statusText)}</span>
      <span class="ap-meta">${r.ms} ms${r.size != null ? `, ${sizeText(r.size)}` : ''}${r.redirected ? `, moved to ${esc(r.url)}` : ''}</span>
      <span class="ap-tabs" role="tablist" aria-label="Answer"><button role="tab" class="ap-tab" data-ap="view" data-v="body" aria-selected="${S.view === 'body'}">Body</button><button role="tab" class="ap-tab" data-ap="view" data-v="headers" aria-selected="${S.view === 'headers'}">Headers (${r.headers.length})</button></span></div>
      ${r.truncated ? '<p class="ap-meta">Only the first 2 MB are shown.</p>' : ''}
      ${S.view === 'body' ? body : heads}`;
  }

  async function loadSaved() {
    const id = S.forId;
    try { const r = await api.get(`/api/folder/${id}/http/requests`); if (S.forId === id) { S.saved = r.requests; render(); } } catch { /* the list stays empty; Send still works */ }
  }

  // The request in the form, checked here first so a typo is shown before anything is sent.
  function request() {
    const headers = parseHeaders(F.headers);
    return { method: F.method, url: F.url.trim(), headers: withJsonType(headers, F.body.trim() ? F.body : ''), body: F.body };
  }

  async function sendNow() {
    const p = project(); if (!p?.linked || !p.canEdit || S.busy) return;
    let req;
    try { req = request(); } catch (e) { S.error = e.message; S.res = null; render(); return; }
    S.busy = true; S.error = ''; render();
    let res = null, error = '';
    try { res = await api.post(`/api/folder/${p.id}/http/send`, req); } catch (e) { error = e.message; }
    S.busy = false;
    if (S.forId === p.id) { S.res = res; S.error = error; if (res) S.view = 'body'; } // an answer for a project left meanwhile is dropped
    render();
  }

  async function saveNow() {
    const p = project(); if (!p?.linked) return;
    try {
      const r = await api.post(`/api/folder/${p.id}/http/requests`, { name: F.name.trim(), ...request() });
      S.saved = r.requests; S.pick = F.name.trim(); S.error = '';
    } catch (e) { S.error = e.message; }
    render();
  }

  async function deleteNow() {
    const p = project(); if (!p?.linked || !S.pick) return;
    try { S.saved = (await api.post(`/api/folder/${p.id}/http/requests/delete`, { name: S.pick })).requests; if (F.name.trim() === S.pick) F.name = ''; S.pick = ''; }
    catch (e) { S.error = e.message; }
    render();
  }

  function openSaved(name) {
    S.pick = name;
    const r = S.saved.find((x) => x.name === name);
    if (r) Object.assign(F, { method: r.method, url: r.url, headers: headersText(r.headers), body: r.body ?? '', name: r.name });
    render();
  }

  const onInput = (e) => { const k = e.target.dataset?.ap; if (k in F) F[k] = e.target.value; };
  const onChange = (e) => { const k = e.target.dataset?.ap; if (k === 'method') F.method = e.target.value; else if (k === 'pick') openSaved(e.target.value); };
  const onClick = (e) => {
    const b = e.target.closest?.('[data-ap]'); if (!b || b.tagName !== 'BUTTON') return;
    const a = b.dataset.ap;
    if (a === 'send') sendNow(); else if (a === 'save') saveNow(); else if (a === 'delete') deleteNow();
    else if (a === 'view') { S.view = b.dataset.v; render(); }
  };
  const onKey = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.dataset?.ap) { e.preventDefault(); sendNow(); } };
  host.addEventListener('input', onInput);
  host.addEventListener('change', onChange);
  host.addEventListener('click', onClick);
  host.addEventListener('keydown', onKey);
  return {
    render,
    form: F, // for tests
    dispose() { for (const [t, f] of [['input', onInput], ['change', onChange], ['click', onClick], ['keydown', onKey]]) host.removeEventListener(t, f); host.innerHTML = ''; },
  };
}
