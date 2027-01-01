// A Debug Adapter Protocol client over a stream pair (an adapter's stdin and stdout): Content-Length framing,
// requests with promised responses, and events.
export function dapClient(input, output, onEvent, onRequest = () => null) {
  let buf = Buffer.alloc(0), seq = 0;
  const pending = new Map(); // seq -> { resolve, reject }
  const write = (msg) => {
    const body = Buffer.from(JSON.stringify({ seq: ++seq, ...msg }), 'utf8');
    output.write(`Content-Length: ${body.length}\r\n\r\n`);
    output.write(body);
    return seq;
  };
  input.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const len = Number(/Content-Length:\s*(\d+)/i.exec(buf.subarray(0, end).toString('latin1'))?.[1]);
      if (!Number.isFinite(len)) { buf = buf.subarray(end + 4); continue; }
      if (buf.length < end + 4 + len) return;
      let msg;
      try { msg = JSON.parse(buf.subarray(end + 4, end + 4 + len).toString('utf8')); } catch { msg = null; }
      buf = buf.subarray(end + 4 + len);
      if (!msg) continue;
      if (msg.type === 'response') {
        const p = pending.get(msg.request_seq);
        if (!p) continue;
        pending.delete(msg.request_seq);
        msg.success ? p.resolve(msg.body ?? {}) : p.reject(new Error(msg.body?.error?.format ?? msg.message ?? `${msg.command} failed`));
      } else if (msg.type === 'event') onEvent(msg.event, msg.body ?? {});
      else if (msg.type === 'request') { // the adapter asks us (runInTerminal, startDebugging): Kiln supports neither
        write({ type: 'response', request_seq: msg.seq, command: msg.command, success: false, message: onRequest(msg) ?? 'Not supported by Kiln' });
      }
    }
  });
  return {
    request(command, args = {}) {
      return new Promise((resolve, reject) => { pending.set(write({ type: 'request', command, arguments: args }), { resolve, reject }); });
    },
    // Every request still waiting fails (the adapter went away).
    fail(message) { for (const p of pending.values()) p.reject(new Error(message)); pending.clear(); },
  };
}
