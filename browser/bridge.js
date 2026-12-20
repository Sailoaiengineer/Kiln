// Routes the client's /api fetches and /ws, /yjs sockets to the in-page server. Everything else goes to the real network.
export function installBridge(app) {
  const realFetch = globalThis.fetch.bind(globalThis);
  const local = (u) => u.origin === location.origin && (u.pathname.startsWith('/api/') || u.pathname.startsWith('/preview/'));
  globalThis.fetch = async (input, init = {}) => {
    const req = input instanceof Request ? input : null;
    const u = new URL(req ? req.url : String(input), location.href);
    if (!local(u)) return realFetch(input, init);
    const method = (init.method ?? req?.method ?? 'GET').toUpperCase();
    const h = new Headers(init.headers ?? req?.headers ?? {});
    const headers = {}; h.forEach((v, k) => (headers[k] = v));
    let body = init.body ?? (req && method !== 'GET' ? await req.arrayBuffer() : null);
    if (body instanceof Blob) body = await body.arrayBuffer();
    if (typeof body === 'string') body = new TextEncoder().encode(body);
    else if (body instanceof ArrayBuffer) body = new Uint8Array(body);
    const r = await app.request(method, u.pathname + u.search, headers, body, init.signal ?? req?.signal);
    if (r.ok && method === 'POST' && /^\/api\/auth\/(signup|login)$/.test(u.pathname)) r.clone().json().then((d) => d?.token && ensureClaudeSource(app, d.token)).catch(() => {});
    return r;
  };

  const RealWS = globalThis.WebSocket;
  class FakeWebSocket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url, protocols) {
      super();
      const u = new URL(url, location.href);
      if (u.host !== location.host || !/^\/(ws|yjs\/)/.test(u.pathname)) return new RealWS(url, protocols);
      Object.assign(this, { url: String(url), readyState: 0, binaryType: 'blob', bufferedAmount: 0, protocol: '', extensions: '', onopen: null, onmessage: null, onclose: null, onerror: null });
      app.connect(url, this);
    }
    get CONNECTING() { return 0; } get OPEN() { return 1; } get CLOSING() { return 2; } get CLOSED() { return 3; }
    _fire(type, ev) { this['on' + type]?.(ev); this.dispatchEvent(ev); }
    _opened() { if (this.readyState !== 0) return; this.readyState = 1; this._fire('open', new Event('open')); }
    _deliver(data) {
      if (this.readyState !== 1) return;
      if (typeof data !== 'string') data = this.binaryType === 'arraybuffer' ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : new Blob([data]);
      this._fire('message', new MessageEvent('message', { data }));
    }
    _closed(code, reason) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this._fire('close', new CloseEvent('close', { code, reason, wasClean: code === 1000 }));
    }
    send(data) {
      if (this.readyState !== 1) throw new DOMException('WebSocket is not open', 'InvalidStateError');
      if (typeof data !== 'string' && !(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) throw new TypeError('Unsupported frame');
      const copy = typeof data === 'string' ? data : new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer, data.byteOffset ?? 0, data.byteLength).slice();
      setTimeout(() => this._server?._receive(copy), 0);
    }
    close(code = 1000, reason = '') {
      if (this.readyState >= 2) return;
      this.readyState = 2;
      this._server?.close(code, reason);
    }
  }
  globalThis.WebSocket = FakeWebSocket;
}

// Every account starts with the built-in Claude source, so the AI panel works without setup.
export async function ensureClaudeSource(app, token) {
  if (!token) return;
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const r = await app.request('GET', '/api/ai/keys', headers);
  if (!r.ok) return;
  const d = await r.json();
  const list = Array.isArray(d) ? d : d.keys ?? d.own ?? [];
  if (list.some((k) => k.provider === 'ollama')) return;
  await app.request('POST', '/api/ai/keys', headers, new TextEncoder().encode(JSON.stringify({ provider: 'ollama', label: 'Claude' })));
}
