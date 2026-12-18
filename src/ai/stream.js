// Client for POST /api/ai/chat with stream: true. The server answers with SSE: delta, done or error events.
import { getToken, setToken, ApiError } from '../api.js';

// SSE parser: feed text in any chunks, get back { event, data } records. Same rules as the server's parser
// (CRLF, LF or CR endings, comments, multi-line data), so it is shared by the tests and the stream reader.
export function parseSse() {
  let buf = '';
  let event = '';
  let data = null;
  let out = [];
  const line = (l) => {
    if (l === '') { if (data !== null) out.push({ event: event || 'message', data }); event = ''; data = null; return; }
    if (l[0] === ':') return;
    const i = l.indexOf(':');
    const field = i < 0 ? l : l.slice(0, i);
    const value = i < 0 ? '' : l.slice(i + 1).replace(/^ /, '');
    if (field === 'data') data = data === null ? value : `${data}\n${value}`;
    else if (field === 'event') event = value;
  };
  return {
    push(chunk, final = false) {
      buf += chunk;
      let m;
      while ((m = /\r\n|\r|\n/.exec(buf))) {
        if (m[0] === '\r' && m.index === buf.length - 1 && !final) break; // may be the first half of CRLF
        line(buf.slice(0, m.index));
        buf = buf.slice(m.index + m[0].length);
      }
      const events = out;
      out = [];
      return events;
    },
  };
}

// Resolves { usage, costUsd, remainingUsd } after the last delta. onDelta(text) runs per text piece.
// Rejects with an ApiError (.status, server message) for JSON errors and error events, and with an AbortError on abort.
export async function streamChat(body, { onDelta, signal } = {}) {
  const headers = { 'content-type': 'application/json', accept: 'text/event-stream' };
  const t = getToken();
  if (t) headers.authorization = `Bearer ${t}`;
  const r = await fetch('/api/ai/chat', { method: 'POST', headers, body: JSON.stringify({ ...body, stream: true }), signal });
  if (!r.ok) {
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (r.status === 401) { setToken(null); dispatchEvent(new CustomEvent('kiln:signed-out')); }
    throw new ApiError(r.status, data?.error ?? `Request failed (${r.status})`, data);
  }

  let result = null;
  const handle = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'delta') onDelta?.(msg.text);
    else if (msg.type === 'done') result = { usage: msg.usage, costUsd: msg.costUsd, remainingUsd: msg.remainingUsd };
    else if (msg.type === 'error') throw new ApiError(msg.status, msg.message, msg);
  };
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  const sse = parseSse();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      for (const ev of done ? sse.push(dec.decode(), true) : sse.push(dec.decode(value, { stream: true }))) if (ev.data) handle(ev);
      if (done) break;
    }
  } catch (e) {
    if (signal?.aborted) throw new DOMException('The request was aborted', 'AbortError');
    throw e;
  } finally {
    reader.cancel().catch(() => {});
  }
  if (!result) throw new ApiError(502, 'The AI response ended before it finished. Try again.');
  return result;
}
