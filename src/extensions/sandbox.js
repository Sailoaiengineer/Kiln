// Runs web extension code away from Kiln's page:
// - an iframe with sandbox="allow-scripts" only (no allow-same-origin), so it has an opaque origin: no cookies,
//   no storage, no access to Kiln's DOM or session token;
// - the code runs in a Worker inside that frame. A Worker has no window to navigate, and inherits the frame's CSP,
//   whose connect-src 'none' blocks fetch, XHR, WebSocket and EventSource;
// - every message is checked to come from that frame.
import WORKER_SRC from './worker-host.js?raw';

export const SANDBOX_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; worker-src blob:; connect-src 'none'; img-src data:;";

export function srcdoc(workerSrc = WORKER_SRC) {
  // JSON with "<" escaped, so the worker text can never close the <script> element.
  const src = JSON.stringify(workerSrc).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}"></head><body><script>
(function () {
  var w;
  try { w = new Worker(URL.createObjectURL(new Blob([${src}], { type: 'text/javascript' }))); }
  catch (e) { parent.postMessage({ t: 'log', level: 'error', ext: '', msg: 'The extension sandbox could not start: ' + (e && e.message || e) }, '*'); return; }
  w.onmessage = function (ev) { parent.postMessage(ev.data, '*'); };
  w.onerror = function (ev) { ev.preventDefault(); parent.postMessage({ t: 'log', level: 'error', ext: '', msg: String(ev.message || 'Extension host error') }, '*'); };
  addEventListener('message', function (ev) { if (ev.source === parent) w.postMessage(ev.data); });
})();
<\/script></body></html>`;
}

// onMessage(msg) gets every message from the worker. Returns { post, stop }.
export function startSandbox(onMessage) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.title = 'Extension host';
  frame.style.display = 'none';
  frame.srcdoc = srcdoc();
  let ready = false;
  const queue = [];
  const listener = (ev) => {
    if (ev.source !== frame.contentWindow || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.t === 'boot') { ready = true; queue.splice(0).forEach((m) => frame.contentWindow.postMessage(m, '*')); return; }
    onMessage(ev.data);
  };
  addEventListener('message', listener);
  document.body.appendChild(frame);
  return {
    post(m) { if (ready) frame.contentWindow?.postMessage(m, '*'); else queue.push(m); },
    stop() { removeEventListener('message', listener); frame.remove(); },
  };
}
