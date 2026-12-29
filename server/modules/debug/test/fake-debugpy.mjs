#!/usr/bin/env node
// Test stand-in for `python -m debugpy.adapter`: speaks the Debug Adapter Protocol on stdio the way debugpy does
// (launch is answered only after configurationDone), for a program that stops once at its first breakpoint.
let buf = Buffer.alloc(0), seq = 0, launchSeq = null, bps = [];
const out = (m) => { const b = Buffer.from(JSON.stringify({ seq: ++seq, ...m })); process.stdout.write(`Content-Length: ${b.length}\r\n\r\n`); process.stdout.write(b); };
const reply = (req, body = {}, success = true) => out({ type: 'response', request_seq: req.seq, command: req.command, success, body });
const event = (name, body = {}) => out({ type: 'event', event: name, body });
let program = '';
process.stdin.on('data', (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const end = buf.indexOf('\r\n\r\n');
    if (end < 0) return;
    const len = Number(/Content-Length: (\d+)/.exec(buf.subarray(0, end).toString())[1]);
    if (buf.length < end + 4 + len) return;
    const req = JSON.parse(buf.subarray(end + 4, end + 4 + len).toString());
    buf = buf.subarray(end + 4 + len);
    handle(req);
  }
});
function handle(req) {
  const a = req.arguments ?? {};
  switch (req.command) {
    case 'initialize': reply(req, { supportsConfigurationDoneRequest: true }); break;
    case 'launch': launchSeq = req; program = a.program; event('initialized'); break;
    case 'setBreakpoints': bps = a.breakpoints.map((b) => b.line); reply(req, { breakpoints: bps.map((line) => ({ verified: true, line })) }); break;
    case 'setExceptionBreakpoints': reply(req); break;
    case 'configurationDone':
      reply(req); reply(launchSeq);
      event('output', { category: 'stdout', output: 'before\n' });
      event('stopped', { reason: 'breakpoint', threadId: 7 });
      break;
    case 'stackTrace': reply(req, { stackFrames: [{ id: 1, name: '<module>', source: { path: program }, line: bps[0] ?? 1, column: 1 }] }); break;
    case 'scopes': reply(req, { scopes: [{ name: 'Locals', variablesReference: 5 }] }); break;
    case 'variables': reply(req, { variables: [{ name: 'x', value: '41', type: 'int', variablesReference: 0 }] }); break;
    case 'evaluate': reply(req, { result: a.expression === 'x + 1' ? '42' : '?', variablesReference: 0 }); break;
    case 'continue':
      if (a.threadId !== 7) return reply(req, { error: { format: 'wrong thread' } }, false);
      reply(req); event('continued', { threadId: 7 }); event('output', { category: 'stdout', output: 'after\n' }); event('exited', { exitCode: 0 }); event('terminated'); break;
    case 'disconnect': reply(req); process.exit(0); break;
    default: reply(req);
  }
}
