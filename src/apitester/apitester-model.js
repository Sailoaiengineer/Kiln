// Pure helpers for the API tester (apitester-view.js). The server side is server/modules/folder/apitester.js.

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

// "Name: value" lines to [[name, value]]. Blank lines and lines starting with # are skipped; a line with no colon is an error.
export function parseHeaders(text) {
  const out = [];
  for (const [i, raw] of String(text ?? '').split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf(':');
    if (at <= 0) throw new Error(`Header line ${i + 1} needs a name, a colon and a value, such as Accept: application/json.`);
    out.push([line.slice(0, at).trim(), line.slice(at + 1).trim()]);
  }
  return out;
}
export const headersText = (list) => (list ?? []).map(([k, v]) => `${k}: ${v}`).join('\n');

// JSON bodies are shown indented; anything else as it came.
export function prettyBody(body, type) {
  if (body == null) return '';
  if (/json/i.test(type ?? '') || /^\s*[{[]/.test(body)) { try { return JSON.stringify(JSON.parse(body), null, 2); } catch { /* not JSON after all */ } }
  return body;
}

export function sizeText(n) {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// The status word VS Code's REST tools colour by: ok (2xx), moved (3xx), bad (4xx and 5xx).
export const statusKind = (s) => (s >= 200 && s < 300 ? 'ok' : s >= 300 && s < 400 ? 'moved' : 'bad');

// A body with no Content-Type header that looks like JSON gets one, as most API tools do.
export function withJsonType(headers, body) {
  if (!body || headers.some(([k]) => k.toLowerCase() === 'content-type')) return headers;
  try { JSON.parse(body); return [...headers, ['Content-Type', 'application/json']]; } catch { return headers; }
}
