// Sandbox for extension code: one iframe per extension, with the code in a Worker inside it.
// - sandbox="allow-scripts" only (no allow-same-origin: an opaque origin, no cookies, storage or token).
// - The code runs in a Worker, not in the frame window: a window could navigate itself and leak files; a Worker cannot.
// - CSP: connect-src 'none' (no fetch, XHR, WebSocket), no form submits, no base URL, images only data:.
// - Every message is checked by the host (manifest.js checkFrameMessage) before it acts. The frame's own UI is
//   rendered here: it holds the person's code, so it is rebuilt from a list of safe elements and attributes. Without that,
//   a link, a <meta refresh> or an onerror in it could open an outside address with that code in it, which no CSP blocks.

// {nonce}: only the frame's own script runs, never one inside the HTML an extension draws (onerror, onload and so on).
export const SANDBOX_CSP = "default-src 'none'; script-src 'nonce-{nonce}' 'unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; connect-src 'none'; img-src data:; form-action 'none'; base-uri 'none';";

// Runs inside the Worker. `kiln` is the API extension code sees (see docs/EXTENSIONS.md).
const WORKER_SRC = `(function () {
  const send = (type, payload) => postMessage({ __kilnExt: true, type, payload });
  const fail = (err) => send('error', { message: String((err && err.message) || err) });
  const pending = new Map();
  const handlers = new Map();
  const listeners = new Map();
  let reqSeq = 1;
  let activate = null;
  const rpc = (method, args) => new Promise((resolve, reject) => {
    const reqId = reqSeq++;
    pending.set(reqId, { resolve, reject });
    send('rpc', { reqId, method, args: args || [] });
  });
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const kiln = {
    esc,
    onActivate(fn) { if (typeof fn === 'function') activate = fn; },
    on(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); },
    onCommand(id, fn) { if (typeof fn === 'function') handlers.set('cmd:' + String(id), fn); },
    files: {
      list: () => rpc('files.list'),
      read: (path) => rpc('files.read', [String(path)]),
      write: (path, content) => rpc('files.write', [String(path), String(content)]),
    },
    editor: {
      getActiveFile: () => rpc('editor.getActiveFile'),
      insert: (text) => rpc('editor.insert', [String(text)]),
    },
    statusBar: { set: (text) => rpc('statusBar.set', [String(text)]) },
    ui: { render: (html) => rpc('ui.render', [String(html)]) },
    theme: { apply: (vars) => rpc('theme.apply', [vars]) },
  };
  const run = (fn, arg) => Promise.resolve().then(() => fn(arg)).catch(fail);
  self.addEventListener('unhandledrejection', (ev) => { ev.preventDefault(); fail(ev.reason); });
  self.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || !msg.__kilnHost) return;
    if (msg.type === 'boot') {
      try {
        new Function('kiln', String(msg.code || ''))(kiln);
      } catch (err) { fail(err); return; }
      Promise.resolve().then(() => (activate ? activate() : null)).then(() => send('ready', {}), fail);
    } else if (msg.type === 'rpcResult') {
      const p = pending.get(msg.reqId);
      if (!p) return;
      pending.delete(msg.reqId);
      if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.result);
    } else if (msg.type === 'invoke') {
      const fn = handlers.get('cmd:' + String(msg.cmd));
      if (fn) run(fn, msg.arg);
    } else if (msg.type === 'event') {
      for (const fn of listeners.get(msg.name) || []) run(fn, msg.arg);
    }
  });
  send('bootReady', {});
})();`;

export function buildSrcdoc() {
  const nonce = crypto.randomUUID();
  // JSON, with "<" escaped, so the worker source can never close the <script> element.
  const src = JSON.stringify(WORKER_SRC).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP.replace('{nonce}', nonce)}"><style>
