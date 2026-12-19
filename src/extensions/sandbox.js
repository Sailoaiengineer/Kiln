// Opaque-origin srcdoc iframe sandbox for custom extensions:
// - sandbox="allow-scripts" ONLY (no allow-same-origin => opaque null origin, zero cookie/storage access)
// - Extension code runs in a dedicated Worker inside that iframe, never in the iframe window itself.
//   A window can navigate itself (location.href = 'https://evil/?' + files), which no CSP blocks;
//   a Worker has no navigable location, and inherits the frame's CSP, so connect-src 'none' and
//   script-src without hosts block fetch/XHR/WebSocket/EventSource/importScripts.
// - Extension code is delivered over postMessage after boot (never interpolated into <script>)
// - Strict e.source checks on every postMessage hop; host enforces permissions + live project role.

export const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; connect-src 'none'; img-src data:;";

// Runs inside the Worker. `send` reaches the host through the iframe relay.
const WORKER_SRC = `(function() {
  const send = (type, payload) => postMessage({ __kilnExt: true, type, payload });
  const handlers = new Map();
  let reqSeq = 1;
  let booted = false;
  const pending = new Map();

  function request(method, args) {
    return new Promise((resolve, reject) => {
      const reqId = reqSeq++;
      pending.set(reqId, { resolve, reject });
      send('rpc', { reqId, method, args });
    });
  }

  const api = {
    registerCommand(c) {
      if (!c || !c.id || typeof c.run !== 'function') return;
      const hid = 'cmd:' + c.id;
      handlers.set(hid, c.run);
      send('registerCommand', { id: c.id, label: c.label || c.id, handlerId: hid });
    },
    registerStatusItem(s) {
      if (!s || !s.id) return;
      const hid = typeof s.onClick === 'function' ? ('sb:' + s.id) : null;
      if (hid) handlers.set(hid, s.onClick);
      send('registerStatusItem', { id: s.id, text: s.text || '', title: s.title || '', handlerId: hid });
      return {
        update(next) { send('updateStatusItem', { id: s.id, next: next || {} }); },
      };
    },
    toast(msg, ic) { send('toast', { msg: String(msg || ''), ic: ic || '' }); },
    editor: {
      getActivePath: () => request('editor.getActivePath'),
      listFiles: () => request('editor.listFiles'),
      getText: (path) => request('editor.getText', [path]),
      setText: (path, text) => request('editor.setText', [path, text]),
      openFile: (path, line) => request('editor.openFile', [path, line]),
    },
  };

  self.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || !msg.__kilnHost) return;
    if (msg.type === 'boot' && !booted) {
      booted = true;
      try {
        const fn = new Function('api', String(msg.code || ''));
        fn(api);
        send('ready', {});
      } catch (err) {
        send('error', { message: String(err && err.message || err) });
      }
    } else if (msg.type === 'rpcResult') {
      const p = pending.get(msg.reqId);
      if (!p) return;
      pending.delete(msg.reqId);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    } else if (msg.type === 'invoke') {
      const fn = handlers.get(msg.handlerId);
      if (typeof fn === 'function') {
        try { fn(msg.arg); } catch (err) { send('error', { message: String(err && err.message || err) }); }
      }
    }
  });

  send('bootReady', {});
})();`;

export function buildSrcdoc() {
  // JSON + escaped "<" so the worker source can never close the <script> element.
  const src = JSON.stringify(WORKER_SRC).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}"></head><body><script>
