// The four timed load scenarios. Each drives the connected clients, stamps every payload with performance.now(),
// records send-to-receipt latency at every receiver other than the sender, and asserts delivery and convergence.
import * as Y from 'yjs';
import { FILE } from './clients.js';
import { parseMarkers, parseSceneName, summarize } from './stats.js';

export const DEFAULT_SECONDS = { typing: 20, chat: 20, scene: 10, awareness: 10 };
export const BUDGET_P95_MS = 150;
const DRAIN_MS = 10_000; // how long a scenario waits for in-flight deliveries after its send window
const TYPING_EDITORS = 10; const TYPING_PERIOD_MS = 200; // 5 keystrokes/s each
const CHAT_POSTERS = 20; const CHAT_PERIOD_MS = 1000; // 1 message/s each
const SCENE_DRAGGERS = 10; const SCENE_PERIOD_MS = 50; // 20 Hz
const AWARENESS_PERIOD_MS = 100; // 10 Hz

export const sceneObjectIds = (n) => Array.from({ length: n }, (_, k) => `load-obj-${k}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const sum = (values) => values.reduce((a, b) => a + b, 0);

export async function until(check, timeoutMs) {
  const end = performance.now() + timeoutMs;
  for (;;) {
    if (check()) return true;
    if (performance.now() >= end) return false;
    await sleep(20);
  }
}

// Calls fn(n) at start + phase + n * periodMs while that instant is before endAt. The schedule is absolute,
// so a slow tick does not drift the rate. Returns stop().
export function schedule(start, periodMs, phaseMs, endAt, fn) {
  let n = 0;
  let timer = null;
  const due = () => start + phaseMs + n * periodMs;
  const tick = () => {
    timer = null;
    if (due() >= endAt) return;
    fn(n++);
    timer = setTimeout(tick, Math.max(0, due() - performance.now()));
  };
  timer = setTimeout(tick, Math.max(0, due() - performance.now()));
  return () => clearTimeout(timer);
}

const fileOf = (c) => {
  const text = c.project.doc.getMap('files').get(FILE);
  if (!(text instanceof Y.Text)) throw new Error(`${FILE} is not synced to a client`);
  return text;
};
const serverDoc = (ctx, name) => ctx.s.ctx.services.sync.getDoc(name);

// Failure lines for receivers whose counts do not match what was sent to them.
function countMismatch(ctx, counts, expectedFor, label) {
  const bad = ctx.clients.map((c, i) => ({ i, got: counts.get(c), want: expectedFor(c) })).filter((x) => x.got !== x.want);
  if (!bad.length) return [];
  const shown = bad.slice(0, 5).map((x) => `client ${x.i} got ${x.got} ${label}, expected ${x.want}`).join('; ');
  return [`${bad.length} of ${ctx.clients.length} clients missed ${label}: ${shown}`];
}

// The generator must actually apply the target rate, or the latency numbers describe a lighter load than claimed.
const RATE_FLOOR = 0.9;
function rateShortfall(sent, target, label) {
  return sent < RATE_FLOOR * target ? [`${label}: sent ${sent} of ${Math.round(target)} target, under ${RATE_FLOOR * 100}% of rate`] : [];
}

// Keystrokes typed into one Y.Text by 10 editors at 5/s. Every keystroke inserts a stamped marker at a random position.
export async function typing(ctx, seconds) {
  const editors = ctx.clients.filter((c) => c.role === 'Editor').slice(0, TYPING_EDITORS);
  if (!editors.length) throw new Error('the pool has no Editor');
  const start = performance.now();
  const endAt = start + seconds * 1000;
  const sent = new Map(editors.map((c) => [c, 0]));
  const received = new Map(ctx.clients.map((c) => [c, 0]));
  const samples = [];

  // Each keystroke is one update. Reading the marker from the update bytes is cheap; Y.Text event.delta walks the
  // whole text and would make the harness, not the server, the thing being measured.
  const observers = ctx.clients.map((c) => {
    const doc = c.project.doc;
    const fn = (update, origin) => {
      if (origin !== 'remote') return; // own keystrokes are not deliveries
      const now = performance.now();
      for (const m of parseMarkers(Buffer.from(update).toString('latin1'))) {
        if (m.t < start) continue;
        received.set(c, received.get(c) + 1);
        samples.push(now - m.t);
      }
    };
    doc.on('update', fn);
    return () => doc.off('update', fn);
  });

  // Inserts only at marker boundaries (start of text or just after a '>'), so no concurrent insert splits a marker.
  const boundaries = (s) => { const at = [0]; for (let i = s.indexOf('>'); i !== -1; i = s.indexOf('>', i + 1)) at.push(i + 1); return at; };
  const stops = editors.map((c, k) => schedule(start, TYPING_PERIOD_MS, Math.random() * TYPING_PERIOD_MS, endAt, (n) => {
    const text = fileOf(c);
    const at = boundaries(text.toString());
    const t = performance.now();
    text.insert(at[Math.floor(Math.random() * at.length)], `<${k}:${n}:${t.toFixed(3)}>`);
    sent.set(c, sent.get(c) + 1);
  }));
  await sleep(endAt - performance.now());
  stops.forEach((stop) => stop());

  const totalSent = sum([...sent.values()]);
  const expectedFor = (c) => totalSent - (sent.get(c) ?? 0);
  const drained = await until(() => ctx.clients.every((c) => received.get(c) === expectedFor(c)), DRAIN_MS);
  const serverText = (await serverDoc(ctx, `project:${ctx.projectId}`)).getMap('files').get(FILE).toString();
  const differing = () => ctx.clients.filter((c) => fileOf(c).toString() !== serverText).length;
  await until(() => differing() === 0, DRAIN_MS);
  observers.forEach((off) => off());

  const failures = [...rateShortfall(totalSent, editors.length * seconds * (1000 / TYPING_PERIOD_MS), 'typing')];
  failures.push(...countMismatch(ctx, received, expectedFor, 'keystrokes'));
  const markers = parseMarkers(serverText);
  const unique = new Set(markers.map((m) => `${m.k}:${m.n}`)).size;
  const diverged = differing();
  if (diverged) failures.push(`${diverged} of ${ctx.clients.length} documents differ from the server after drain`);
  if (markers.length !== totalSent || unique !== totalSent) {
    failures.push(`server text holds ${markers.length} keystrokes (${unique} unique), ${totalSent} were sent`);
  }
  if (!drained) failures.push('deliveries did not drain within 10 s');
  return {
    name: 'typing', sent: totalSent, delivered: sum([...received.values()]), expected: sum(ctx.clients.map(expectedFor)),
    latency: summarize(samples), sendMs: seconds * 1000, failures, converged: diverged === 0,
    detail: { editors: editors.length, keystrokesPerEditorPerSec: totalSent / seconds / editors.length },
  };
}

// 20 users post one message/s each through REST into one channel. All 50 members are subscribed over /ws.
export async function chat(ctx, seconds) {
  const posters = ctx.clients.slice(0, CHAT_POSTERS);
  const posterIndex = new Map(posters.map((c, i) => [c, i]));
  const start = performance.now();
  const endAt = start + seconds * 1000;
  const received = new Map(ctx.clients.map((c) => [c, new Set()]));
  const samples = [];
  let duplicates = 0;

  const observers = ctx.clients.map((c) => c.hub.onEvent((msg) => {
    if (msg.t !== 'chat.message' || msg.channelId !== ctx.channelId) return;
    const now = performance.now();
    const { p, n, t } = JSON.parse(msg.message.body);
    const seen = received.get(c);
    const key = `${p}:${n}`;
    if (seen.has(key)) { duplicates++; return; }
    seen.add(key);
    if (t >= start && p !== posterIndex.get(c)) samples.push(now - t);
  }));

  let posted = 0; let postFailed = 0;
  const pending = [];
  const stops = posters.map((c, p) => schedule(start, CHAT_PERIOD_MS, Math.random() * CHAT_PERIOD_MS, endAt, (n) => {
    const body = JSON.stringify({ p, n, t: performance.now() });
    pending.push(fetch(`${ctx.base}/api/chat/channels/${ctx.channelId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${c.token}` },
      body: JSON.stringify({ body }),
    }).then(async (r) => { await r.text(); if (r.ok) posted++; else postFailed++; }, () => { postFailed++; }));
  }));
  await sleep(endAt - performance.now());
  stops.forEach((stop) => stop());
  await Promise.all(pending);

  const expectedFor = () => posted;
  const drained = await until(() => ctx.clients.every((c) => received.get(c).size === posted), DRAIN_MS);
  observers.forEach((off) => off());

  const counts = new Map(ctx.clients.map((c) => [c, received.get(c).size]));
  const failures = [...rateShortfall(posted, posters.length * seconds * (1000 / CHAT_PERIOD_MS), 'chat')];
  failures.push(...countMismatch(ctx, counts, expectedFor, 'messages'));
  if (postFailed) failures.push(`${postFailed} REST posts failed`);
  if (duplicates) failures.push(`${duplicates} duplicate deliveries`);
  if (!drained) failures.push('deliveries did not drain within 10 s');
  return {
    name: 'chat', sent: posted, delivered: sum([...counts.values()]),
    expected: posted * ctx.clients.length, latency: summarize(samples), sendMs: seconds * 1000, failures,
    detail: { posters: posters.length, postsPerPosterPerSec: posted / seconds / posters.length },
  };
}

// 10 users drag one object each at 20 Hz. Each frame sets position and stamps the name in one Yjs transaction.
export async function scene(ctx, seconds) {
  const draggers = ctx.clients.filter((c) => c.role === 'Editor').slice(0, SCENE_DRAGGERS);
  if (!draggers.length) throw new Error('the pool has no Editor');
  const ids = sceneObjectIds(draggers.length);
  const dragIndex = new Map(draggers.map((c, k) => [c, k]));
  const start = performance.now();
  const endAt = start + seconds * 1000;
  const sent = draggers.map(() => 0);
  const last = draggers.map(() => null);
  const received = new Map(ctx.clients.map((c) => [c, 0]));
  const samples = [];

  const observers = ctx.clients.map((c) => {
    const objects = c.scene.doc.getMap('objects');
    const fn = (events, tr) => {
      if (tr.origin !== 'remote') return;
      const now = performance.now();
      for (const ev of events) {
        if (ev.target === objects || !ev.keysChanged?.has('name')) continue;
        const m = parseSceneName(ev.target.get('name'));
        if (!m || m.t < start) continue;
        received.set(c, received.get(c) + 1);
        samples.push(now - m.t);
      }
    };
    objects.observeDeep(fn);
    return () => objects.unobserveDeep(fn);
  });

  const stops = draggers.map((c, k) => schedule(start, SCENE_PERIOD_MS, Math.random() * SCENE_PERIOD_MS, endAt, (n) => {
    const t = performance.now();
    const name = `load ${k}.${n} @${t.toFixed(3)}`;
    const position = [Number((2 * Math.cos(n / 10 + k)).toFixed(4)), 0.5, Number((2 * Math.sin(n / 10 + k)).toFixed(4))];
    const doc = c.scene.doc;
    doc.transact(() => {
      const o = doc.getMap('objects').get(ids[k]);
      o.set('position', position);
      o.set('name', name);
    });
    sent[k]++;
    last[k] = { name, position: JSON.stringify(position) };
  }));
  await sleep(endAt - performance.now());
  stops.forEach((stop) => stop());

  const totalSent = sum(sent);
  const expectedFor = (c) => totalSent - (dragIndex.has(c) ? sent[dragIndex.get(c)] : 0);
  const drained = await until(() => ctx.clients.every((c) => received.get(c) === expectedFor(c)), DRAIN_MS);

  const holds = (objects, k) => {
    const o = objects.get(ids[k]);
    return !!o && o.get('name') === last[k].name && JSON.stringify(o.get('position')) === last[k].position;
  };
  const sdoc = (await serverDoc(ctx, `scene:${ctx.projectId}`)).getMap('objects');
  const divergedClients = () => ctx.clients.reduce((n, c) => {
    const objects = c.scene.doc.getMap('objects');
    return n + draggers.filter((_, k) => last[k] && !holds(objects, k)).length;
  }, 0);
  await until(() => divergedClients() === 0, DRAIN_MS);
  observers.forEach((off) => off());

  const diverged = divergedClients();
  const serverDiverged = draggers.filter((_, k) => last[k] && !holds(sdoc, k)).length;
  const failures = [...rateShortfall(totalSent, draggers.length * seconds * (1000 / SCENE_PERIOD_MS), 'scene')];
  failures.push(...countMismatch(ctx, received, expectedFor, 'scene frames'));
  if (diverged) failures.push(`${diverged} client object states differ from the last drag`);
  if (serverDiverged) failures.push(`${serverDiverged} server object states differ from the last drag`);
  if (!drained) failures.push('deliveries did not drain within 10 s');
  return {
    name: 'scene', sent: totalSent, delivered: sum([...received.values()]), expected: sum(ctx.clients.map(expectedFor)),
    latency: summarize(samples), sendMs: seconds * 1000, failures, converged: diverged === 0 && serverDiverged === 0,
    detail: { draggers: draggers.length, framesPerDraggerPerSec: totalSent / seconds / draggers.length },
  };
}

// Every one of the 50 clients publishes its cursor (awareness) at 10 Hz. Receivers count updates from the others.
export async function awareness(ctx, seconds) {
  const { clients } = ctx;
  const start = performance.now();
  const endAt = start + seconds * 1000;
  const sent = clients.map(() => 0);
  const received = clients.map(() => 0);
  const samples = [];

  const observers = clients.map((c, i) => {
    const aw = c.project.awareness;
    const own = c.project.doc.clientID;
    const fn = ({ added, updated }, origin) => {
      if (origin !== 'remote') return;
      const now = performance.now();
      for (const id of [...added, ...updated]) {
        if (id === own) continue;
        const cursor = aw.getStates().get(id)?.cursor;
        if (!cursor || cursor.sentAt < start) continue;
        received[i]++;
        samples.push(now - cursor.sentAt);
      }
    };
    aw.on('change', fn);
    return () => aw.off('change', fn);
  });

  const stops = clients.map((c, i) => schedule(start, AWARENESS_PERIOD_MS, Math.random() * AWARENESS_PERIOD_MS, endAt, (n) => {
    c.project.awareness.setLocalStateField('cursor', { seq: n, sentAt: performance.now(), line: n % 97, column: n % 81 });
    sent[i]++;
  }));
  await sleep(endAt - performance.now());
  stops.forEach((stop) => stop());

  const totalSent = sum(sent);
  // Convergence, not exact delivery: the server merges cursor changes inside one flush window, so intermediate
  // positions may never arrive. Every client must end holding every other client's last sequence number.
  const stale = () => {
    let n = 0;
    for (const c of clients) {
      const states = c.project.awareness.getStates();
      clients.forEach((other, j) => {
        if (other === c || sent[j] === 0) return;
        if (states.get(other.project.doc.clientID)?.cursor?.seq !== sent[j] - 1) n++;
      });
    }
    return n;
  };
  const drained = await until(() => stale() === 0, DRAIN_MS);
  const staleViews = stale();
  observers.forEach((off) => off());

  const failures = [...rateShortfall(totalSent, clients.length * seconds * (1000 / AWARENESS_PERIOD_MS), 'awareness')];
  if (staleViews) failures.push(`${staleViews} client views of another cursor do not end at its last sequence number`);
  if (!drained) failures.push('final cursor states did not converge within 10 s');
  return {
    name: 'awareness', sent: totalSent, delivered: sum(received), expected: null,
    latency: summarize(samples), sendMs: seconds * 1000, failures, converged: staleViews === 0,
    detail: { clients: clients.length, updatesPerClientPerSec: totalSent / seconds / clients.length, arrivedUpdates: sum(received), merged: 'arrivals only; counts are not asserted' },
  };
}

export const SCENARIOS = { typing, chat, scene, awareness };