html,body{margin:0;background:#181818;color:#CCCCCC;font:12px/1.45 system-ui,"Segoe WPC","Segoe UI",sans-serif}
body{padding:6px 0}
button{font:inherit}
button:focus-visible{outline:1px solid #0078D4;outline-offset:1px}
.ext-list{display:grid;gap:2px;padding:0 6px}
.ext-row{display:flex;align-items:center;gap:8px;width:100%;padding:5px 8px;border:1px solid transparent;border-radius:2px;background:transparent;color:#CCCCCC;text-align:left;cursor:pointer}
.ext-row:hover{background:#2A2D2E;border-color:#3C3C3C}
.ext-main{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ext-meta{flex:none;color:#9D9D9D;font:11px/1.4 Menlo,Consolas,monospace;white-space:nowrap}
.ext-tag{flex:none;padding:1px 5px;border-radius:2px;background:#37373D;color:#CCCCCC;font-size:10px;font-weight:700}
.ext-tag-todo{background:rgba(204,167,0,.25);color:#CCA700}
.ext-tag-fixme{background:rgba(248,81,73,.25);color:#F85149}
.ext-tag-hack{background:rgba(168,85,247,.25);color:#D8B4FE}
.ext-tag-note{background:rgba(0,120,212,.25);color:#4DAAFC}
.ext-empty{padding:12px 10px;color:#6E7681;font-size:11px}
.ext-section{padding:8px 10px;border-bottom:1px solid #2B2B2B}
.ext-head{margin:6px 0 4px;color:#9D9D9D;font-size:11px;font-weight:700;text-transform:uppercase}
.ext-kv{display:flex;justify-content:space-between;gap:12px;padding:2px 0}
.ext-kv span:last-child{color:#9D9D9D;font:11px/1.4 Menlo,Consolas,monospace}
.ext-btn{height:24px;margin-right:6px;padding:0 10px;border:1px solid #3C3C3C;border-radius:2px;background:#313131;color:#CCCCCC;cursor:pointer}
.ext-btn:hover{background:#3C3C3C}
.ext-actions{margin-top:8px}
.ext-status{margin:6px 0;color:#CCCCCC}
.ext-md{padding:8px 10px;line-height:1.6}
.ext-md h1,.ext-md h2,.ext-md h3{margin:.6em 0 .3em;color:#E0E0E0}
.ext-md code{padding:1px 4px;border-radius:2px;background:#2B2B2B;font-family:Menlo,Consolas,monospace}
</style></head><body><div id="kiln-ui"></div><script nonce="${nonce}">
(function () {
  let w;
  try {
    w = new Worker(URL.createObjectURL(new Blob([${src}], { type: 'text/javascript' })));
  } catch (err) {
    parent.postMessage({ __kilnExt: true, type: 'error', payload: { message: 'Extension sandbox could not start' } }, '*');
    return;
  }
  w.onmessage = (ev) => parent.postMessage(ev.data, '*');
  w.onerror = (ev) => { ev.preventDefault(); parent.postMessage({ __kilnExt: true, type: 'error', payload: { message: String(ev.message || 'Worker error') } }, '*'); };
  const ui = document.getElementById('kiln-ui');
  const TAGS = new Set('DIV SPAN P H1 H2 H3 H4 H5 H6 UL OL LI DL DT DD TABLE THEAD TBODY TFOOT TR TH TD CAPTION B I U S STRONG EM SMALL SUB SUP MARK CODE PRE KBD BLOCKQUOTE BR HR BUTTON INPUT TEXTAREA SELECT OPTION OPTGROUP LABEL FIELDSET LEGEND PROGRESS METER IMG A DETAILS SUMMARY SECTION ARTICLE HEADER FOOTER NAV STYLE'.split(' '));
  const ATTRS = new Set('class id style title role type value placeholder checked disabled selected readonly multiple name for min max step rows cols colspan rowspan alt width height open tabindex'.split(' '));
  // Parsed in a <template>, where nothing loads or runs, and moved over as nodes, never as text again.
  function clean(html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    for (const el of [...t.content.querySelectorAll('*')]) {
      if (!TAGS.has(el.nodeName)) { el.remove(); continue; }
      for (const a of [...el.attributes]) {
        const n = a.name;
        if (ATTRS.has(n) || n.startsWith('data-') || n.startsWith('aria-') || (n === 'src' && el.nodeName === 'IMG' && a.value.startsWith('data:image/'))) continue;
        el.removeAttribute(n);
      }
    }
    return t.content;
  }
  window.addEventListener('message', (ev) => {
    if (ev.source !== parent || !ev.data || !ev.data.__kilnHost) return;
    if (ev.data.type === 'ui') { ui.replaceChildren(clean(String(ev.data.html || ''))); return; }
    w.postMessage(ev.data);
  });
  // Buttons with data-cmd run the extension's command; rows with data-open ask Kiln to open the file. Links never navigate.
  ui.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('a')) e.preventDefault();
    const cmd = e.target.closest && e.target.closest('[data-cmd]');
    if (cmd) { w.postMessage({ __kilnHost: true, type: 'invoke', cmd: cmd.dataset.cmd, arg: cmd.dataset.arg == null ? null : cmd.dataset.arg }); return; }
    const open = e.target.closest && e.target.closest('[data-open]');
    if (open) parent.postMessage({ __kilnExt: true, type: 'open', payload: { path: open.dataset.open, line: Number(open.dataset.line) || 1 } }, '*');
  });
  document.addEventListener('submit', (e) => e.preventDefault(), true);
})();
<\/script></body></html>`;
}

// Makes the frame for one extension. onMessage(data, { sourceOk }) gets every message from the window, checked by the host.
// Returns { frame, post(msg), dispose() }. The frame starts hidden; the host shows it when the panel opens.
export function mountFrame({ extId, parent, onMessage }) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts'); // no allow-same-origin: opaque origin
  frame.className = 'ext-frame';
  frame.dataset.ext = extId;
  frame.title = `Extension: ${extId}`;
  frame.hidden = true;
  frame.srcdoc = buildSrcdoc();
  const onWin = (ev) => onMessage(ev.data, { sourceOk: ev.source === frame.contentWindow });
  window.addEventListener('message', onWin);
  parent.appendChild(frame);
  return {
    frame,
    post(msg) { frame.contentWindow?.postMessage({ __kilnHost: true, ...msg }, '*'); },
    dispose() { window.removeEventListener('message', onWin); frame.remove(); },
  };
}