(function() {
  let w;
  try {
    w = new Worker(URL.createObjectURL(new Blob([${src}], { type: 'text/javascript' })));
  } catch (err) {
    parent.postMessage({ __kilnExt: true, type: 'error', payload: { message: 'Extension sandbox could not start: ' + (err && err.message || err) } }, '*');
    return;
  }
  w.onmessage = (ev) => parent.postMessage(ev.data, '*');
  w.onerror = (ev) => { ev.preventDefault(); parent.postMessage({ __kilnExt: true, type: 'error', payload: { message: String(ev.message || 'Worker error') } }, '*'); };
  window.addEventListener('message', (ev) => {
    if (ev.source !== parent || !ev.data || !ev.data.__kilnHost) return;
    w.postMessage(ev.data);
  });
})();
<\/script></body></html>`;
}

export function mountSandboxedExtension({ extId, code, permissions = [], api, canWrite, onError }) {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return () => {};
  }
  const permSet = new Set(permissions);
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts'); // NO allow-same-origin => opaque null origin
  iframe.style.display = 'none';
  iframe.srcdoc = buildSrcdoc();

  const statusHandles = new Map();
  let codeSent = false;

  const onMessage = async (ev) => {
    if (ev.source !== iframe.contentWindow) return;
    const msg = ev.data;
    if (!msg || !msg.__kilnExt) return;
    const p = msg.payload || {};

    if (msg.type === 'bootReady' && !codeSent) {
      codeSent = true;
      iframe.contentWindow?.postMessage({ __kilnHost: true, type: 'boot', code: String(code || '') }, '*');
    } else if (msg.type === 'error') {
      onError?.(p.message || 'Sandbox error');
    } else if (msg.type === 'toast') {
      api.toast(p.msg, p.ic || undefined);
    } else if (msg.type === 'registerCommand') {
      if (!permSet.has('commands')) return;
      api.registerCommand({
        id: String(p.id),
        label: String(p.label || p.id),
        run: () => iframe.contentWindow?.postMessage({ __kilnHost: true, type: 'invoke', handlerId: p.handlerId }, '*'),
      });
    } else if (msg.type === 'registerStatusItem') {
      if (!permSet.has('status:item')) return;
      const handle = api.registerStatusItem({
        id: String(p.id),
        text: String(p.text || ''),
        title: String(p.title || ''),
        onClick: p.handlerId ? () => iframe.contentWindow?.postMessage({ __kilnHost: true, type: 'invoke', handlerId: p.handlerId }, '*') : null,
      });
      if (handle) statusHandles.set(String(p.id), handle);
    } else if (msg.type === 'updateStatusItem') {
      if (!permSet.has('status:item')) return;
      statusHandles.get(String(p.id))?.update({ text: String(p.next?.text ?? ''), title: String(p.next?.title ?? '') });
    } else if (msg.type === 'rpc') {
      const reply = (result, error) => {
        iframe.contentWindow?.postMessage({ __kilnHost: true, type: 'rpcResult', reqId: p.reqId, result, error }, '*');
      };
      try {
        const args = Array.isArray(p.args) ? p.args : [];
        if (p.method === 'editor.getActivePath') {
          if (!permSet.has('files:read')) return reply(null, 'Missing files:read permission');
          reply(api.editor.getActivePath());
        } else if (p.method === 'editor.listFiles') {
          if (!permSet.has('files:read')) return reply(null, 'Missing files:read permission');
          reply(api.editor.listFiles());
        } else if (p.method === 'editor.getText') {
          if (!permSet.has('files:read')) return reply(null, 'Missing files:read permission');
          reply(api.editor.getText(String(args[0] || '')));
        } else if (p.method === 'editor.setText') {
          if (!permSet.has('files:write')) return reply(null, 'Missing files:write permission');
          if (!canWrite?.()) return reply(null, 'Your project role cannot write files');
          await api.editor.setText(String(args[0] || ''), String(args[1] ?? ''), extId);
          reply(true);
        } else if (p.method === 'editor.openFile') {
          if (!permSet.has('files:read')) return reply(null, 'Missing files:read permission');
          api.editor.openFile(String(args[0] || ''), args[1] ? Number(args[1]) : undefined);
          reply(true);
        } else {
          reply(null, 'Unknown RPC method');
        }
      } catch (err) {
        reply(null, String(err?.message || err));
      }
    }
  };

  window.addEventListener('message', onMessage);
  document.body.appendChild(iframe);

  return () => {
    window.removeEventListener('message', onMessage);
    iframe.remove();
  };
}
