// Client process for the scale test (scale.js). Plays a share of the online users: each opens /ws (subscribed to its
// project channel) and its project's Yjs document with awareness, then behaves like a person at work for the timed phase.
// Latency stamps use performance.timeOrigin + now(), which is the same wall clock in every process on the machine.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import WebSocket from 'ws';
import { connectY } from '../yclient.js';

export const FILE = 'scale.txt';
export const HIST_MS = 30_000; // histograms count whole milliseconds up to this; slower goes in the last bucket
const RATES = { cursorMs: +(process.env.KILN_SCALE_CURSOR_MS ?? 1000), typeMs: 500, chatMs: 120_000, httpMs: 30_000 };
const MARKER = /<(\d+):(\d+):(\d+(?:\.\d+)?)>/g;
const clock = () => performance.timeOrigin + performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

export const newHist = () => new Array(HIST_MS + 1).fill(0);
const record = (h, ms) => { h[Math.min(HIST_MS, Math.max(0, Math.round(ms)))]++; };

function every(periodMs, endAt, fn) {
  const phase = Math.random() * periodMs;
  const start = clock();
  let n = 0;
  const tick = () => {
    const due = start + phase + n * periodMs;
    if (due >= endAt) return;
    if (clock() >= due) { n++; fn(); }
    setTimeout(tick, Math.max(0, start + phase + n * periodMs - clock()));
  };
  setTimeout(tick, phase);
}

process.on('message', async ({ port, users, rampMs, startAt, seconds }) => {
  const hist = { ready: newHist(), typing: newHist(), chat: newHist(), http: newHist() };
  const errors = { connect: 0, closed: 0, http: 0 };
  const counts = { typed: 0, typingDue: 0, typingSeen: 0, chats: 0, chatDue: 0, chatSeen: 0, httpCalls: 0 };
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  let running = true;
  const base = `http://127.0.0.1:${port}`;
  // Each fake person gets its own address, so per-IP limits apply as they would to real people behind one proxy.
  const ipOf = (i) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
  const api = async (u, method, path, body) => {
    const t0 = clock();
    try {
      const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/json', 'x-forwarded-for': ipOf(u.n) }, body: body && JSON.stringify(body) });
      await r.arrayBuffer();
      if (!r.ok) errors.http++;
    } catch { errors.http++; }
    record(hist.http, clock() - t0); counts.httpCalls++;
  };

  const open = async (u) => {
    const t0 = clock();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${u.token}`);
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.t === 'chat.message' && m.message.userId !== u.userId) {
        const t = Number(/^t=(\d+(?:\.\d+)?)$/.exec(m.message.body)?.[1]);
        if (t) { record(hist.chat, clock() - t); counts.chatSeen++; }
      }
    });
    const hubReady = new Promise((res, rej) => {
      ws.once('open', () => { ws.send(JSON.stringify({ t: 'chat.subscribe', id: 's', channelIds: [u.channelId] })); });
      ws.on('message', (d) => { if (JSON.parse(d.toString()).id === 's') res(); });
      ws.once('error', rej); ws.once('close', () => rej(new Error('closed')));
    });
    const y = connectY(port, u.token, `project:${u.projectId}`);
    y.awareness.setLocalState({ user: { id: u.userId, name: `Scale ${u.n}` }, cursor: 0 });
    y.ws.on('message', (data) => {
      if (!running) return;
      for (const m of data.toString('latin1').matchAll(MARKER)) {
        if (Number(m[1]) === u.n) continue;
        record(hist.typing, clock() - Number(m[3])); counts.typingSeen++;
      }
    });
    await Promise.race([Promise.all([hubReady, y.synced]), sleep(30_000).then(() => { throw new Error('ready timeout'); })]);
    record(hist.ready, clock() - t0);
    for (const s of [ws, y.ws]) s.on('close', () => { if (running) errors.closed++; });
    return { ...u, ws, y };
  };

  // Ramp: people arrive spread over rampMs, not all in one tick.
  const t0 = clock();
  const opened = await Promise.all(users.map(async (u, i) => {
    await sleep(t0 + (rampMs * i) / users.length - clock());
    try { return await open(u); } catch { errors.connect++; return null; }
  }));
  const live = opened.filter(Boolean);
  process.send({ t: 'connected', live: live.length });

  await sleep(startAt - clock());
  const loopRamp = { p99: loop.percentile(99) / 1e6, max: loop.max / 1e6 };
  loop.reset();
  const endAt = startAt + seconds * 1000;
  for (const c of live) {
    let seq = 0;
    if (c.active && RATES.cursorMs) every(RATES.cursorMs, endAt, () => c.y.awareness.setLocalStateField('cursor', Math.floor(Math.random() * 1e6)));
    every(RATES.httpMs, endAt, () => api(c, 'GET', '/api/auth/me'));
    if (c.active) every(RATES.chatMs, endAt, () => { counts.chats++; counts.chatDue += c.peers; api(c, 'POST', `/api/chat/channels/${c.channelId}/messages`, { body: `t=${clock()}` }); });
    if (c.typer) {
      const text = c.y.doc.getMap('files').get(FILE);
      every(RATES.typeMs, endAt, () => { counts.typed++; counts.typingDue += c.peers; text.insert(text.length, `<${c.n}:${seq++}:${clock().toFixed(1)}>`); });
    }
  }
  await sleep(endAt - clock() + 5000); // let the last deliveries land
  running = false;
  const loopSteady = { p99: loop.percentile(99) / 1e6, max: loop.max / 1e6 };
  for (const c of live) { c.y.close(); c.ws.close(); }
  process.send({ t: 'done', hist, errors, counts, loopRamp, loopSteady, live: live.length });
  setTimeout(() => process.exit(0), 500);
});
