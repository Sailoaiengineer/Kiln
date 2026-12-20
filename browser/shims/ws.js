// The 'ws' package, in memory: a server-side socket paired with a browser-side FakeWebSocket (see host.js).
import { EventEmitter } from 'events';
import { Buffer } from 'buffer';

export class ServerSocket extends EventEmitter {
  static OPEN = 1;
  constructor() { super(); this.readyState = 1; this.bufferedAmount = 0; this.peer = null; }
  send(data) {
    if (this.readyState !== 1) return;
    const copy = typeof data === 'string' ? data : new Uint8Array(data).slice();
    setTimeout(() => this.peer?._deliver(copy), 0);
  }
  ping() { setTimeout(() => this.emit('pong'), 0); }
  close(code = 1000, reason = '') { this._shut(code, reason); }
  terminate() { this._shut(1006, ''); }
  _shut(code, reason) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => { this.emit('close', code, Buffer.from(reason)); this.peer?._closed(code, reason); }, 0);
  }
  // From the browser side.
  _receive(data) {
    if (this.readyState !== 1) return;
    const isBinary = typeof data !== 'string';
    this.emit('message', Buffer.from(isBinary ? new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)) : data), isBinary);
  }
}
export const WebSocket = ServerSocket;
export class WebSocketServer extends EventEmitter {
  constructor(opts) { super(); this.opts = opts; }
  handleUpgrade(req, socket, head, cb) { cb(socket.serverSide); }
}
export default { WebSocket, WebSocketServer };
