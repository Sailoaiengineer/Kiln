// HTTP client for the Kiln server. The session token lives in localStorage; every call sends it as a Bearer header.
const KEY = 'kiln.token';
let memory = null; // used when the browser blocks site storage: the session then lasts until the page closes
export const getToken = () => { try { return localStorage.getItem(KEY); } catch { return memory; } };
export const setToken = (t) => { memory = t; try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch { /* kept in memory */ } };

export class ApiError extends Error {
  constructor(status, message, data) { super(message); this.status = status; this.data = data; }
}

export async function api(method, path, body, { raw = false, signal } = {}) {
  const headers = {};
  const t = getToken();
  if (t) headers.authorization = `Bearer ${t}`;
  let payload;
  if (body instanceof Blob || body instanceof ArrayBuffer) payload = body;
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(path, { method, headers, body: payload, signal });
  if (raw && r.ok) return r;
  const text = await r.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) {
    if (r.status === 401) { setToken(null); dispatchEvent(new CustomEvent('kiln:signed-out')); }
    throw new ApiError(r.status, data?.error ?? `Request failed (${r.status})`, data);
  }
  return data;
}

export const get = (p, o) => api('GET', p, undefined, o);
export const post = (p, b, o) => api('POST', p, b ?? {}, o);
export const patch = (p, b, o) => api('PATCH', p, b ?? {}, o);
export const put = (p, b, o) => api('PUT', p, b ?? {}, o);
export const del = (p, o) => api('DELETE', p, undefined, o);

// ws://host/<path>?token=... for WebSockets and iframe URLs.
export const wsUrl = (path) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(getToken() ?? '')}`;
