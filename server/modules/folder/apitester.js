// API tester for a linked folder: sends one HTTP request from this computer (so a local dev server and any site work,
// with no browser CORS rules in the way) and returns the status, headers, body and time. Saved requests are kept per
// project in Kiln's database on this computer, never in the folder, so a header with a token is not committed by mistake.
// The page is src/apitester. Only the desktop app on This computer turns the folder module on (config.folderLocal).
import { HttpError } from '../../lib/http.js';

export const APITESTER_MIGRATION = {
  id: 'folder-004',
  sql: `CREATE TABLE folder_requests (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      data TEXT NOT NULL,           -- JSON: { method, url, headers: [[name, value]], body }
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, name)
    );`,
};

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const TIMEOUT_MS = 30000;
const MAX_BODY_IN = 1 << 20;   // what can be sent
const MAX_BODY_OUT = 2 << 20;  // what is shown back; the rest is cut
const MAX_SAVED = 200;
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

// Checks a request from the page. Returns { method, url, headers, body } or throws a 400 the page shows.
export function checkRequest(r) {
  const method = String(r?.method ?? '').toUpperCase();
  if (!METHODS.includes(method)) throw new HttpError(400, `Choose a method: ${METHODS.join(', ')}.`);
  let url;
  try { url = new URL(String(r?.url ?? '').trim()); } catch { throw new HttpError(400, 'Enter a full address, such as http://localhost:3000/api.'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new HttpError(400, 'Only http and https addresses can be sent.');
  const headers = [];
  for (const h of Array.isArray(r?.headers) ? r.headers : []) {
    const [name, value] = [String(h?.[0] ?? '').trim(), String(h?.[1] ?? '')];
    if (!name) continue;
    if (!TOKEN.test(name)) throw new HttpError(400, `"${name}" is not a header name.`);
    if (/[\r\n\0]/.test(value)) throw new HttpError(400, `The value of ${name} cannot have a line break.`);
    headers.push([name, value]);
  }
  if (headers.length > 100) throw new HttpError(400, 'At most 100 headers.');
  const body = r?.body == null ? '' : String(r.body);
  if (Buffer.byteLength(body) > MAX_BODY_IN) throw new HttpError(400, 'The body can be at most 1 MB.');
  if (body && (method === 'GET' || method === 'HEAD')) throw new HttpError(400, `A ${method} request cannot have a body. Use POST, PUT or PATCH.`);
  return { method, url: url.href, headers, body };
}

const isText = (type) => !type || /^text\/|json|xml|javascript|ecmascript|x-www-form-urlencoded|graphql|yaml|csv/i.test(type);

// Sends it. The answer is always 200 for the page; a request that never got an answer comes back as { error }.
export async function send(input, fetchFn = fetch) {
  const r = checkRequest(input);
  const t0 = performance.now();
  let res;
  try {
    res = await fetchFn(r.url, { method: r.method, headers: r.headers, body: r.body || undefined, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const cause = e?.cause?.code || e?.cause?.message || '';
    const msg = e?.name === 'TimeoutError' ? `No answer in ${TIMEOUT_MS / 1000} seconds.`
      : cause === 'ECONNREFUSED' ? 'Nothing is listening at that address. Is the server running?'
      : cause === 'ENOTFOUND' ? 'That host name was not found.'
      : `The request failed: ${cause || e?.message || 'no answer'}.`;
    return { error: msg, ms: Math.round(performance.now() - t0) };
  }
  // Read up to the limit, then stop reading, so a huge download never fills memory.
  // A body that stops half way (the timeout, a dropped connection, a stream that never ends) keeps what arrived, with a line why.
  const chunks = []; let size = 0, truncated = false, bodyError = null;
  if (res.body) {
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BODY_OUT) { chunks.push(value.subarray(0, value.length - (size - MAX_BODY_OUT))); truncated = true; await reader.cancel().catch(() => {}); break; }
        chunks.push(value);
      }
    } catch (e) {
      truncated = true;
      bodyError = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? `The body was still arriving after ${TIMEOUT_MS / 1000} seconds, so it was cut there.`
        : `The body stopped arriving: ${e?.cause?.code || e?.message || 'the connection closed'}.`;
      await reader.cancel().catch(() => {});
    }
  }
  const ms = Math.round(performance.now() - t0);
  const buf = Buffer.concat(chunks);
  const type = res.headers.get('content-type') ?? '';
  const text = isText(type);
  return {
    status: res.status, statusText: res.statusText, url: res.url, redirected: res.redirected,
    headers: [...res.headers], ms, size: truncated ? null : buf.length, truncated,
    body: text ? buf.toString('utf8') : null, type, ...(bodyError ? { bodyError } : {}),
  };
}

// Saved requests, per project.
export function createSaved(db) {
  const list = (projectId) => ({
    requests: db.prepare('SELECT name, data, updated_at AS updatedAt FROM folder_requests WHERE project_id = ? ORDER BY name COLLATE NOCASE').all(projectId)
      .map((row) => ({ name: row.name, updatedAt: row.updatedAt, ...JSON.parse(row.data) })),
  });
  return {
    list,
    save(projectId, input) {
      const name = String(input?.name ?? '').trim();
      if (!name || name.length > 80 || /[\0-\x1f]/.test(name)) throw new HttpError(400, 'Give the request a name of up to 80 letters.');
      const r = checkRequest(input);
      const exists = db.prepare('SELECT 1 FROM folder_requests WHERE project_id = ? AND name = ?').get(projectId, name);
      if (!exists && db.prepare('SELECT COUNT(*) AS n FROM folder_requests WHERE project_id = ?').get(projectId).n >= MAX_SAVED) throw new HttpError(400, `At most ${MAX_SAVED} saved requests in a project.`);
      db.prepare('INSERT OR REPLACE INTO folder_requests (project_id, name, data, updated_at) VALUES (?,?,?,?)').run(projectId, name, JSON.stringify(r), Date.now());
      return list(projectId);
    },
    remove(projectId, name) {
      db.prepare('DELETE FROM folder_requests WHERE project_id = ? AND name = ?').run(projectId, String(name ?? ''));
      return list(projectId);
    },
  };
}
