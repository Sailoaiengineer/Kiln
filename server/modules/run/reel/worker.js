// Runs compileReel off the main thread; see compileReelApart in index.js.
import { parentPort } from 'node:worker_threads';
import { compileReel } from './index.js';
parentPort.on('message', ({ files, entry }) => parentPort.postMessage(compileReel(files, entry)));
