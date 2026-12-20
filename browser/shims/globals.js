// Node globals the server code expects (Buffer, process). Imported first by the host.
import { Buffer } from 'buffer';
// The 'buffer' package has no base64url; Node does, and the server uses it for ids and tokens.
const toStr = Buffer.prototype.toString;
Buffer.prototype.toString = function (enc, ...rest) {
  if (enc === 'base64url') return toStr.call(this, 'base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return toStr.call(this, enc, ...rest);
};
const from = Buffer.from;
Buffer.from = function (v, enc, ...rest) {
  if (enc === 'base64url' && typeof v === 'string') return from.call(Buffer, v.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return from.call(Buffer, v, enc, ...rest);
};
const byteLength = Buffer.byteLength;
Buffer.byteLength = (s, enc) => (typeof s === 'string' && (!enc || enc === 'utf8') ? new TextEncoder().encode(s).length : byteLength(s, enc));
globalThis.Buffer = Buffer;
globalThis.process ??= { env: { NODE_ENV: 'development' }, platform: 'browser', versions: {}, cwd: () => '/', nextTick: (f, ...a) => queueMicrotask(() => f(...a)) };
globalThis.global ??= globalThis;
