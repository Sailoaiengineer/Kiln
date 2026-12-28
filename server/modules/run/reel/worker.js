// Runs the compiler off the main thread; see compileReelApart in index.js. The bytes go in and come out transferred, not cloned.
import { parentPort } from 'node:worker_threads';
import { compileBytes } from './index.js';
parentPort.on('message', (buf) => {
  const { meta, html } = compileBytes(buf);
  const copy = html ? html.slice() : null; // a copy: the view is into wasm memory, which the next compile reuses
  parentPort.postMessage({ meta, html: copy }, copy ? [copy.buffer] : []);
});
